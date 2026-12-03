import { useEffect, useState } from "react";
import {
  definePluginApp,
  experimental_useRpcMutation as useRpcMutation,
  experimental_useRpcQuery as useRpcQuery,
  experimental_useSidebarThreads as useSidebarThreads,
  useBbNavigate,
  type PluginNavPanelProps,
} from "@get-bb/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import {
  inboxRpcContract,
  type InboxItem,
  type InboxItemKind,
} from "./contract";

const PANEL_PATH = "inbox";
const NOW_TICK_MS = 30_000;
const OPEN_COMMAND_ID = "open";

type Navigate = ReturnType<typeof useBbNavigate>;

let overlayNavigate: Navigate | null = null;

function InboxNavigateOverlay() {
  const navigate = useBbNavigate();
  useEffect(() => {
    overlayNavigate = navigate;
    return () => {
      if (overlayNavigate === navigate) overlayNavigate = null;
    };
  }, [navigate]);
  return null;
}

const KIND_PRESENTATION: Record<
  InboxItemKind,
  { label: string; icon: string; iconClassName: string }
> = {
  finished: {
    label: "Finished",
    icon: "Check",
    iconClassName: "text-muted-foreground",
  },
  failed: {
    label: "Failed",
    icon: "CircleX",
    iconClassName: "text-destructive",
  },
  "needs-input": {
    label: "Needs you",
    icon: "AlertCircle",
    iconClassName: "text-foreground",
  },
};

export function formatRelativeTime(createdAt: number, now: number): string {
  const seconds = Math.max(0, Math.floor((now - createdAt) / 1000));
  if (seconds < 60) return "just now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  return new Date(createdAt).toLocaleDateString();
}

function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), NOW_TICK_MS);
    return () => clearInterval(timer);
  }, []);
  return now;
}

function SummaryText({ item }: { item: InboxItem }) {
  if (item.summaryText && item.summaryState !== "pending") {
    return (
      <p className="whitespace-pre-wrap break-words text-sm text-foreground">
        {item.summaryText}
      </p>
    );
  }
  if (item.summaryState === "pending") {
    return <p className="text-sm italic text-muted-foreground">Summarizing…</p>;
  }
  return (
    <p className="text-sm italic text-muted-foreground">Summary unavailable</p>
  );
}

function InboxRow({
  item,
  projectName,
  now,
  onOpen,
  onDismiss,
  dismissPending,
}: {
  item: InboxItem;
  projectName: string | null;
  now: number;
  onOpen: (threadId: string) => void;
  onDismiss: (threadId: string) => void;
  dismissPending: boolean;
}) {
  const kind = KIND_PRESENTATION[item.kind];
  return (
    <li
      data-testid="inbox-item"
      data-thread-id={item.threadId}
      data-kind={item.kind}
      data-read={item.read ? "true" : "false"}
      className={cn(
        "flex gap-3 rounded-lg border border-border px-3 py-3",
        item.read ? "bg-transparent opacity-60" : "bg-state-hover",
      )}
    >
      <Icon
        name={kind.icon}
        aria-hidden="true"
        className={cn("mt-0.5 size-4 shrink-0", kind.iconClassName)}
      />
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <div className="flex items-start gap-2">
          <h2
            className={cn(
              "min-w-0 flex-1 break-words text-sm",
              item.read
                ? "font-normal text-muted-foreground"
                : "font-medium text-foreground",
            )}
          >
            {item.title}
          </h2>
          {item.read ? null : (
            <span
              role="img"
              aria-label="Unread"
              className="mt-1.5 size-2 shrink-0 rounded-full bg-foreground"
            />
          )}
        </div>
        <p className="text-xs text-muted-foreground">
          {kind.label}
          {projectName ? ` · ${projectName}` : ""} ·{" "}
          {formatRelativeTime(item.createdAt, now)}
        </p>
        <SummaryText item={item} />
        <div className="flex items-center gap-2 pt-1">
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => onOpen(item.threadId)}
          >
            Open thread
          </Button>
          <span title="Remove from Inbox. The thread is not changed.">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={dismissPending}
              onClick={() => onDismiss(item.threadId)}
            >
              Dismiss
            </Button>
          </span>
        </div>
      </div>
    </li>
  );
}

function InboxPanel(_props: PluginNavPanelProps) {
  const navigate = useBbNavigate();
  const now = useNow();
  const sidebar = useSidebarThreads();
  const query = useRpcQuery({
    contract: inboxRpcContract,
    method: "listItems",
    input: null,
  });
  const dismiss = useRpcMutation({
    contract: inboxRpcContract,
    method: "dismiss",
    optimistic: ({ threadId }, cache) => {
      cache.update("listItems", null, (current) => {
        const removed = current.items.find((it) => it.threadId === threadId);
        return {
          ...current,
          items: current.items.filter((it) => it.threadId !== threadId),
          unreadCount:
            removed && !removed.read
              ? Math.max(0, current.unreadCount - 1)
              : current.unreadCount,
        };
      });
    },
  });
  const dismissAll = useRpcMutation({
    contract: inboxRpcContract,
    method: "dismissAll",
    optimistic: (_input, cache) => {
      cache.update("listItems", null, (current) => ({
        ...current,
        items: [],
        unreadCount: 0,
      }));
    },
  });
  const projectNames = new Map(sidebar.projects.map((p) => [p.id, p.name]));
  const parsedData =
    query.data === undefined
      ? undefined
      : inboxRpcContract.listItems.output.safeParse(query.data);
  const data = parsedData?.success ? parsedData.data : undefined;
  const loadError =
    query.error ??
    (parsedData && !parsedData.success
      ? new Error("The inbox returned an unexpected response.")
      : null);
  const mutationError = dismiss.error ?? dismissAll.error;

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto flex w-full max-w-2xl flex-col gap-4 px-4 py-6">
        <header className="flex items-center gap-3">
          <div className="flex min-w-0 flex-1 flex-col">
            <h1 className="text-base font-medium text-foreground">Inbox</h1>
            {data && data.items.length > 0 ? (
              <p className="text-xs text-muted-foreground">
                {data.unreadCount} unread
              </p>
            ) : null}
          </div>
          {data && data.items.length > 0 ? (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={dismissAll.isPending}
              onClick={() => void dismissAll.mutate(null).catch(() => {})}
            >
              Dismiss all
            </Button>
          ) : null}
        </header>
        {data?.summariesDegraded ? (
          <p
            role="status"
            className="rounded-md bg-state-hover px-3 py-2 text-xs text-muted-foreground"
          >
            Summaries are temporarily unavailable. Items still appear with the
            thread text; once summaries recover, new items are summarized again.
          </p>
        ) : null}
        {mutationError ? (
          <p role="alert" className="text-xs text-destructive">
            Could not update the inbox: {mutationError.message}
          </p>
        ) : null}
        {loadError && !data ? (
          <div className="flex flex-col items-start gap-2">
            <p role="alert" className="text-sm text-destructive">
              Could not load the inbox: {loadError.message}
            </p>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => void query.refetch()}
            >
              Retry
            </Button>
          </div>
        ) : null}
        {!data && !loadError ? (
          <p className="text-sm text-muted-foreground">Loading…</p>
        ) : null}
        {data && data.items.length === 0 ? (
          <div
            data-testid="inbox-empty"
            className="flex flex-col items-center gap-2 py-16 text-center"
          >
            <Icon
              name="Mail"
              aria-hidden="true"
              className="size-5 text-subtle-foreground"
            />
            <p className="text-sm text-foreground">Nothing needs you</p>
            <p className="text-xs text-muted-foreground">
              Finished, failed, and waiting threads show up here.
            </p>
          </div>
        ) : null}
        {data && data.items.length > 0 ? (
          <ul className="flex flex-col gap-2">
            {data.items.map((item) => (
              <InboxRow
                key={item.threadId}
                item={item}
                projectName={projectNames.get(item.projectId) ?? null}
                now={now}
                onOpen={(threadId) => navigate.toThread(threadId)}
                onDismiss={(threadId) =>
                  void dismiss.mutate({ threadId }).catch(() => {})
                }
                dismissPending={dismiss.pendingInputs.some(
                  (input) => input.threadId === item.threadId,
                )}
              />
            ))}
          </ul>
        ) : null}
      </div>
    </div>
  );
}

export default definePluginApp((app) => {
  app.slots.experimental_appOverlay({
    id: "navigate",
    component: InboxNavigateOverlay,
  });
  app.commands.register({
    id: OPEN_COMMAND_ID,
    title: "Open Inbox",
    defaultShortcut: { key: "i", mod: true },
    run() {
      overlayNavigate?.toPluginPanel(PANEL_PATH);
    },
  });
  app.slots.navPanel({
    id: "inbox",
    title: "Inbox",
    icon: "Mail",
    path: PANEL_PATH,
    component: InboxPanel,
    experimental_hideFromNavigation: true,
  });
});
