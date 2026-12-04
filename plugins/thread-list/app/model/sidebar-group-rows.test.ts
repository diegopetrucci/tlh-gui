import { describe, expect, it } from "vitest";
import {
  limitSidebarGroupItems,
  SIDEBAR_GROUP_ROW_LIMIT,
} from "./sidebar-group-rows.js";
import {
  buildProjectThreadGroups,
  projectThreadItemContainsThread,
  type ProjectThreadItem,
  type ThreadComparator,
} from "./project-thread-groups.js";
import {
  makeSidebarEnvironment,
  makeSidebarThread,
  type SidebarThreadOverrides,
} from "./fixtures.js";
import type { SidebarThread } from "./sidebar-thread.js";

const compareByTitle = ((left, right) =>
  (left.title ?? "").localeCompare(right.title ?? "")) as ThreadComparator;

const TITLES = [
  "Alpha",
  "Bravo",
  "Charlie",
  "Delta",
  "Echo",
  "Foxtrot",
  "Golf",
  "Hotel",
];

function createThread(overrides: SidebarThreadOverrides = {}): SidebarThread {
  return makeSidebarThread({
    projectId: "proj_1",
    title: "Thread",
    titleFallback: "Thread",
    ...overrides,
  });
}

function buildItems(threads: readonly SidebarThread[]): ProjectThreadItem[] {
  return buildProjectThreadGroups(threads, compareByTitle, true);
}

function buildLooseThreads(count: number): SidebarThread[] {
  return TITLES.slice(0, count).map((title, index) =>
    createThread({ id: `thr_${index + 1}`, title, titleFallback: title }),
  );
}

function keepThread(threadId: string) {
  return (item: ProjectThreadItem) =>
    projectThreadItemContainsThread(item, threadId);
}

function keepThreads(
  ...threadIds: string[]
): (item: ProjectThreadItem) => boolean {
  return (item) =>
    threadIds.some((threadId) =>
      projectThreadItemContainsThread(item, threadId),
    );
}

function itemThreadIds(items: readonly ProjectThreadItem[]): string[] {
  return items.map((item) =>
    item.kind === "thread"
      ? item.node.thread.id
      : item.kind === "environment"
        ? (item.group.nodes[0]?.thread.id ?? "")
        : item.group.id,
  );
}

describe("limitSidebarGroupItems", () => {
  it("keeps every item visible while at the limit", () => {
    const items = buildItems(buildLooseThreads(SIDEBAR_GROUP_ROW_LIMIT));

    const limited = limitSidebarGroupItems(items, { isExpanded: false });

    expect(SIDEBAR_GROUP_ROW_LIMIT).toBe(5);
    expect(limited.items).toEqual(items);
    expect(limited.hiddenItems).toEqual([]);
    expect(limited.hiddenCount).toBe(0);
    expect(limited.hasOverflow).toBe(false);
  });

  it("hides root items past the limit in sorted order", () => {
    const items = buildItems(buildLooseThreads(6));

    const limited = limitSidebarGroupItems(items, { isExpanded: false });

    expect(itemThreadIds(limited.items)).toEqual([
      "thr_1",
      "thr_2",
      "thr_3",
      "thr_4",
      "thr_5",
    ]);
    expect(itemThreadIds(limited.hiddenItems)).toEqual(["thr_6"]);
    expect(limited.hiddenCount).toBe(1);
    expect(limited.hasOverflow).toBe(true);
  });

  it("shows no toggle when the selected row is the only one past the limit", () => {
    const items = buildItems(buildLooseThreads(6));

    for (const isExpanded of [false, true]) {
      const limited = limitSidebarGroupItems(items, {
        isExpanded,
        shouldKeepVisible: keepThread("thr_6"),
      });

      expect(limited.items).toEqual(items);
      expect(limited.hiddenCount).toBe(0);
      expect(limited.hasOverflow).toBe(false);
    }
  });

  it("renders every item and keeps the overflow flag when expanded", () => {
    const items = buildItems(buildLooseThreads(8));

    const limited = limitSidebarGroupItems(items, { isExpanded: true });

    expect(limited.items).toEqual(items);
    expect(limited.hiddenItems).toEqual([]);
    expect(limited.hiddenCount).toBe(0);
    expect(limited.hasOverflow).toBe(true);
  });

  it("keeps a selected nested child visible in sorted position", () => {
    const threads = [
      ...buildLooseThreads(6),
      createThread({
        id: "thr_7",
        title: "Golf",
        titleFallback: "Golf",
      }),
      createThread({
        id: "thr_7_child",
        title: "Golf child",
        titleFallback: "Golf child",
        parentThreadId: "thr_7",
      }),
      createThread({
        id: "thr_8",
        title: "Hotel",
        titleFallback: "Hotel",
      }),
    ];
    const items = buildItems(threads);

    const limited = limitSidebarGroupItems(items, {
      isExpanded: false,
      shouldKeepVisible: keepThread("thr_7_child"),
    });

    expect(itemThreadIds(limited.items)).toEqual([
      "thr_1",
      "thr_2",
      "thr_3",
      "thr_4",
      "thr_5",
      "thr_7",
    ]);
    expect(itemThreadIds(limited.hiddenItems)).toEqual(["thr_6", "thr_8"]);
    expect(limited.hiddenCount).toBe(2);
  });

  it("keeps a selected environment group visible in sorted position", () => {
    const environment = makeSidebarEnvironment({
      id: "env_1",
      name: "Feature workspace",
      providerId: "git-worktree",
      isWorktree: true,
    });
    const threads = [
      ...buildLooseThreads(6),
      createThread({
        id: "thr_7_a",
        title: "Golf",
        titleFallback: "Golf",
        environment,
      }),
      createThread({
        id: "thr_7_b",
        title: "Golf sibling",
        titleFallback: "Golf sibling",
        environment,
      }),
      createThread({
        id: "thr_8",
        title: "Hotel",
        titleFallback: "Hotel",
      }),
    ];
    const items = buildItems(threads);

    const limited = limitSidebarGroupItems(items, {
      isExpanded: false,
      shouldKeepVisible: keepThread("thr_7_b"),
    });

    expect(items[6]?.kind).toBe("environment");
    expect(itemThreadIds(limited.items)).toEqual([
      "thr_1",
      "thr_2",
      "thr_3",
      "thr_4",
      "thr_5",
      "thr_7_a",
    ]);
    expect(itemThreadIds(limited.hiddenItems)).toEqual(["thr_6", "thr_8"]);
    expect(limited.hiddenCount).toBe(2);
  });

  it("does not move a selected item already inside the limit", () => {
    const items = buildItems(buildLooseThreads(8));

    const limited = limitSidebarGroupItems(items, {
      isExpanded: false,
      shouldKeepVisible: keepThread("thr_2"),
    });

    expect(itemThreadIds(limited.items)).toEqual([
      "thr_1",
      "thr_2",
      "thr_3",
      "thr_4",
      "thr_5",
    ]);
    expect(limited.hiddenCount).toBe(3);
  });

  it("keeps both a selected row and a renaming row visible past the limit", () => {
    const items = buildItems(buildLooseThreads(8));

    const limited = limitSidebarGroupItems(items, {
      isExpanded: false,
      shouldKeepVisible: keepThreads("thr_7", "thr_6"),
    });

    expect(itemThreadIds(limited.items)).toEqual([
      "thr_1",
      "thr_2",
      "thr_3",
      "thr_4",
      "thr_5",
      "thr_6",
      "thr_7",
    ]);
    expect(itemThreadIds(limited.hiddenItems)).toEqual(["thr_8"]);
    expect(limited.hiddenCount).toBe(1);
    expect(limited.hasOverflow).toBe(true);
  });

  it("keeps a flagged item beyond the limit in sorted position", () => {
    const items = buildItems(buildLooseThreads(8));

    const limited = limitSidebarGroupItems(items, {
      isExpanded: false,
      shouldKeepVisible: keepThread("thr_6"),
    });

    expect(itemThreadIds(limited.items)).toEqual([
      "thr_1",
      "thr_2",
      "thr_3",
      "thr_4",
      "thr_5",
      "thr_6",
    ]);
    expect(itemThreadIds(limited.hiddenItems)).toEqual(["thr_7", "thr_8"]);
    expect(limited.hiddenCount).toBe(2);
  });
});
