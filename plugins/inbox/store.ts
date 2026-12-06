import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import {
  inboxItemKindSchema,
  inboxSummaryStateSchema,
  type InboxItem,
  type InboxItemKind,
} from "./contract.js";

type Db = ReturnType<BbPluginApi["storage"]["database"]>;

const MIGRATIONS = [
  `CREATE TABLE items (
     thread_id TEXT PRIMARY KEY,
     project_id TEXT NOT NULL,
     title TEXT NOT NULL,
     kind TEXT NOT NULL,
     revision TEXT NOT NULL,
     interaction_id TEXT,
     source_text TEXT NOT NULL,
     created_at INTEGER NOT NULL,
     baseline_seq INTEGER NOT NULL,
     is_read INTEGER NOT NULL DEFAULT 0,
     summary_state TEXT NOT NULL,
     summary_text TEXT,
     summary_attempts INTEGER NOT NULL DEFAULT 0,
     next_attempt_at INTEGER NOT NULL DEFAULT 0
   );
   CREATE INDEX items_summary_idx ON items(summary_state, next_attempt_at);
   CREATE TABLE pending (
     thread_id TEXT PRIMARY KEY,
     kind TEXT NOT NULL,
     revision TEXT NOT NULL,
     attention_at INTEGER NOT NULL,
     interaction_id TEXT,
     source_text TEXT NOT NULL,
     due_at INTEGER NOT NULL,
     tries INTEGER NOT NULL DEFAULT 0
   );
   CREATE INDEX pending_due_idx ON pending(due_at);
   CREATE TABLE handled (
     thread_id TEXT NOT NULL,
     revision TEXT NOT NULL,
     handled_at INTEGER NOT NULL,
     PRIMARY KEY (thread_id, revision)
   );`,
  "ALTER TABLE items ADD COLUMN attention_at INTEGER NOT NULL DEFAULT 0",
  "ALTER TABLE items ADD COLUMN checked_seq INTEGER NOT NULL DEFAULT 0",
  "ALTER TABLE pending ADD COLUMN read_at INTEGER NOT NULL DEFAULT 0",
];

const itemRowSchema = z.object({
  threadId: z.string(),
  projectId: z.string(),
  title: z.string(),
  kind: inboxItemKindSchema,
  revision: z.string(),
  attentionAt: z.number(),
  interactionId: z.string().nullable(),
  sourceText: z.string(),
  createdAt: z.number(),
  baselineSeq: z.number(),
  checkedSeq: z.number(),
  isRead: z.number(),
  summaryState: inboxSummaryStateSchema,
  summaryText: z.string().nullable(),
  summaryAttempts: z.number(),
  nextAttemptAt: z.number(),
});
export type StoredItem = z.infer<typeof itemRowSchema>;

const pendingRowSchema = z.object({
  threadId: z.string(),
  kind: inboxItemKindSchema,
  revision: z.string(),
  attentionAt: z.number(),
  interactionId: z.string().nullable(),
  sourceText: z.string(),
  dueAt: z.number(),
  tries: z.number(),
  readAt: z.number(),
});
export type PendingIntake = z.infer<typeof pendingRowSchema>;

export interface NewPendingIntake {
  threadId: string;
  kind: InboxItemKind;
  revision: string;
  attentionAt: number;
  interactionId: string | null;
  sourceText: string;
  dueAt: number;
}

export interface NewItem {
  threadId: string;
  projectId: string;
  title: string;
  kind: InboxItemKind;
  revision: string;
  attentionAt: number;
  interactionId: string | null;
  isRead: boolean;
  sourceText: string;
  createdAt: number;
  baselineSeq: number;
  summaryState: "pending" | "unavailable";
  summaryText: string | null;
}

const ITEM_COLUMNS = `thread_id AS threadId, project_id AS projectId, title, kind, revision,
  attention_at AS attentionAt,
  interaction_id AS interactionId, source_text AS sourceText, created_at AS createdAt,
  baseline_seq AS baselineSeq, checked_seq AS checkedSeq, is_read AS isRead, summary_state AS summaryState,
  summary_text AS summaryText, summary_attempts AS summaryAttempts,
  next_attempt_at AS nextAttemptAt`;

const PENDING_COLUMNS = `thread_id AS threadId, kind, revision, attention_at AS attentionAt,
  interaction_id AS interactionId, source_text AS sourceText, due_at AS dueAt, tries,
  read_at AS readAt`;

export function toPublicItem(row: StoredItem): InboxItem {
  return {
    threadId: row.threadId,
    projectId: row.projectId,
    title: row.title,
    kind: row.kind,
    createdAt: row.createdAt,
    read: row.isRead === 1,
    summaryState: row.summaryState,
    summaryText: row.summaryText,
    summaryAttempts: row.summaryAttempts,
  };
}

export interface HandledRow {
  threadId: string;
  revision: string;
  handledAt: number;
}

export type UpsertPendingResult = "stored" | "kept" | "stale";

export interface InboxStore {
  item(threadId: string): StoredItem | null;
  listItems(): StoredItem[];
  unreadCount(): number;
  pendingSummaryCount(): number;
  commitPending(intake: PendingIntake, item: NewItem): boolean;
  removeItem(
    threadId: string,
    revision: string,
    handledAt: number | null,
  ): boolean;
  removeAllItems(handledAt: number): StoredItem[];
  dropThread(threadId: string): { removedItem: boolean };
  markRead(threadId: string, readAt: number): boolean;
  markUnread(threadId: string, lastReadAt: number): boolean;
  advanceChecked(threadId: string, revision: string, seq: number): void;
  nextSummaryDue(now: number): StoredItem | null;
  earliestSummaryRetry(): number | null;
  completeSummary(threadId: string, revision: string, text: string): boolean;
  failSummary(
    threadId: string,
    revision: string,
    args: { nextAttemptAt: number; exhausted: boolean; fallbackText: string },
  ): boolean;
  upsertPending(intake: NewPendingIntake): UpsertPendingResult;
  pending(threadId: string): PendingIntake | null;
  pendingRows(): PendingIntake[];
  duePending(now: number): PendingIntake[];
  earliestPendingDue(): number | null;
  retryPending(threadId: string, revision: string, dueAt: number): boolean;
  markPendingRead(threadId: string, readAt: number): boolean;
  markPendingUnread(threadId: string, lastReadAt: number): boolean;
  dropPending(threadId: string, revision: string): boolean;
  isKnownRevision(threadId: string, revision: string): boolean;
  handledRows(): HandledRow[];
  deleteHandled(row: HandledRow): boolean;
}

export function createInboxStore(bb: BbPluginApi): InboxStore {
  const db: Db = bb.storage.database();
  bb.storage.migrate(db, MIGRATIONS);

  const parseItem = (row: unknown): StoredItem => itemRowSchema.parse(row);
  const parsePending = (row: unknown): PendingIntake =>
    pendingRowSchema.parse(row);

  const tx = <T>(fn: () => T): T => db.transaction(fn)();
  const isHandled = (threadId: string, revision: string): boolean =>
    db
      .prepare("SELECT 1 FROM handled WHERE thread_id=? AND revision=?")
      .get(threadId, revision) !== undefined;
  const readItem = (threadId: string): StoredItem | null => {
    const row = db
      .prepare(`SELECT ${ITEM_COLUMNS} FROM items WHERE thread_id=?`)
      .get(threadId);
    return row === undefined ? null : parseItem(row);
  };
  const readPending = (threadId: string): PendingIntake | null => {
    const row = db
      .prepare(`SELECT ${PENDING_COLUMNS} FROM pending WHERE thread_id=?`)
      .get(threadId);
    return row === undefined ? null : parsePending(row);
  };
  const markHandled = (
    threadId: string,
    revision: string,
    handledAt: number,
  ): void => {
    db.prepare(
      "INSERT OR REPLACE INTO handled (thread_id, revision, handled_at) VALUES (?, ?, ?)",
    ).run(threadId, revision, handledAt);
  };

  return {
    item: readItem,
    pending: readPending,
    pendingRows() {
      return db
        .prepare(`SELECT ${PENDING_COLUMNS} FROM pending ORDER BY due_at`)
        .all()
        .map(parsePending);
    },
    listItems() {
      return db
        .prepare(
          `SELECT ${ITEM_COLUMNS} FROM items
           ORDER BY (kind='needs-input') DESC, created_at DESC, rowid DESC`,
        )
        .all()
        .map(parseItem);
    },
    unreadCount() {
      return z
        .object({ count: z.number() })
        .parse(
          db
            .prepare("SELECT count(*) AS count FROM items WHERE is_read=0")
            .get(),
        ).count;
    },
    pendingSummaryCount() {
      return z
        .object({ count: z.number() })
        .parse(
          db
            .prepare(
              "SELECT count(*) AS count FROM items WHERE summary_state='pending'",
            )
            .get(),
        ).count;
    },
    commitPending(intake, item) {
      return tx(() => {
        const row = readPending(intake.threadId);
        if (row === null || row.revision !== intake.revision) return false;
        db.prepare("DELETE FROM pending WHERE thread_id=?").run(
          intake.threadId,
        );
        if (
          isHandled(item.threadId, item.revision) ||
          readItem(item.threadId)?.revision === item.revision
        ) {
          return false;
        }
        db.prepare(
          `INSERT OR REPLACE INTO items (thread_id, project_id, title, kind, revision,
             attention_at, interaction_id, source_text, created_at, baseline_seq,
             is_read, summary_state, summary_text, summary_attempts, next_attempt_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0)`,
        ).run(
          item.threadId,
          item.projectId,
          item.title,
          item.kind,
          item.revision,
          item.attentionAt,
          item.interactionId,
          item.sourceText,
          item.createdAt,
          item.baselineSeq,
          item.isRead ? 1 : 0,
          item.summaryState,
          item.summaryText,
        );
        return true;
      });
    },
    removeItem(threadId, revision, handledAt) {
      return tx(() => {
        const changed =
          db
            .prepare("DELETE FROM items WHERE thread_id=? AND revision=?")
            .run(threadId, revision).changes > 0;
        if (changed && handledAt !== null) {
          markHandled(threadId, revision, handledAt);
        }
        return changed;
      });
    },
    removeAllItems(handledAt) {
      return tx(() => {
        const rows = db
          .prepare(`SELECT ${ITEM_COLUMNS} FROM items`)
          .all()
          .map(parseItem);
        db.prepare("DELETE FROM items").run();
        for (const row of rows)
          markHandled(row.threadId, row.revision, handledAt);
        return rows;
      });
    },
    dropThread(threadId) {
      return tx(() => {
        db.prepare("DELETE FROM pending WHERE thread_id=?").run(threadId);
        db.prepare("DELETE FROM handled WHERE thread_id=?").run(threadId);
        const removedItem =
          db.prepare("DELETE FROM items WHERE thread_id=?").run(threadId)
            .changes > 0;
        return { removedItem };
      });
    },
    markRead(threadId, readAt) {
      return (
        db
          .prepare(
            "UPDATE items SET is_read=1 WHERE thread_id=? AND is_read=0 AND attention_at<=?",
          )
          .run(threadId, readAt).changes > 0
      );
    },
    markUnread(threadId, lastReadAt) {
      return (
        db
          .prepare(
            "UPDATE items SET is_read=0 WHERE thread_id=? AND is_read=1 AND attention_at>?",
          )
          .run(threadId, lastReadAt).changes > 0
      );
    },
    advanceChecked(threadId, revision, seq) {
      db.prepare(
        "UPDATE items SET checked_seq=? WHERE thread_id=? AND revision=? AND checked_seq<?",
      ).run(seq, threadId, revision, seq);
    },
    nextSummaryDue(now) {
      const row = db
        .prepare(
          `SELECT ${ITEM_COLUMNS} FROM items
           WHERE summary_state='pending' AND next_attempt_at<=?
           ORDER BY (kind='needs-input') DESC, created_at ASC LIMIT 1`,
        )
        .get(now);
      return row === undefined ? null : parseItem(row);
    },
    earliestSummaryRetry() {
      return z
        .object({ at: z.number().nullable() })
        .parse(
          db
            .prepare(
              "SELECT min(next_attempt_at) AS at FROM items WHERE summary_state='pending'",
            )
            .get(),
        ).at;
    },
    completeSummary(threadId, revision, text) {
      return (
        db
          .prepare(
            `UPDATE items SET summary_state='ready', summary_text=?
             WHERE thread_id=? AND revision=? AND summary_state='pending'`,
          )
          .run(text, threadId, revision).changes > 0
      );
    },
    failSummary(threadId, revision, args) {
      const result = args.exhausted
        ? db
            .prepare(
              `UPDATE items SET summary_state='unavailable', summary_text=?,
                 summary_attempts=summary_attempts+1
               WHERE thread_id=? AND revision=? AND summary_state='pending'`,
            )
            .run(args.fallbackText, threadId, revision)
        : db
            .prepare(
              `UPDATE items SET summary_attempts=summary_attempts+1, next_attempt_at=?
               WHERE thread_id=? AND revision=? AND summary_state='pending'`,
            )
            .run(args.nextAttemptAt, threadId, revision);
      return result.changes > 0;
    },
    upsertPending(intake) {
      return tx(() => {
        const existing = readPending(intake.threadId);
        if (existing !== null) {
          if (existing.revision === intake.revision) return "kept";
          if (existing.attentionAt > intake.attentionAt) return "stale";
        }
        const item = readItem(intake.threadId);
        if (item !== null) {
          if (item.revision === intake.revision) return "kept";
          if (item.attentionAt > intake.attentionAt) return "stale";
        }
        if (isHandled(intake.threadId, intake.revision)) return "kept";
        db.prepare(
          `INSERT OR REPLACE INTO pending (thread_id, kind, revision, attention_at,
             interaction_id, source_text, due_at, tries)
           VALUES (?, ?, ?, ?, ?, ?, ?, 0)`,
        ).run(
          intake.threadId,
          intake.kind,
          intake.revision,
          intake.attentionAt,
          intake.interactionId,
          intake.sourceText,
          intake.dueAt,
        );
        return "stored";
      });
    },
    duePending(now) {
      return db
        .prepare(
          `SELECT ${PENDING_COLUMNS} FROM pending WHERE due_at<=?
           ORDER BY (kind='needs-input') DESC, attention_at ASC, thread_id`,
        )
        .all(now)
        .map(parsePending);
    },
    earliestPendingDue() {
      return z
        .object({ at: z.number().nullable() })
        .parse(db.prepare("SELECT min(due_at) AS at FROM pending").get()).at;
    },
    retryPending(threadId, revision, dueAt) {
      return (
        db
          .prepare(
            "UPDATE pending SET due_at=?, tries=tries+1 WHERE thread_id=? AND revision=?",
          )
          .run(dueAt, threadId, revision).changes > 0
      );
    },
    markPendingRead(threadId, readAt) {
      return (
        db
          .prepare(
            "UPDATE pending SET read_at=max(read_at, ?) WHERE thread_id=?",
          )
          .run(readAt, threadId).changes > 0
      );
    },
    markPendingUnread(threadId, lastReadAt) {
      return (
        db
          .prepare(
            "UPDATE pending SET read_at=? WHERE thread_id=? AND read_at>?",
          )
          .run(lastReadAt, threadId, lastReadAt).changes > 0
      );
    },
    dropPending(threadId, revision) {
      return (
        db
          .prepare("DELETE FROM pending WHERE thread_id=? AND revision=?")
          .run(threadId, revision).changes > 0
      );
    },
    isKnownRevision(threadId, revision) {
      return (
        isHandled(threadId, revision) ||
        readItem(threadId)?.revision === revision ||
        readPending(threadId)?.revision === revision
      );
    },
    handledRows() {
      return z
        .array(
          z.object({
            threadId: z.string(),
            revision: z.string(),
            handledAt: z.number(),
          }),
        )
        .parse(
          db
            .prepare(
              "SELECT thread_id AS threadId, revision, handled_at AS handledAt FROM handled",
            )
            .all(),
        );
    },
    deleteHandled(row) {
      return (
        db
          .prepare(
            "DELETE FROM handled WHERE thread_id=? AND revision=? AND handled_at=?",
          )
          .run(row.threadId, row.revision, row.handledAt).changes > 0
      );
    },
  };
}
