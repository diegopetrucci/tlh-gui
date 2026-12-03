// @vitest-environment jsdom

import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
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
}: {
  preferences?: Partial<PreferenceValues>;
  threads?: ReturnType<typeof makeSidebarThread>[];
  unreadCount?: () => unknown;
  onNavigate?: () => void;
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

afterEach(() => {
  cleanup();
  resetPreferencesSyncForTest();
  setPreferencesMirrorStorageForTest(undefined);
  window.history.replaceState(null, "", "/");
});

describe("thread-list Inbox row", () => {
  it.each(["chronological", "project", "machine"] as const)(
    "is first in Pinned in %s mode, above unchanged pinned order",
    async (organizationMode) => {
      renderList({
        preferences: { organizationMode },
        unreadCount: () => ({ count: 3, summariesDegraded: false }),
      });
      await screen.findByLabelText("Inbox, 3 unread");
      expect(orderedRows().slice(0, 3)).toEqual(["inbox", "thr_a", "thr_b"]);
    },
  );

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

  it("shows Pinned with the row even when no thread is pinned", async () => {
    renderList({
      threads: [LOOSE_THREAD],
      unreadCount: () => ({ count: 1, summariesDegraded: false }),
    });
    await screen.findByLabelText("Inbox, 1 unread");
    expect(
      document.querySelector(
        '[data-sidebar-sticky-tier="label"] [title="Pinned"]',
      ),
    ).not.toBeNull();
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

  it("is absent when the inbox RPC fails, leaving the sidebar unchanged", async () => {
    renderList({
      unreadCount: () => {
        throw new Error("plugin bb--inbox is not enabled");
      },
    });
    await screen.findByText("Loose thread");
    await waitFor(() =>
      expect(orderedRows()).toEqual(["thr_a", "thr_b", "thr_loose"]),
    );
    expect(screen.queryByLabelText(/^Inbox/)).toBeNull();
  });

  it.each([null, { count: "3" }, { count: 1 }])(
    "is absent without crashing when the inbox RPC returns invalid data (%j)",
    async (invalid) => {
      renderList({ unreadCount: () => invalid });
      await screen.findByText("Loose thread");
      await waitFor(() =>
        expect(orderedRows()).toEqual(["thr_a", "thr_b", "thr_loose"]),
      );
      expect(screen.queryByLabelText(/^Inbox/)).toBeNull();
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
  });
});
