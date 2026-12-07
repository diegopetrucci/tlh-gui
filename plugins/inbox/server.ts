import type {
  BbPluginApi,
  PluginThreadEventPayloads,
} from "@get-bb/plugin-sdk";
import { inboxCli } from "./cli.js";
import {
  INBOX_CHANGED_CHANNEL,
  INBOX_ITEMS_TAG,
  inboxRpcContract,
  type InboxItemKind,
} from "./contract.js";
import {
  createInboxStore,
  toPublicItem,
  type HandledRow,
  type PendingIntake,
  type StoredItem,
} from "./store.js";
import {
  FALLBACK_TEXT_LIMIT,
  SOURCE_TEXT_LIMIT,
  createSummarizer,
  NoSummarizerProviderError,
  truncateText,
} from "./summarizer.js";

export const RECONCILE_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
export const RECONCILE_PAGE_SIZE = 200;
export const RECONCILE_MAX_THREADS = 5000;
export const RECONCILE_MAX_ITEMS = 100;
export const MAX_INTAKE_TRIES = 5;
export const REPLY_PAGE_SIZE = 100;
export const MAX_PENDING_SUMMARIES = 50;
export const SUMMARY_BREAKER_THRESHOLD = 5;
export const SUMMARY_BREAKER_COOLDOWN_MS = 10 * 60_000;

type ThreadFacts = Pick<
  PluginThreadEventPayloads["thread.idle"]["thread"],
  | "id"
  | "projectId"
  | "title"
  | "titleFallback"
  | "status"
  | "visibility"
  | "parentThreadId"
  | "archivedAt"
  | "deletedAt"
  | "originPluginId"
  | "lastReadAt"
  | "latestAttentionAt"
>;
type PendingInteraction =
  PluginThreadEventPayloads["interaction.pending"]["interaction"];

export interface InboxPluginOptions {
  now?: () => number;
  coalesceMs?: number;
  intakeRetryDelayMs?: number;
  summaryRetryDelayMs?: number;
  maxSummaryAttempts?: number;
  summarizerTimeoutMs?: number;
  providerProbeTtlMs?: number;
  maxPendingSummaries?: number;
  summaryBreakerThreshold?: number;
  summaryBreakerCooldownMs?: number;
}

interface IntakeEvent {
  kind: InboxItemKind;
  revision: string;
  attentionAt: number;
  interactionId: string | null;
  sourceText: string;
}

const DEFAULT_FALLBACKS: Record<InboxItemKind, string> = {
  finished: "The thread finished.",
  failed: "The thread failed.",
  "needs-input": "The thread is waiting for your input.",
};

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const SETUP_FAILURE =
  /provider.*(not found|unavailable|not configured)|unknown model|invalid model|model.*not found/i;

function isSetupFailure(error: unknown): boolean {
  return SETUP_FAILURE.test(errorMessage(error));
}

function isNotFound(error: unknown): boolean {
  return (
    error instanceof Error &&
    /not found|\b404\b|no such thread/i.test(error.message)
  );
}

function threadTitle(thread: ThreadFacts): string {
  return thread.title ?? thread.titleFallback ?? "Untitled thread";
}

function describeInteraction(interaction: PendingInteraction): string {
  const payload = interaction.payload;
  if (payload.kind === "user_question") {
    return payload.questions
      .map((question) => {
        const options = (question.options ?? [])
          .map((option) => option.label)
          .join(" / ");
        return options.length > 0
          ? `${question.prompt} Options: ${options}`
          : question.prompt;
      })
      .join("\n");
  }
  if (payload.kind === "approval") {
    const reason = payload.reason === null ? "" : `\n${payload.reason}`;
    return `Approval requested (${payload.subject.kind}): ${JSON.stringify(payload.subject)}${reason}`;
  }
  return payload.title;
}

function fallbackText(kind: InboxItemKind, sourceText: string): string {
  const text = truncateText(sourceText, FALLBACK_TEXT_LIMIT);
  return text.length > 0 ? text : DEFAULT_FALLBACKS[kind];
}

export function createInboxPlugin(options: InboxPluginOptions = {}) {
  const now = options.now ?? Date.now;
  const coalesceMs = options.coalesceMs ?? 2000;
  const intakeRetryDelayMs = options.intakeRetryDelayMs ?? 30_000;
  const summaryRetryDelayMs = options.summaryRetryDelayMs ?? 60_000;
  const maxSummaryAttempts = options.maxSummaryAttempts ?? 3;
  const maxPendingSummaries =
    options.maxPendingSummaries ?? MAX_PENDING_SUMMARIES;
  const breakerThreshold =
    options.summaryBreakerThreshold ?? SUMMARY_BREAKER_THRESHOLD;
  const breakerCooldownMs =
    options.summaryBreakerCooldownMs ?? SUMMARY_BREAKER_COOLDOWN_MS;

  return async function inboxPlugin(bb: BbPluginApi): Promise<void> {
    const store = createInboxStore(bb);
    const settings = bb.settings.define({
      graceSeconds: {
        type: "number",
        label: "Grace period (seconds)",
        description:
          "How long a finished, failed or waiting thread stays unread before it is added to the Inbox.",
        default: 0,
      },
      summaries: {
        type: "boolean",
        label: "AI summaries",
        description:
          "Summarize each Inbox item with a hidden thread in the personal project, using Pi, or TLH when Pi is not available. When off, items show the truncated thread text instead.",
        default: true,
      },
      summarizerModel: {
        type: "string",
        label: "Summarizer model",
        description:
          "Model for summaries. It is used only when the provider doing the summaries offers it (Pi, or TLH when Pi is not available); otherwise that provider's default is used. Leave empty to always use the default.",
        default: "",
      },
    });
    const summarizer = createSummarizer(bb, {
      ...(options.summarizerTimeoutMs === undefined
        ? {}
        : { timeoutMs: options.summarizerTimeoutMs }),
      ...(options.providerProbeTtlMs === undefined
        ? {}
        : { providerProbeTtlMs: options.providerProbeTtlMs }),
    });

    const lifetime = new AbortController();
    const alive = (): boolean => !lifetime.signal.aborted;
    let recovered = false;
    let intakeTimer: ReturnType<typeof setTimeout> | undefined;
    let summaryTimer: ReturnType<typeof setTimeout> | undefined;
    let flushChain: Promise<unknown> = Promise.resolve();
    const liveReads = new Map<string, number>();
    function liveReadCount(threadId: string): number {
      return liveReads.get(threadId) ?? 0;
    }
    let draining = false;
    let setupReported = false;
    let degradedFlag = false;
    let consecutiveFailures = 0;
    let breakerOpenUntil = 0;
    const projectNames = new Map<string, string>();
    const checking = new Set<string>();
    const dirty = new Set<string>();

    bb.onDispose(() => {
      lifetime.abort();
      clearTimeout(intakeTimer);
      clearTimeout(summaryTimer);
    });

    const breakerOpen = (): boolean => now() < breakerOpenUntil;
    const degraded = (): boolean => degradedFlag || breakerOpen();

    function publish(): void {
      if (!alive()) return;
      bb.rpc.experimental_invalidate([INBOX_ITEMS_TAG]);
      bb.realtime.publish(INBOX_CHANGED_CHANNEL, {
        unreadCount: store.unreadCount(),
        summariesDegraded: degraded(),
      });
    }

    function isPrimary(thread: ThreadFacts): boolean {
      return (
        thread.visibility === "visible" &&
        thread.parentThreadId === null &&
        thread.archivedAt === null &&
        thread.deletedAt === null &&
        thread.originPluginId !== bb.pluginId
      );
    }

    async function isInteractionPending(
      threadId: string,
      interactionId: string | null,
    ): Promise<boolean> {
      if (interactionId === null) return false;
      const interactions = await bb.sdk.threads.interactions.list({ threadId });
      return interactions.some(
        (interaction) =>
          interaction.id === interactionId && interaction.status === "pending",
      );
    }

    async function latestTurnRequestSeq(threadId: string): Promise<number> {
      const rows = await bb.sdk.threads.events.list({
        threadId,
        types: ["client/turn/requested"],
        order: "desc",
        limit: "1",
      });
      return rows.reduce((max, row) => Math.max(max, row.seq), 0);
    }

    async function hasUserReplySince(item: StoredItem): Promise<boolean> {
      let after = Math.max(item.baselineSeq, item.checkedSeq);
      for (;;) {
        const rows = await bb.sdk.threads.events.list({
          threadId: item.threadId,
          types: ["client/turn/requested"],
          order: "asc",
          afterSeq: String(after),
          limit: String(REPLY_PAGE_SIZE),
        });
        if (!alive()) return false;
        let top = after;
        for (const row of rows) {
          if (row.type !== "client/turn/requested" || row.seq <= after) {
            continue;
          }
          top = Math.max(top, row.seq);
          if (row.data.initiator !== "user") continue;
          if (row.data.originPluginId !== undefined) continue;
          const first = row.data.input[0];
          const compactOnly =
            row.data.input.length === 1 &&
            first !== undefined &&
            first.type === "text" &&
            first.text.trim() === "/compact";
          if (!compactOnly) return true;
        }
        if (top > after) {
          store.advanceChecked(item.threadId, item.revision, top);
        }
        if (rows.length < REPLY_PAGE_SIZE || top === after) return false;
        after = top;
      }
    }

    async function latestErrorText(threadId: string): Promise<string> {
      const rows = await bb.sdk.threads.events.list({
        threadId,
        types: ["system/error"],
        order: "desc",
        limit: "1",
      });
      const row = rows[0];
      return row !== undefined && row.type === "system/error"
        ? row.data.message
        : "";
    }

    function armIntakeTimer(): void {
      clearTimeout(intakeTimer);
      if (!alive() || !recovered) return;
      const due = store.earliestPendingDue();
      if (due === null) return;
      intakeTimer = setTimeout(
        () => {
          void runFlush();
        },
        Math.max(0, due + coalesceMs - now()),
      );
    }

    function runFlush(): Promise<unknown> {
      flushChain = flushChain.then(flush).catch((error: unknown) => {
        if (!alive()) return;
        bb.log.warn(`inbox intake flush failed: ${errorMessage(error)}`);
        armIntakeTimer();
      });
      return flushChain;
    }

    async function flush(): Promise<void> {
      if (!alive()) return;
      const due = store.duePending(now());
      for (const intake of due) {
        if (!alive()) return;
        await processPending(intake);
      }
      if (alive()) armIntakeTimer();
    }

    async function processPending(intake: PendingIntake): Promise<void> {
      try {
        const baselineSeq = await latestTurnRequestSeq(intake.threadId);
        const { summaries } = await settings.get();
        if (!alive()) return;
        let thread = await bb.sdk.threads.get({ threadId: intake.threadId });
        if (!alive()) return;
        if (!isPrimary(thread)) {
          store.dropPending(intake.threadId, intake.revision);
          return;
        }
        if (intake.kind === "needs-input") {
          const stillPending = await isInteractionPending(
            thread.id,
            intake.interactionId,
          );
          if (!alive()) return;
          if (!stillPending) {
            store.dropPending(intake.threadId, intake.revision);
            return;
          }
          thread = await bb.sdk.threads.get({ threadId: intake.threadId });
          if (!alive()) return;
          if (thread.archivedAt !== null || thread.deletedAt !== null) {
            store.dropPending(intake.threadId, intake.revision);
            return;
          }
        } else if (
          thread.latestAttentionAt !== intake.attentionAt ||
          (thread.lastReadAt ?? 0) >= intake.attentionAt ||
          thread.status !== (intake.kind === "failed" ? "error" : "idle")
        ) {
          store.dropPending(intake.threadId, intake.revision);
          return;
        }
        const useModel =
          summaries &&
          !breakerOpen() &&
          store.pendingSummaryCount() < maxPendingSummaries;
        const current = store.pending(intake.threadId);
        const committed = store.commitPending(intake, {
          threadId: thread.id,
          projectId: thread.projectId,
          title: threadTitle(thread),
          kind: intake.kind,
          revision: intake.revision,
          attentionAt: intake.attentionAt,
          interactionId: intake.interactionId,
          isRead:
            Math.max(thread.lastReadAt ?? 0, current?.readAt ?? 0) >=
            intake.attentionAt,
          sourceText: truncateText(intake.sourceText, SOURCE_TEXT_LIMIT),
          createdAt: now(),
          baselineSeq,
          summaryState: useModel ? "pending" : "unavailable",
          summaryText: useModel
            ? null
            : fallbackText(intake.kind, intake.sourceText),
        });
        if (!committed) return;
        publish();
        kickSummaries();
        void checkThread(thread.id);
      } catch (error) {
        if (!alive()) return;
        if (isNotFound(error) || intake.tries + 1 >= MAX_INTAKE_TRIES) {
          bb.log.warn(
            `inbox dropped intake for ${intake.threadId}: ${errorMessage(error)}`,
          );
          store.dropPending(intake.threadId, intake.revision);
          return;
        }
        store.retryPending(
          intake.threadId,
          intake.revision,
          now() + intakeRetryDelayMs,
        );
      }
    }

    async function intake(
      thread: ThreadFacts,
      event: IntakeEvent,
    ): Promise<void> {
      if (!isPrimary(thread)) return;
      if (
        event.kind !== "needs-input" &&
        (thread.lastReadAt ?? 0) >= event.attentionAt
      ) {
        return;
      }
      if (store.isKnownRevision(thread.id, event.revision)) return;
      const { graceSeconds } = await settings.get();
      if (!alive()) return;
      store.upsertPending({
        threadId: thread.id,
        kind: event.kind,
        revision: event.revision,
        attentionAt: event.attentionAt,
        interactionId: event.interactionId,
        sourceText: truncateText(event.sourceText, SOURCE_TEXT_LIMIT),
        dueAt: now() + Math.max(0, graceSeconds) * 1000,
      });
      armIntakeTimer();
    }

    async function projectName(projectId: string): Promise<string> {
      const cached = projectNames.get(projectId);
      if (cached !== undefined) return cached;
      try {
        const project = await bb.sdk.projects.get({ projectId });
        projectNames.set(projectId, project.name);
        return project.name;
      } catch {
        return projectId;
      }
    }

    function kickSummaries(): void {
      if (draining || !alive() || !recovered) return;
      draining = true;
      void drainSummaries()
        .catch((error: unknown) => {
          if (alive()) {
            bb.log.warn(`inbox summary worker failed: ${errorMessage(error)}`);
          }
        })
        .finally(() => {
          draining = false;
          armSummaryTimer();
        });
    }

    function armSummaryTimer(): void {
      clearTimeout(summaryTimer);
      if (!alive()) return;
      const next = store.earliestSummaryRetry();
      if (next === null) return;
      summaryTimer = setTimeout(kickSummaries, Math.max(0, next - now()));
    }

    function reportSetupFailure(error: unknown): void {
      if (setupReported || !isSetupFailure(error)) return;
      setupReported = true;
      bb.status.needsConfiguration(
        `Inbox summaries need setup: ${errorMessage(error)}`,
      );
    }

    async function drainSummaries(): Promise<void> {
      for (;;) {
        if (!alive()) return;
        const item = store.nextSummaryDue(now());
        if (item === null) return;
        const { summaries, summarizerModel } = await settings.get();
        if (!alive()) return;
        if (!summaries || breakerOpen()) {
          store.failSummary(item.threadId, item.revision, {
            nextAttemptAt: 0,
            exhausted: true,
            fallbackText: fallbackText(item.kind, item.sourceText),
          });
          publish();
          continue;
        }
        try {
          const projectLabel = await projectName(item.projectId);
          if (!alive()) return;
          const text = await summarizer.summarize(
            {
              title: item.title,
              projectName: projectLabel,
              kind: item.kind,
              sourceText: item.sourceText,
            },
            summarizerModel,
            lifetime.signal,
          );
          if (!alive()) return;
          consecutiveFailures = 0;
          breakerOpenUntil = 0;
          degradedFlag = false;
          if (store.completeSummary(item.threadId, item.revision, text)) {
            publish();
          }
        } catch (error) {
          if (!alive()) return;
          if (error instanceof NoSummarizerProviderError) {
            store.failSummary(item.threadId, item.revision, {
              nextAttemptAt: 0,
              exhausted: true,
              fallbackText: fallbackText(item.kind, item.sourceText),
            });
            publish();
            continue;
          }
          bb.log.warn(
            `inbox summary failed for ${item.threadId}: ${errorMessage(error)}`,
          );
          const attempts = item.summaryAttempts + 1;
          const exhausted = attempts >= maxSummaryAttempts;
          const changed = store.failSummary(item.threadId, item.revision, {
            nextAttemptAt: now() + summaryRetryDelayMs * attempts,
            exhausted,
            fallbackText: fallbackText(item.kind, item.sourceText),
          });
          if (!changed) continue;
          reportSetupFailure(error);
          consecutiveFailures += 1;
          if (consecutiveFailures >= breakerThreshold) {
            breakerOpenUntil = now() + breakerCooldownMs;
            degradedFlag = true;
          }
          if (exhausted) degradedFlag = true;
          publish();
          if (exhausted || breakerOpen()) continue;
          return;
        }
      }
    }

    async function checkOnce(threadId: string): Promise<void> {
      const waiting = store.pending(threadId);
      if (waiting !== null && waiting.kind === "needs-input") {
        const stillPending = await isInteractionPending(
          threadId,
          waiting.interactionId,
        );
        if (!alive()) return;
        if (!stillPending) store.dropPending(threadId, waiting.revision);
      }
      const item = store.item(threadId);
      if (item === null) return;
      if (item.kind === "needs-input") {
        const stillPending = await isInteractionPending(
          threadId,
          item.interactionId,
        );
        if (!alive()) return;
        if (!stillPending) {
          if (store.removeItem(threadId, item.revision, now())) publish();
          return;
        }
      }
      const replied = await hasUserReplySince(item);
      if (!alive()) return;
      if (replied && store.removeItem(threadId, item.revision, now())) {
        publish();
      }
    }

    async function checkThread(threadId: string): Promise<void> {
      if (!alive()) return;
      if (store.item(threadId) === null && store.pending(threadId) === null) {
        return;
      }
      if (checking.has(threadId)) {
        dirty.add(threadId);
        return;
      }
      checking.add(threadId);
      try {
        do {
          dirty.delete(threadId);
          try {
            await checkOnce(threadId);
          } catch (error) {
            if (alive()) {
              bb.log.warn(
                `inbox could not check ${threadId}: ${errorMessage(error)}`,
              );
            }
          }
        } while (dirty.has(threadId) && alive());
      } finally {
        checking.delete(threadId);
      }
    }

    function dropThread(threadId: string): void {
      if (!alive()) return;
      if (store.dropThread(threadId).removedItem) publish();
    }

    bb.events.on("thread.idle", ({ thread, lastAssistantText }) =>
      intake(thread, {
        kind: "finished",
        revision: `a:${thread.latestAttentionAt}`,
        attentionAt: thread.latestAttentionAt,
        interactionId: null,
        sourceText: lastAssistantText ?? "",
      }),
    );
    bb.events.on("thread.failed", ({ thread, error }) =>
      intake(thread, {
        kind: "failed",
        revision: `a:${thread.latestAttentionAt}`,
        attentionAt: thread.latestAttentionAt,
        interactionId: null,
        sourceText: error ?? "",
      }),
    );
    bb.events.on("interaction.pending", ({ thread, interaction }) => {
      if (interaction.status !== "pending") return;
      return intake(thread, {
        kind: "needs-input",
        revision: `q:${interaction.id}`,
        attentionAt: interaction.createdAt,
        interactionId: interaction.id,
        sourceText: describeInteraction(interaction),
      });
    });
    bb.events.on("thread.active", ({ thread }) => checkThread(thread.id));
    bb.events.on("experimental_thread.events", ({ thread }) =>
      checkThread(thread.id),
    );
    bb.events.on("experimental_thread.read", ({ thread }) => {
      if (!alive()) return;
      liveReads.set(thread.id, liveReadCount(thread.id) + 1);
      const readAt = thread.lastReadAt ?? 0;
      const waiting = store.pending(thread.id);
      if (
        waiting !== null &&
        waiting.kind !== "needs-input" &&
        readAt >= waiting.attentionAt
      ) {
        store.dropPending(thread.id, waiting.revision);
      } else if (waiting !== null && waiting.kind === "needs-input") {
        store.markPendingRead(thread.id, readAt);
      }
      if (store.markRead(thread.id, readAt)) publish();
      return checkThread(thread.id);
    });
    bb.events.on("experimental_thread.unread", ({ thread }) => {
      if (!alive()) return;
      const lastReadAt = thread.lastReadAt ?? 0;
      store.markPendingUnread(thread.id, lastReadAt);
      if (store.markUnread(thread.id, lastReadAt)) publish();
    });
    bb.events.on("thread.archived", ({ thread }) => dropThread(thread.id));
    bb.events.on("thread.deleted", ({ thread }) => dropThread(thread.id));

    const actions = {
      list() {
        return {
          items: store.listItems().map(toPublicItem),
          unreadCount: store.unreadCount(),
          summariesDegraded: degraded(),
        };
      },
      dismiss(threadId: string) {
        const item = store.item(threadId);
        if (item === null) return { removed: false };
        const removed = store.removeItem(threadId, item.revision, now());
        if (removed) publish();
        return { removed };
      },
      dismissAll() {
        const removed = store.removeAllItems(now());
        if (removed.length > 0) publish();
        return { removed: removed.length };
      },
    };

    bb.rpc.register(inboxRpcContract, {
      listItems: () => actions.list(),
      unreadCount() {
        return { count: store.unreadCount(), summariesDegraded: degraded() };
      },
      dismiss: ({ threadId }) => actions.dismiss(threadId),
      dismissAll: () => actions.dismissAll(),
    });

    bb.cli.register(
      inboxCli({
        ...actions,
        appUrl: () => bb.server.experimental_appUrl,
      }),
    );

    async function revalidateItem(item: StoredItem): Promise<void> {
      let thread: ThreadFacts;
      try {
        thread = await bb.sdk.threads.get({ threadId: item.threadId });
      } catch (error) {
        if (!alive() || !isNotFound(error)) throw error;
        if (store.removeItem(item.threadId, item.revision, null)) publish();
        return;
      }
      if (!alive()) return;
      let stale = thread.archivedAt !== null || thread.deletedAt !== null;
      if (!stale && item.kind === "needs-input") {
        stale = !(await isInteractionPending(
          item.threadId,
          item.interactionId,
        ));
      }
      if (!alive()) return;
      if (!stale) stale = await hasUserReplySince(item);
      if (!alive()) return;
      if (stale) {
        if (store.removeItem(item.threadId, item.revision, null)) publish();
        return;
      }
      const readsBefore = liveReadCount(item.threadId);
      try {
        thread = await bb.sdk.threads.get({ threadId: item.threadId });
      } catch (error) {
        if (!alive() || !isNotFound(error)) throw error;
        if (store.removeItem(item.threadId, item.revision, null)) publish();
        return;
      }
      if (!alive()) return;
      const lastReadAt = thread.lastReadAt ?? 0;
      const changed =
        lastReadAt >= item.attentionAt
          ? store.markRead(item.threadId, lastReadAt)
          : readsBefore === liveReadCount(item.threadId) &&
            store.markUnread(item.threadId, lastReadAt);
      if (changed) publish();
    }

    async function revalidatePending(row: PendingIntake): Promise<void> {
      let thread: ThreadFacts;
      try {
        thread = await bb.sdk.threads.get({ threadId: row.threadId });
      } catch (error) {
        if (!alive() || !isNotFound(error)) throw error;
        store.dropPending(row.threadId, row.revision);
        return;
      }
      if (!alive()) return;
      let stale = !isPrimary(thread);
      if (!stale && row.kind === "needs-input") {
        stale = !(await isInteractionPending(row.threadId, row.interactionId));
      } else if (!stale) {
        stale =
          thread.latestAttentionAt !== row.attentionAt ||
          (thread.lastReadAt ?? 0) >= row.attentionAt ||
          thread.status !== (row.kind === "failed" ? "error" : "idle");
      }
      if (!alive()) return;
      if (stale) {
        store.dropPending(row.threadId, row.revision);
        return;
      }
      const readsBefore = liveReadCount(row.threadId);
      try {
        thread = await bb.sdk.threads.get({ threadId: row.threadId });
      } catch (error) {
        if (!alive() || !isNotFound(error)) throw error;
        store.dropPending(row.threadId, row.revision);
        return;
      }
      if (!alive()) return;
      if (
        (thread.lastReadAt ?? 0) < row.attentionAt &&
        readsBefore === liveReadCount(row.threadId)
      ) {
        store.markPendingUnread(row.threadId, thread.lastReadAt ?? 0);
      }
    }

    async function revalidatePersisted(): Promise<void> {
      for (const item of store.listItems()) {
        if (!alive()) return;
        try {
          await revalidateItem(item);
        } catch (error) {
          if (alive()) {
            bb.log.warn(
              `inbox could not revalidate ${item.threadId}: ${errorMessage(error)}`,
            );
          }
        }
      }
      for (const row of store.pendingRows()) {
        if (!alive()) return;
        try {
          await revalidatePending(row);
        } catch (error) {
          if (alive()) {
            bb.log.warn(
              `inbox could not revalidate intake ${row.threadId}: ${errorMessage(error)}`,
            );
          }
        }
      }
    }

    async function pruneHandled(): Promise<void> {
      for (const row of store.handledRows()) {
        if (!alive()) return;
        try {
          if (await isRevisionStale(row)) {
            if (!alive()) return;
            store.deleteHandled(row);
          }
        } catch (error) {
          if (alive()) {
            bb.log.warn(
              `inbox could not prune ${row.threadId}: ${errorMessage(error)}`,
            );
          }
        }
      }
    }

    async function isRevisionStale(row: HandledRow): Promise<boolean> {
      let thread: ThreadFacts;
      try {
        thread = await bb.sdk.threads.get({ threadId: row.threadId });
      } catch (error) {
        if (isNotFound(error)) return true;
        throw error;
      }
      if (thread.archivedAt !== null || thread.deletedAt !== null) return true;
      if (row.revision.startsWith("q:")) {
        const pending = await isInteractionPending(
          row.threadId,
          row.revision.slice(2),
        );
        return !pending;
      }
      return row.revision !== `a:${thread.latestAttentionAt}`;
    }

    async function reconcile(): Promise<void> {
      const { graceSeconds } = await settings.get();
      if (!alive()) return;
      const graceMs = Math.max(0, graceSeconds) * 1000;
      const cutoff = now() - RECONCILE_WINDOW_MS;
      const candidates: ThreadFacts[] = [];
      for (
        let offset = 0;
        offset < RECONCILE_MAX_THREADS;
        offset += RECONCILE_PAGE_SIZE
      ) {
        const page = await bb.sdk.threads.list({
          hasParent: false,
          archived: false,
          limit: RECONCILE_PAGE_SIZE,
          offset,
        });
        if (!alive()) return;
        for (const entry of page) {
          if (!isPrimary(entry)) continue;
          if (entry.hasPendingInteraction) {
            candidates.push(entry);
            continue;
          }
          if (entry.latestAttentionAt < cutoff) continue;
          if ((entry.lastReadAt ?? 0) >= entry.latestAttentionAt) continue;
          if (entry.status !== "idle" && entry.status !== "error") continue;
          if (store.isKnownRevision(entry.id, `a:${entry.latestAttentionAt}`)) {
            continue;
          }
          candidates.push(entry);
        }
        if (page.length < RECONCILE_PAGE_SIZE) break;
      }
      candidates.sort((a, b) => b.latestAttentionAt - a.latestAttentionAt);
      let stored = 0;
      for (const thread of candidates) {
        if (stored >= RECONCILE_MAX_ITEMS) break;
        if (!alive()) return;
        try {
          const event = await reconcileEvent(thread);
          if (!alive()) return;
          if (event === null) continue;
          if (store.isKnownRevision(thread.id, event.revision)) continue;
          const result = store.upsertPending({
            threadId: thread.id,
            kind: event.kind,
            revision: event.revision,
            attentionAt: event.attentionAt,
            interactionId: event.interactionId,
            sourceText: truncateText(event.sourceText, SOURCE_TEXT_LIMIT),
            dueAt: Math.max(now(), event.attentionAt + graceMs),
          });
          if (result === "stored") stored += 1;
        } catch (error) {
          if (alive()) {
            bb.log.warn(
              `inbox could not reconcile ${thread.id}: ${errorMessage(error)}`,
            );
          }
        }
      }
      await pruneHandled();
    }

    async function reconcileEvent(
      thread: ThreadFacts & { hasPendingInteraction?: boolean },
    ): Promise<IntakeEvent | null> {
      if (thread.hasPendingInteraction === true) {
        const interactions = await bb.sdk.threads.interactions.list({
          threadId: thread.id,
        });
        const question = interactions.find(
          (interaction) => interaction.status === "pending",
        );
        if (question === undefined) return null;
        return {
          kind: "needs-input",
          revision: `q:${question.id}`,
          attentionAt: question.createdAt,
          interactionId: question.id,
          sourceText: describeInteraction(question),
        };
      }
      const failed = thread.status === "error";
      const sourceText = failed
        ? await latestErrorText(thread.id)
        : ((await bb.sdk.threads.output({ threadId: thread.id })).output ?? "");
      return {
        kind: failed ? "failed" : "finished",
        revision: `a:${thread.latestAttentionAt}`,
        attentionAt: thread.latestAttentionAt,
        interactionId: null,
        sourceText,
      };
    }

    bb.background.service("inbox-recovery", {
      async start(signal) {
        const aborted = new Promise<void>((resolve) => {
          const stop = (): void => {
            lifetime.abort();
            clearTimeout(intakeTimer);
            clearTimeout(summaryTimer);
            resolve();
          };
          if (signal.aborted) stop();
          else signal.addEventListener("abort", stop, { once: true });
        });
        const startup = (async (): Promise<void> => {
          try {
            await revalidatePersisted();
            if (!alive()) return;
            await reconcile();
          } catch (error) {
            if (alive()) {
              bb.log.warn(
                `inbox startup reconcile failed: ${errorMessage(error)}`,
              );
            }
          }
          if (!alive()) return;
          recovered = true;
          armIntakeTimer();
          kickSummaries();
        })();
        await Promise.race([startup, aborted]);
        await aborted;
      },
    });
  };
}

export default createInboxPlugin();
