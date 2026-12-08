// @vitest-environment jsdom

import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PluginThreadListProps } from "@get-bb/plugin-sdk/app";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { makePluginProject, makeSidebarThread } from "./app/model/fixtures.js";
import {
  resetPreferencesSyncForTest,
  setPreferencesMirrorStorageForTest,
} from "./app/preferences/preferences-sync.js";
import {
  defaultPreferences,
  type PreferenceValues,
} from "./shared/preferences.js";
import { INBOX_HREF, INBOX_ITEMS_TAG } from "./app/list/InboxRow.js";

const app = await loadPluginApp(() => import("./app"));
const registration = app.threadLists[0];
if (!registration) throw new Error("thread-list slot not registered");

const PROJECTS = [
  makePluginProject({
    id: "proj_personal",
    name: "Personal",
    isPersonal: true,
  }),
  makePluginProject({ id: "proj_app", name: "App" }),
];

function pinned(id: string, pinnedAt: number, pinSortKey: string) {
  return makeSidebarThread({
    id,
    projectId: "proj_app",
    title: `Pinned ${id}`,
    isPinned: true,
    pinnedAt,
    pinSortKey,
    createdAt: pinnedAt,
    updatedAt: pinnedAt,
    latestAttentionAt: pinnedAt,
  });
}

const PINNED_THREADS = [pinned("thr_a", 10, "a"), pinned("thr_b", 11, "b")];
const LOOSE_THREAD = makeSidebarThread({
  id: "thr_loose",
  projectId: "proj_app",
  title: "Loose thread",
  createdAt: 5,
  updatedAt: 5,
  latestAttentionAt: 5,
});

function renderList({
  preferences = {},
  threads = [...PINNED_THREADS, LOOSE_THREAD],
  unreadCount,
  onNavigate = vi.fn(),
  pluginCommandShortcuts,
  isShortcutModifierHeld = false,
}: {
  preferences?: Partial<PreferenceValues>;
  threads?: ReturnType<typeof makeSidebarThread>[];
  unreadCount?: () => unknown;
  onNavigate?: () => void;
  pluginCommandShortcuts?: Record<
    string,
    { ariaKeyshortcuts: string; label: string }
  >;
  isShortcutModifierHeld?: boolean;
}) {
  setPreferencesMirrorStorageForTest(null);
  const props: PluginThreadListProps = {
    activeThreadId: null,
    activeProjectId: null,
    isCompactViewport: false,
    onNavigate,
    searchQuery: "",
  };
  return renderSlot(registration, props, {
    ...(pluginCommandShortcuts ? { pluginCommandShortcuts } : {}),
    sidebarNavigation: { isShortcutModifierHeld },
    sidebarThreads: { projects: PROJECTS, sections: [], threads },
    rpc: {
      listPreferences: () => ({
        preferences: { ...defaultPreferences(), ...preferences },
      }),
      setPreference: (input: unknown) => input,
      ...(unreadCount ? { unreadCount } : {}),
    },
  });
}

function orderedRows(): string[] {
  return Array.from(
    document.querySelectorAll(
      "[data-sidebar-inbox-row], [data-sidebar-thread-id]",
    ),
    (element) =>
      element.hasAttribute("data-sidebar-inbox-row")
        ? "inbox"
        : (element.getAttribute("data-sidebar-thread-id") ?? ""),
  );
}

function pinnedHeader() {
  return document.querySelector(
    '[data-sidebar-sticky-tier="label"] [title="Pinned"]',
  );
}

function inboxIsAbovePinnedHeader(): boolean {
  const row = document.querySelector("[data-sidebar-inbox-row]");
  const header = pinnedHeader();
  if (!row || !header) return false;
  return Boolean(
    row.compareDocumentPosition(header) & Node.DOCUMENT_POSITION_FOLLOWING,
  );
}

function pinnedContainsInbox(): boolean {
  const header = pinnedHeader();
  const section = header?.closest("[data-sidebar-section], section");
  return Boolean(section?.querySelector("[data-sidebar-inbox-row]"));
}

const INBOX_STICKY_LEADING_HEIGHT =
  "calc(var(--bb-sidebar-sticky-row-height) + var(--bb-sidebar-sticky-leading-gap))";

function stickyLeadingWrapper(): Element | null {
  return document.querySelector("[data-sidebar-sticky-leading]");
}

function requireStickyStack(): Element {
  const stack = document.querySelector("[data-sidebar-sticky-stack]");
  if (stack === null) throw new Error("sidebar sticky stack is not rendered");
  return stack;
}

function stickyStackStyle(): string {
  return requireStickyStack().getAttribute("style") ?? "";
}

function expectNoInboxLeadingOffset(): void {
  expect(document.querySelector("[data-sidebar-sticky-stack]")).not.toBeNull();
  expect(stickyLeadingWrapper()).toBeNull();
  expect(stickyStackStyle()).not.toContain(
    "--bb-sidebar-sticky-leading-height",
  );
}

afterEach(() => {
  cleanup();
  resetPreferencesSyncForTest();
  setPreferencesMirrorStorageForTest(undefined);
  window.history.replaceState(null, "", "/");
});

describe("thread-list Inbox row", () => {
  it.each(["chronological", "project", "machine"] as const)(
    "renders once above the first section in %s mode, pinned order unchanged",
    async (organizationMode) => {
      renderList({
        preferences: { organizationMode },
        unreadCount: () => ({ count: 3, summariesDegraded: false }),
      });
      await screen.findByLabelText("Inbox, 3 unread");
      expect(orderedRows().slice(0, 3)).toEqual(["inbox", "thr_a", "thr_b"]);
      expect(
        document.querySelectorAll("[data-sidebar-inbox-row]"),
      ).toHaveLength(1);
      expect(inboxIsAbovePinnedHeader()).toBe(true);
      expect(pinnedContainsInbox()).toBe(false);
    },
  );

  it("stays above all sections when Pinned is collapsed", async () => {
    renderList({
      preferences: { collapsedSections: ["pinned"] },
      unreadCount: () => ({ count: 3, summariesDegraded: false }),
    });
    await screen.findByLabelText("Inbox, 3 unread");
    expect(orderedRows()[0]).toBe("inbox");
    expect(pinnedHeader()).not.toBeNull();
  });

  it.each([
    ["chronological", "manualSectionOrder", ["threads", "sections", "pinned"]],
    ["project", "sectionOrder", ["threads", "projects", "pinned"]],
    ["machine", "machineSectionOrder", ["threads", "machines", "pinned"]],
  ] as const)(
    "stays above all sections when Pinned is moved last in %s mode",
    async (organizationMode, key, order) => {
      renderList({
        preferences: { organizationMode, [key]: [...order] },
        unreadCount: () => ({ count: 3, summariesDegraded: false }),
      });
      await screen.findByLabelText("Inbox, 3 unread");
      expect(inboxIsAbovePinnedHeader()).toBe(true);
      const rows = orderedRows();
      expect(rows[0]).toBe("inbox");
      expect(rows.indexOf("thr_loose")).toBeLessThan(rows.indexOf("thr_a"));
    },
  );

  it("leaves Pinned absent when nothing is pinned, with the row present", async () => {
    renderList({
      threads: [LOOSE_THREAD],
      unreadCount: () => ({ count: 1, summariesDegraded: false }),
    });
    await screen.findByLabelText("Inbox, 1 unread");
    expect(pinnedHeader()).toBeNull();
  });

  it("shows the unread count and updates it when the inbox invalidates", async () => {
    let count = 2;
    const slot = renderList({
      unreadCount: () => ({ count, summariesDegraded: false }),
    });
    const row = await screen.findByLabelText("Inbox, 2 unread");
    expect(row.querySelector("[data-sidebar-inbox-count]")?.textContent).toBe(
      "2",
    );
    count = 5;
    await slot.experimental_invalidateRpc([INBOX_ITEMS_TAG], "bb--inbox");
    await screen.findByLabelText("Inbox, 5 unread");
  });

  it("omits the count badge at zero but keeps the row", async () => {
    renderList({
      unreadCount: () => ({ count: 0, summariesDegraded: false }),
    });
    const row = await screen.findByLabelText("Inbox");
    expect(row.querySelector("[data-sidebar-inbox-count]")).toBeNull();
  });

  it("links to the Inbox page, closes the drawer, and shows the active state", async () => {
    const onNavigate = vi.fn();
    renderList({
      onNavigate,
      unreadCount: () => ({ count: 1, summariesDegraded: false }),
    });
    const row = await screen.findByLabelText("Inbox, 1 unread");
    expect(row.getAttribute("href")).toBe("/plugins/bb--inbox/inbox");
    expect(INBOX_HREF).toBe("/plugins/bb--inbox/inbox");
    expect(row.getAttribute("aria-current")).toBeNull();
    fireEvent.click(row);
    expect(onNavigate).toHaveBeenCalledTimes(1);
  });

  it("clears the active state when in-app navigation leaves the Inbox, without the Navigation API", async () => {
    expect((window as { navigation?: unknown }).navigation).toBeUndefined();
    window.history.replaceState(null, "", INBOX_HREF);
    const props: PluginThreadListProps = {
      activeThreadId: null,
      activeProjectId: null,
      isCompactViewport: false,
      onNavigate: vi.fn(),
      searchQuery: "",
    };
    const slot = renderList({
      unreadCount: () => ({ count: 1, summariesDegraded: false }),
    });
    const row = await screen.findByLabelText("Inbox, 1 unread");
    expect(row.getAttribute("aria-current")).toBe("page");
    const List = registration!.component;
    window.history.pushState(null, "", "/projects/proj_app/threads/thr_a");
    slot.rerender(<List {...props} activeThreadId="thr_a" />);
    await waitFor(() =>
      expect(
        screen.getByLabelText("Inbox, 1 unread").getAttribute("aria-current"),
      ).toBeNull(),
    );
    window.history.pushState(null, "", INBOX_HREF);
    slot.rerender(<List {...props} />);
    await waitFor(() =>
      expect(
        screen.getByLabelText("Inbox, 1 unread").getAttribute("aria-current"),
      ).toBe("page"),
    );
  });

  it("is active when the Inbox page is already open", async () => {
    window.history.replaceState(null, "", "/plugins/bb--inbox/inbox");
    renderList({
      unreadCount: () => ({ count: 1, summariesDegraded: false }),
    });
    const row = await screen.findByLabelText("Inbox, 1 unread");
    expect(row.getAttribute("aria-current")).toBe("page");
  });

  it("shows the Inbox shortcut in a tooltip only after the hover delay when bound", async () => {
    renderList({
      unreadCount: () => ({ count: 1, summariesDegraded: false }),
      pluginCommandShortcuts: {
        "bb--inbox/open": { ariaKeyshortcuts: "Meta+Shift+I", label: "⇧⌘I" },
      },
    });
    const row = await screen.findByLabelText("Inbox, 1 unread");
    expect(row.getAttribute("aria-keyshortcuts")).toBe("Meta+Shift+I");
    vi.useFakeTimers();
    try {
      fireEvent.pointerMove(row, { pointerType: "mouse" });
      act(() => {
        vi.advanceTimersByTime(699);
      });
      expect(screen.queryByText("⇧⌘I")).toBeNull();
      act(() => {
        vi.advanceTimersByTime(1);
      });
      expect(screen.getAllByText("⇧⌘I").length).toBeGreaterThan(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("reveals the Open Inbox label only while the app command modifier is held", async () => {
    const shortcut = {
      "bb--inbox/open": { ariaKeyshortcuts: "Meta+I", label: "⌘I" },
    };
    renderList({
      isShortcutModifierHeld: true,
      unreadCount: () => ({ count: 2, summariesDegraded: false }),
      pluginCommandShortcuts: shortcut,
    });
    const held = await screen.findByLabelText("Inbox, 2 unread");
    expect(held.querySelector("kbd")?.textContent).toBe("⌘I");
    expect(held.querySelector("[data-sidebar-inbox-count]")).toBeNull();
    expect(held.getAttribute("aria-keyshortcuts")).toBe("Meta+I");

    cleanup();
    renderList({
      unreadCount: () => ({ count: 2, summariesDegraded: false }),
      pluginCommandShortcuts: shortcut,
    });
    const released = await screen.findByLabelText("Inbox, 2 unread");
    expect(released.querySelector("kbd")).toBeNull();
    expect(
      released.querySelector("[data-sidebar-inbox-count]")?.textContent,
    ).toBe("2");
  });

  it("reveals a rebound Open Inbox label while the modifier is held", async () => {
    renderList({
      isShortcutModifierHeld: true,
      unreadCount: () => ({ count: 1, summariesDegraded: false }),
      pluginCommandShortcuts: {
        "bb--inbox/open": { ariaKeyshortcuts: "Meta+Shift+I", label: "⇧⌘I" },
      },
    });
    const row = await screen.findByLabelText("Inbox, 1 unread");
    expect(row.querySelector("kbd")?.textContent).toBe("⇧⌘I");
  });

  it("reveals no label while the modifier is held and the shortcut is unbound", async () => {
    renderList({
      isShortcutModifierHeld: true,
      unreadCount: () => ({ count: 1, summariesDegraded: false }),
    });
    const row = await screen.findByLabelText("Inbox, 1 unread");
    expect(row.querySelector("kbd")).toBeNull();
    expect(row.hasAttribute("aria-keyshortcuts")).toBe(false);
    expect(row.querySelector("[data-sidebar-inbox-count]")?.textContent).toBe(
      "1",
    );
  });

  it("renders no tooltip or aria-keyshortcuts when the Inbox shortcut is unbound", async () => {
    renderList({
      unreadCount: () => ({ count: 1, summariesDegraded: false }),
    });
    const row = await screen.findByLabelText("Inbox, 1 unread");
    expect(row.hasAttribute("aria-keyshortcuts")).toBe(false);
    vi.useFakeTimers();
    try {
      fireEvent.pointerMove(row, { pointerType: "mouse" });
      act(() => {
        vi.advanceTimersByTime(1000);
      });
      expect(document.querySelector("[role=tooltip]")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
    expect(row.getAttribute("href")).toBe(INBOX_HREF);
  });

  it("is not a thread: no actions, drag, selection, or hide controls", async () => {
    renderList({
      unreadCount: () => ({ count: 1, summariesDegraded: false }),
    });
    const row = await screen.findByLabelText("Inbox, 1 unread");
    expect(row.hasAttribute("data-sidebar-thread-id")).toBe(false);
    expect(row.getAttribute("draggable")).toBe("false");
    expect(row.querySelector("button, [role=button]")).toBeNull();
    expect(row.closest("[data-sidebar-thread-id]")).toBeNull();
    expect(row.closest("[aria-roledescription=sortable]")).toBeNull();
    expect(screen.queryByLabelText(/Unpin|Archive|Delete|Rename/i)).toBeNull();
  });

  it("pins the Inbox row while reserving its leading slot for the tiers below", async () => {
    renderList({
      unreadCount: () => ({ count: 3, summariesDegraded: false }),
    });
    const row = await screen.findByLabelText("Inbox, 3 unread");
    const wrapper = stickyLeadingWrapper();
    expect(wrapper).not.toBeNull();
    expect(wrapper?.contains(row)).toBe(true);
    expect(stickyStackStyle()).toContain(
      `--bb-sidebar-sticky-leading-height: ${INBOX_STICKY_LEADING_HEIGHT}`,
    );
  });

  it("is absent when the inbox RPC fails, leaving the sidebar unchanged", async () => {
    const unreadCount = vi.fn((): unknown => {
      throw new Error("plugin bb--inbox is not enabled");
    });
    renderList({ unreadCount });
    await screen.findByText("Loose thread");
    await waitFor(() => expect(unreadCount).toHaveBeenCalled());
    await act(async () => {});
    await waitFor(() =>
      expect(orderedRows()).toEqual(["thr_a", "thr_b", "thr_loose"]),
    );
    expect(screen.queryByLabelText(/^Inbox/)).toBeNull();
    expectNoInboxLeadingOffset();
  });

  it.each([null, { count: "3" }, { count: 1 }])(
    "is absent without crashing when the inbox RPC returns invalid data (%j)",
    async (invalid) => {
      const unreadCount = vi.fn((): unknown => invalid);
      renderList({ unreadCount });
      await screen.findByText("Loose thread");
      await waitFor(() => expect(unreadCount).toHaveBeenCalled());
      await act(async () => {});
      await waitFor(() =>
        expect(orderedRows()).toEqual(["thr_a", "thr_b", "thr_loose"]),
      );
      expect(screen.queryByLabelText(/^Inbox/)).toBeNull();
      expectNoInboxLeadingOffset();
    },
  );

  it("is absent when the inbox plugin exposes no RPC", async () => {
    renderList({ threads: [LOOSE_THREAD] });
    await screen.findByText("Loose thread");
    expect(screen.queryByLabelText(/^Inbox/)).toBeNull();
    expect(
      document.querySelector(
        '[data-sidebar-sticky-tier="label"] [title="Pinned"]',
      ),
    ).toBeNull();
    expectNoInboxLeadingOffset();
  });
});
