import {
  PluginCliError,
  cliCommand,
  defineCli,
  type PluginCliRegistration,
} from "@get-bb/plugin-sdk";
import type { InboxItem } from "./contract.js";

export const INBOX_ROUTE = "/plugins/bb--inbox/inbox";

export interface InboxCliActions {
  list(): {
    items: InboxItem[];
    unreadCount: number;
    summariesDegraded: boolean;
  };
  dismiss(threadId: string): { removed: boolean };
  dismissAll(): { removed: number };
  appUrl(): string | null;
}

const JSON_OPTION = {
  type: "boolean",
  description: "Emit machine-readable JSON",
} as const;

const CONTROL_SEQUENCES =
  /\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)?|\u001b\[[0-?]*[ -/]*[@-~]|\u001b[P^_X][^\u001b]*(?:\u001b\\)?|\u001b[@-Z\\-_]|\u009b[0-?]*[ -/]*[@-~]/g;

function sanitizeText(text: string): string {
  return text
    .replace(CONTROL_SEQUENCES, "")
    .replace(/\r\n?|\u2028|\u2029|\u0085/g, "\n")
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g, "");
}

function summaryLine(item: InboxItem): string {
  if (item.summaryText && item.summaryState !== "pending") {
    return item.summaryText;
  }
  if (item.summaryState === "pending") return "(summarizing)";
  return "(summary unavailable)";
}

function formatList(result: ReturnType<InboxCliActions["list"]>): string {
  if (result.items.length === 0) return "Inbox is empty";
  const lines = result.items.flatMap((item) => [
    `${sanitizeText(item.threadId).replace(/\s+/g, " ")}\t${item.kind}\t${item.read ? "read" : "unread"}\t${sanitizeText(item.title).replace(/\s+/g, " ").trim()}`,
    ...sanitizeText(summaryLine(item))
      .split("\n")
      .map((line) => `  ${line}`),
  ]);
  lines.push("", `${result.items.length} items, ${result.unreadCount} unread`);
  if (result.summariesDegraded) {
    lines.push("Summaries are degraded; some items show the thread text.");
  }
  return lines.join("\n");
}

export function inboxCli(actions: InboxCliActions): PluginCliRegistration {
  return defineCli({
    name: "inbox",
    summary: "List and clear the Inbox of threads waiting for you",
    description:
      "The Inbox collects finished, failed and waiting top-level threads until you reply, answer, archive or dismiss them.",
    commands: {
      list: cliCommand({
        summary: "List Inbox items, newest first",
        options: { json: JSON_OPTION },
        run(input) {
          const result = actions.list();
          return {
            exitCode: 0,
            stdout: input.options.json
              ? JSON.stringify(result)
              : formatList(result),
          };
        },
      }),
      dismiss: cliCommand({
        summary: "Remove one thread from the Inbox, or all of them with --all",
        positionals: [
          {
            name: "threadId",
            description: "Thread to remove; omit with --all",
            required: false,
          },
        ],
        options: {
          all: {
            type: "boolean",
            description: "Remove every Inbox item",
          },
          json: JSON_OPTION,
        },
        run(input) {
          const threadId = input.positionals.threadId;
          const all = input.options.all === true;
          if ((threadId === undefined) === !all) {
            throw new PluginCliError("Pass a thread id or --all, not both", {
              code: "invalid_arguments",
              hint: "Use `bb inbox dismiss <threadId>` or `bb inbox dismiss --all`.",
            });
          }
          if (all) {
            const { removed } = actions.dismissAll();
            return {
              exitCode: 0,
              stdout: input.options.json
                ? JSON.stringify({ ok: true, removed })
                : `Removed ${removed} ${removed === 1 ? "item" : "items"} from the Inbox`,
            };
          }
          const id = threadId as string;
          const { removed } = actions.dismiss(id);
          if (!removed) {
            throw new PluginCliError(`Thread ${id} is not in the Inbox`, {
              code: "not_found",
              hint: "Run `bb inbox list` to see the current items.",
            });
          }
          return {
            exitCode: 0,
            stdout: input.options.json
              ? JSON.stringify({ ok: true, removed: 1 })
              : `Removed ${id} from the Inbox`,
          };
        },
      }),
      open: cliCommand({
        summary: "Print the Inbox page location",
        description:
          "Prints the Inbox route. The CLI cannot open the app for you, so open the printed location in bb. The full URL is printed only when the server has BB_APP_URL configured.",
        options: { json: JSON_OPTION },
        run(input) {
          const appUrl = actions.appUrl();
          const url =
            appUrl === null
              ? null
              : `${appUrl.replace(/\/+$/, "")}${INBOX_ROUTE}`;
          return {
            exitCode: 0,
            stdout: input.options.json
              ? JSON.stringify({ route: INBOX_ROUTE, url, opened: false })
              : (url ?? INBOX_ROUTE),
          };
        },
      }),
    },
  });
}
