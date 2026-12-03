import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";

export const INBOX_PLUGIN_ID = "bb--inbox";
export const INBOX_CHANGED_CHANNEL = "changed";
export const INBOX_ITEMS_TAG = "inbox:items";

export const inboxItemKindSchema = z.enum([
  "finished",
  "failed",
  "needs-input",
]);
export type InboxItemKind = z.infer<typeof inboxItemKindSchema>;

export const inboxSummaryStateSchema = z.enum([
  "pending",
  "ready",
  "unavailable",
]);
export type InboxSummaryState = z.infer<typeof inboxSummaryStateSchema>;

export const inboxItemSchema = z
  .object({
    threadId: z.string(),
    projectId: z.string(),
    title: z.string(),
    kind: inboxItemKindSchema,
    createdAt: z.number(),
    read: z.boolean(),
    summaryState: inboxSummaryStateSchema,
    summaryText: z.string().nullable(),
    summaryAttempts: z.number().int().nonnegative(),
  })
  .strict();
export type InboxItem = z.infer<typeof inboxItemSchema>;

export const inboxChangedSignalSchema = z
  .object({
    unreadCount: z.number().int().nonnegative(),
    summariesDegraded: z.boolean(),
  })
  .strict();
export type InboxChangedSignal = z.infer<typeof inboxChangedSignalSchema>;

export const inboxRpcContract = defineRpcContract({
  listItems: {
    input: z.null(),
    output: z
      .object({
        items: z.array(inboxItemSchema),
        unreadCount: z.number().int().nonnegative(),
        summariesDegraded: z.boolean(),
      })
      .strict(),
    tags: () => [INBOX_ITEMS_TAG],
  },
  unreadCount: {
    input: z.null(),
    output: z
      .object({
        count: z.number().int().nonnegative(),
        summariesDegraded: z.boolean(),
      })
      .strict(),
    tags: () => [INBOX_ITEMS_TAG],
  },
  markDone: {
    input: z.object({ threadId: z.string().min(1) }).strict(),
    output: z.object({ removed: z.boolean() }).strict(),
  },
  markAllDone: {
    input: z.null(),
    output: z.object({ removed: z.number().int().nonnegative() }).strict(),
  },
});
