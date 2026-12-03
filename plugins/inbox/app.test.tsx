// @vitest-environment jsdom
import { cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import inboxApp from "./app";
import { INBOX_ITEMS_TAG, inboxRpcContract, type InboxItem } from "./contract";
import { formatRelativeTime } from "./app";

const app = await loadPluginApp(() => import("./app"));
afterEach(cleanup);

const NOW = Date.now();

function item(overrides: Partial<InboxItem> & { threadId: string }): InboxItem {
  return {
    projectId: "proj_a",
    title: `Thread ${overrides.threadId}`,
    kind: "finished",
    createdAt: NOW - 5 * 60_000,
    read: false,
    summaryState: "ready",
    summaryText: "All done.",
    summaryAttempts: 1,
    ...overrides,
  };
}

function mount(initial: InboxItem[], degraded = false) {
  let items = initial;
  let summariesDegraded = degraded;
  const Component = app.navPanels[0]!.component;
  const slot = renderSlot<{ subPath: string }>(
    { component: Component },
    { subPath: "" },
    {
      sidebarThreads: {
        projects: [
          {
            id: "proj_a",
            name: "Alpha project",
            isPersonal: false,
            href: "/projects/proj_a",
            settingsHref: "/projects/proj_a/settings",
          },
        ],
      },
      rpc: {
        listItems: () => ({
          items,
          unreadCount: items.filter((it) => !it.read).length,
          summariesDegraded,
        }),
        dismiss: (raw) => {
          const { threadId } = inboxRpcContract.dismiss.input.parse(raw);
          const before = items.length;
          items = items.filter((it) => it.threadId !== threadId);
          return { removed: items.length < before };
        },
        dismissAll: () => {
          const removed = items.length;
          items = [];
          return { removed };
        },
      },
    },
  );
  return {
    slot,
    page: within(slot.container),
    async setItems(next: InboxItem[], degradedNext = summariesDegraded) {
      items = next;
      summariesDegraded = degradedNext;
      await slot.experimental_invalidateRpc([INBOX_ITEMS_TAG]);
    },
  };
}

it("registers a hidden nav panel", () => {
  expect(app.navPanels).toHaveLength(1);
  expect(app.navPanels[0]).toMatchObject({
    path: "inbox",
    experimental_hideFromNavigation: true,
  });
});

it("renders each kind and summary state with project and time", async () => {
  const { page } = mount([
    item({ threadId: "a", kind: "finished", summaryText: "Shipped it." }),
    item({
      threadId: "b",
      kind: "failed",
      summaryState: "pending",
      summaryText: null,
    }),
    item({
      threadId: "c",
      kind: "needs-input",
      summaryState: "unavailable",
      summaryText: null,
    }),
  ]);
  const rows = await page.findAllByTestId("inbox-item");
  expect(rows).toHaveLength(3);
  expect(within(rows[0]!).getByText("Shipped it.")).toBeTruthy();
  expect(
    within(rows[0]!).getByText(/Finished · Alpha project · 5m ago/),
  ).toBeTruthy();
  expect(within(rows[1]!).getByText(/^Failed/)).toBeTruthy();
  expect(within(rows[1]!).getByText("Summarizing…")).toBeTruthy();
  expect(within(rows[2]!).getByText(/^Needs you/)).toBeTruthy();
  expect(within(rows[2]!).getByText("Summary unavailable")).toBeTruthy();
});

it("shows the stored fallback text for unavailable summaries", async () => {
  const { page } = mount([
    item({
      threadId: "a",
      summaryState: "unavailable",
      summaryText: "Raw thread text",
    }),
  ]);
  expect(await page.findByText("Raw thread text")).toBeTruthy();
  expect(page.queryByText("Summary unavailable")).toBeNull();
});

it("de-emphasises read items", async () => {
  const { page } = mount([
    item({ threadId: "u", read: false }),
    item({ threadId: "r", read: true }),
  ]);
  const rows = await page.findAllByTestId("inbox-item");
  expect(rows[0]!.dataset.read).toBe("false");
  expect(rows[0]!.className).not.toContain("opacity-60");
  expect(within(rows[0]!).getByRole("img", { name: "Unread" })).toBeTruthy();
  expect(rows[1]!.dataset.read).toBe("true");
  expect(rows[1]!.className).toContain("opacity-60");
  expect(within(rows[1]!).queryByRole("img", { name: "Unread" })).toBeNull();
});

it("opens the source thread", async () => {
  const { page, slot } = mount([item({ threadId: "thr_open" })]);
  fireEvent.click(await page.findByRole("button", { name: "Open thread" }));
  expect(slot.navigateCalls).toEqual([
    expect.objectContaining({ method: "toThread", threadId: "thr_open" }),
  ]);
});

it("removes an item when dismissed", async () => {
  const { page, slot } = mount([
    item({ threadId: "a" }),
    item({ threadId: "b" }),
  ]);
  const rows = await page.findAllByTestId("inbox-item");
  expect(
    within(rows[0]!).getByRole("button", { name: "Dismiss" }).parentElement
      ?.title,
  ).toBe("Remove from Inbox. The thread is not changed.");
  fireEvent.click(within(rows[0]!).getByRole("button", { name: "Dismiss" }));
  await waitFor(() =>
    expect(page.getAllByTestId("inbox-item")).toHaveLength(1),
  );
  expect(page.getByTestId("inbox-item").dataset.threadId).toBe("b");
  expect(slot.rpcCalls.some((call) => call.method === "dismiss")).toBe(true);
});

it("clears everything with Dismiss all and shows the empty state", async () => {
  const { page } = mount([item({ threadId: "a" }), item({ threadId: "b" })]);
  fireEvent.click(await page.findByRole("button", { name: "Dismiss all" }));
  expect(await page.findByTestId("inbox-empty")).toBeTruthy();
  expect(page.getByText("Nothing needs you")).toBeTruthy();
});

it("shows the empty state when there are no items", async () => {
  const { page } = mount([]);
  expect(await page.findByTestId("inbox-empty")).toBeTruthy();
  expect(page.queryByRole("button", { name: "Dismiss all" })).toBeNull();
});

it("applies live inserts, updates and removals without reordering others", async () => {
  const { page, setItems } = mount([
    item({ threadId: "a", summaryState: "pending", summaryText: null }),
    item({ threadId: "b" }),
  ]);
  await page.findAllByTestId("inbox-item");
  const order = () =>
    page.getAllByTestId("inbox-item").map((row) => row.dataset.threadId);

  await setItems([
    item({ threadId: "n", createdAt: NOW }),
    item({ threadId: "a", summaryText: "Now summarized." }),
    item({ threadId: "b" }),
  ]);
  await waitFor(() => expect(order()).toEqual(["n", "a", "b"]));
  expect(page.getByText("Now summarized.")).toBeTruthy();
  expect(page.queryByText("Summarizing…")).toBeNull();

  await setItems([
    item({ threadId: "n", createdAt: NOW }),
    item({ threadId: "b" }),
  ]);
  await waitFor(() => expect(order()).toEqual(["n", "b"]));
});

it("shows a quiet notice when summaries are degraded", async () => {
  const { page, setItems } = mount(
    [item({ threadId: "a", summaryState: "unavailable", summaryText: null })],
    true,
  );
  const notice = await page.findByRole("status");
  expect(notice.textContent).toContain("Summaries are temporarily unavailable");
  expect(notice.textContent).not.toContain("fill in");
  expect(page.getByText("Summary unavailable")).toBeTruthy();
  await setItems([item({ threadId: "a" })], false);
  await waitFor(() => expect(page.queryByRole("status")).toBeNull());
});

it("formats relative time", () => {
  expect(formatRelativeTime(NOW, NOW)).toBe("just now");
  expect(formatRelativeTime(NOW - 90_000, NOW)).toBe("1m ago");
  expect(formatRelativeTime(NOW - 3 * 3_600_000, NOW)).toBe("3h ago");
  expect(formatRelativeTime(NOW - 2 * 86_400_000, NOW)).toBe("2d ago");
});

type Builder = Parameters<typeof inboxApp.setup>[0];
type RegisteredCommand = {
  id: string;
  title: string;
  defaultShortcut: { key: string; mod: boolean };
  run: () => void;
};

function captureCommands(): RegisteredCommand[] {
  const commands: RegisteredCommand[] = [];
  const noop = new Proxy(() => {}, { get: () => noop, apply: () => {} });
  const stub = {
    slots: noop,
    commands: { register: (c: RegisteredCommand) => commands.push(c) },
  };
  inboxApp.setup(stub as unknown as Builder);
  return commands;
}

it("registers Open Inbox with Mod+I and navigates to the inbox panel once the overlay is mounted", () => {
  const [command, ...rest] = captureCommands();
  expect(rest).toEqual([]);
  expect(command).toMatchObject({
    id: "open",
    title: "Open Inbox",
    defaultShortcut: { key: "i", mod: true },
  });
  command!.run();

  const overlay = renderSlot(
    { component: app.appOverlays[0]!.component },
    {},
    {},
  );
  expect(overlay.navigateCalls).toEqual([]);
  command!.run();
  expect(overlay.navigateCalls).toEqual([
    expect.objectContaining({ method: "toPluginPanel", path: "inbox" }),
  ]);

  overlay.unmount();
  command!.run();
  expect(overlay.navigateCalls).toHaveLength(1);
});
