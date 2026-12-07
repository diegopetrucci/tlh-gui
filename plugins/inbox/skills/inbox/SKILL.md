---
name: inbox
description: "List, clear, or open the BB Inbox of finished, failed, and waiting threads, configure its grace period and AI summaries, or disable the Inbox plugin."
---

# Inbox

The Inbox is a locked row above the sections of the thread list and a page at
`/plugins/bb--inbox/inbox`. It collects top-level threads that need you: each
item shows the thread title, a short summary, and a Dismiss button, and the row
shows the unread count. The plugin id is `bb--inbox`. It is fork-only (tlh).

```sh
bb inbox list [--json]
bb inbox dismiss <threadId> [--json]
bb inbox dismiss --all [--json]
bb inbox open [--json]
bb plugin config bb--inbox set <graceSeconds|summaries|summarizerModel> <value>
bb plugin disable bb--inbox
```

- `list` prints newest-first items as `threadId`, kind (`finished`, `failed`,
  `needs-input`), `read`/`unread`, title, then the summary, with a count line.
  `--json` prints `{ items, unreadCount, summariesDegraded }`; each item has
  `threadId`, `projectId`, `title`, `kind`, `createdAt`, `read`,
  `summaryState` (`pending`, `ready`, `unavailable`), `summaryText`, and
  `summaryAttempts`.
- `dismiss <threadId>` removes one item; an id that is not in the Inbox fails
  with `not_found`. `dismiss --all` removes every item and prints the count. Pass
  exactly one of the two. Dismiss never touches the thread itself.
- `open` prints the Inbox route, or the full URL when the server has
  `BB_APP_URL` set. It cannot open the app; open the printed location in bb.
  `--json` prints `{ route, url, opened: false }`.

The app also has an "Open Inbox" command (Cmd+I on macOS, Ctrl+I elsewhere)
that opens the Inbox page. You can rebind it in keyboard settings, and it is in
the command palette.

## What gets added

- Only primary threads: visible, top-level (no parent), not archived or
  deleted, and not the Inbox's own. Threads started by other plugins
  (automations, for example) count.
- A thread is added when it finishes a turn, fails, or asks for input
  (a question or approval), and is still unread after the grace period
  (`graceSeconds`, default 0, so items appear within about 2 seconds). Before adding, the plugin re-checks the
  source. A finish or failure you read during the grace period is not added.
  A question is added while it is still pending even if you read it, and
  shows as read; one you answered meanwhile is not added.
- Each attention event is added once. A new finish, failure, or question on
  the same thread produces a fresh item after its own grace period.

## What removes an item

- You reply in the thread, answer its question, archive it, or delete it.
- You press Dismiss, or run `bb inbox dismiss`.
- Reading the thread without replying keeps the item; it stays in the Inbox
  marked read (the unread count drops). Marking the source thread unread
  makes its item count as unread again.
- Items are re-validated on startup, so changes made while bb was stopped are
  reflected.

## Summaries

Each item gets a summary written by a hidden thread in the personal
project, run on Pi, or on TLH when Pi is not ready (title "Inbox summaries", reasoning `low`). It is reused across items
and replaced after about 150k tokens of context, or when the provider
changes (installing Pi moves summaries back to Pi; losing Pi moves them to
TLH). The thread's text is passed
as fenced, untrusted input.

Known risk, accepted: the summarizer thread runs with full permissions
(`permissionMode: "full"`), because the Inbox cannot ask you to approve
actions in a hidden thread. A prompt injection in a summarized thread's text
could therefore act with full permissions. Turn summaries off if that is not
acceptable.

Fallbacks: while a summary is generating the item shows "Summarizing…". If
summaries are off, or generation fails after a few attempts, the item shows
the truncated thread text (or a generic sentence when there is none) and
`summaryState` is `unavailable`. The Inbox page and `bb inbox list` show
that stored text. After repeated failures the plugin pauses
summaries for about ten minutes and reports `summariesDegraded: true`. A
`summarizerModel` the chosen provider does not offer (or whose model list
cannot be read) is ignored and that provider's default model is used; the
plugin is not put in a needs-configuration state. When neither Pi nor TLH is ready (confirmed, not just unknown), items show the
truncated thread text; an unknown readiness is retried like any failed summary; items that already fell back to thread text keep it.

## Settings

| Key               | Default | Meaning                                                                                         |
| ----------------- | ------- | ----------------------------------------------------------------------------------------------- |
| `graceSeconds`    | `0`     | How long a thread stays unread before it is added.                                              |
| `summaries`       | `true`  | Use a hidden Pi (or TLH) thread for summaries; when off, items show truncated thread text.      |
| `summarizerModel` | empty   | Model for summaries, used only if the chosen provider (Pi, or TLH) offers it; else its default. |

Set them with `bb plugin config bb--inbox set <key> <value>`; they apply to
new items.

## Disable (undo)

`bb plugin disable bb--inbox` stops collection and hides the Inbox row; the
Inbox page and `bb inbox` go away. Re-enable with
`bb plugin enable bb--inbox`. Stored items are kept while disabled, and are
re-validated when re-enabled. The hidden "Inbox summaries" thread can be
archived once disabled.
