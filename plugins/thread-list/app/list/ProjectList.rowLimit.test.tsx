// @vitest-environment jsdom

import type { ReactNode } from "react";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { createStore, Provider } from "jotai";
import { afterEach, describe, expect, it } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  installTestPluginRuntime,
  renderSlot,
} from "@get-bb/plugin-sdk/testing/app";
import {
  makePluginProject,
  makeSidebarThread,
  type SidebarThreadOverrides,
} from "../model/fixtures.js";
import { preferencesReadyAtom } from "../preferences/preferences-sync.js";
import {
  sidebarHiddenGroupsAtom,
  sidebarMachineSectionOrderAtom,
  sidebarOrganizationModeAtom,
} from "../preferences/atoms.js";
import type { OrganizationMode as SidebarOrganizationMode } from "../../shared/preferences.js";

installTestPluginRuntime();
const { ProjectList } = await import("./ProjectList.js");
const { resetSidebarDataCacheForTest } =
  await import("../model/use-sidebar-data.js");

afterEach(() => {
  cleanup();
  resetSidebarDataCacheForTest();
});

function Harness({
  children,
  store,
}: {
  children: ReactNode;
  store: ReturnType<typeof createStore>;
}) {
  return (
    <TooltipProvider>
      <Provider store={store}>{children}</Provider>
    </TooltipProvider>
  );
}

function makeThreads(
  count: number,
  overrides: SidebarThreadOverrides = {},
): ReturnType<typeof makeSidebarThread>[] {
  return Array.from({ length: count }, (_unused, index) =>
    makeSidebarThread({
      id: `thr_${index + 1}`,
      title: `Thread ${index + 1}`,
      titleFallback: `Thread ${index + 1}`,
      ...overrides,
    }),
  );
}

interface RenderListOptions {
  mode: SidebarOrganizationMode;
  threads: ReturnType<typeof makeSidebarThread>[];
  projects?: ReturnType<typeof makePluginProject>[];
  hosts?: Array<{ id: string; name: string }>;
  hiddenGroups?: string[];
  machineSectionOrder?: string[];
  store?: ReturnType<typeof createStore>;
}

function renderList({
  mode,
  threads,
  projects = [makePluginProject()],
  hosts = [],
  hiddenGroups,
  machineSectionOrder,
  store = createStore(),
}: RenderListOptions) {
  store.set(preferencesReadyAtom(), true);
  store.set(sidebarOrganizationModeAtom, mode);
  if (hiddenGroups !== undefined) {
    store.set(sidebarHiddenGroupsAtom, hiddenGroups);
  }
  if (machineSectionOrder !== undefined) {
    store.set(sidebarMachineSectionOrderAtom, machineSectionOrder);
  }
  const rendered = renderSlot(
    { component: Harness },
    {
      children: <ProjectList activeThreadId={null} inboxActive={false} />,
      store,
    },
    {
      sidebarThreads: {
        threads,
        projects,
        experimental_hosts: hosts,
      },
    },
  );
  return { ...rendered, store };
}

function renderedThreadIds(scope: ParentNode = document): string[] {
  return Array.from(
    scope.querySelectorAll("[data-sidebar-thread-id]"),
    (element) => element.getAttribute("data-sidebar-thread-id") ?? "",
  );
}

function withinGroup(groupId: string): HTMLElement {
  const element = document.querySelector<HTMLElement>(
    `[data-sidebar-visibility-group="${groupId}"]`,
  );
  if (element === null) throw new Error(`Missing group ${groupId}`);
  return element;
}

function withinGroupToggle(groupId: string): HTMLElement | null {
  return withinGroup(groupId).querySelector<HTMLElement>(
    "[data-sidebar-group-row-limit-toggle]",
  );
}

function requireGroupToggle(groupId: string): HTMLElement {
  const toggle = withinGroupToggle(groupId);
  if (toggle === null) {
    throw new Error(`Missing row limit toggle in ${groupId}`);
  }
  return toggle;
}

const FIRST_FIVE_IDS = ["thr_1", "thr_2", "thr_3", "thr_4", "thr_5"];

describe("sidebar group row limit wiring", () => {
  it("limits the Threads section when grouped by project", async () => {
    renderList({
      mode: "project",
      threads: makeThreads(8, { projectId: "proj_personal" }),
      projects: [
        makePluginProject({
          id: "proj_personal",
          name: "Personal",
          isPersonal: true,
        }),
      ],
    });

    await screen.findByRole("button", { name: "Show 3 more" });
    const threadsGroup = withinGroup("threads");
    expect(renderedThreadIds(threadsGroup)).toEqual(FIRST_FIVE_IDS);

    fireEvent.click(screen.getByRole("button", { name: "Show 3 more" }));

    expect(renderedThreadIds(threadsGroup)).toEqual([
      ...FIRST_FIVE_IDS,
      "thr_6",
      "thr_7",
      "thr_8",
    ]);
    expect(requireGroupToggle("threads").getAttribute("aria-expanded")).toBe(
      "true",
    );
  });

  it("limits each machine group independently", async () => {
    const hosts = [
      { id: "host_laptop", name: "Laptop" },
      { id: "host_studio", name: "Studio" },
    ];
    renderList({
      mode: "machine",
      threads: [
        ...makeThreads(8, { host: { id: "host_laptop", name: "Laptop" } }),
        ...Array.from({ length: 8 }, (_unused, index) =>
          makeSidebarThread({
            id: `thr_studio_${index + 1}`,
            title: `Studio thread ${index + 1}`,
            titleFallback: `Studio thread ${index + 1}`,
            host: { id: "host_studio", name: "Studio" },
          }),
        ),
      ],
      hosts,
      machineSectionOrder: ["machine:host_laptop", "machine:host_studio"],
    });

    await waitFor(() =>
      expect(withinGroupToggle("machine:host_laptop")).not.toBeNull(),
    );
    const laptopGroup = withinGroup("machine:host_laptop");
    const studioGroup = withinGroup("machine:host_studio");
    expect(renderedThreadIds(laptopGroup)).toEqual(FIRST_FIVE_IDS);
    expect(renderedThreadIds(studioGroup)).toEqual([
      "thr_studio_1",
      "thr_studio_2",
      "thr_studio_3",
      "thr_studio_4",
      "thr_studio_5",
    ]);

    fireEvent.click(requireGroupToggle("machine:host_laptop"));

    expect(renderedThreadIds(laptopGroup)).toHaveLength(8);
    expect(renderedThreadIds(studioGroup)).toHaveLength(5);
    expect(requireGroupToggle("machine:host_laptop").textContent).toBe(
      "Show less",
    );
    expect(requireGroupToggle("machine:host_studio").textContent).toBe(
      "Show 3 more",
    );
  });

  it("shows every thread without a toggle in custom section mode", async () => {
    renderList({ mode: "chronological", threads: makeThreads(8) });

    await screen.findByText("Thread 8");

    expect(renderedThreadIds()).toEqual([
      ...FIRST_FIVE_IDS,
      "thr_6",
      "thr_7",
      "thr_8",
    ]);
    expect(
      document.querySelector("[data-sidebar-group-row-limit-toggle]"),
    ).toBeNull();
  });

  it("keeps a project group's More popover unlimited", async () => {
    renderList({
      mode: "project",
      threads: makeThreads(8, { projectId: "proj_alpha" }),
      projects: [
        makePluginProject({ id: "proj_alpha", name: "Alpha" }),
        makePluginProject({
          id: "proj_personal",
          name: "Personal",
          isPersonal: true,
        }),
      ],
      hiddenGroups: ["project:proj_alpha"],
    });

    const more = await screen.findByRole("button", { name: "More projects" });
    fireEvent.keyDown(more, { key: "Enter" });
    const group = await screen.findByRole("menuitem", { name: /Alpha/ });
    fireEvent.keyDown(group, { key: "ArrowRight" });
    await screen.findByText("Thread 8");

    await waitFor(() =>
      expect(
        document.querySelectorAll(
          '[data-sidebar-overflow="true"] [data-sidebar-thread-id]',
        ),
      ).toHaveLength(8),
    );
    expect(
      document.querySelector(
        '[data-sidebar-overflow="true"] [data-sidebar-group-row-limit-toggle]',
      ),
    ).toBeNull();
  });

  it("keeps the Threads section expansion out of project rows", async () => {
    renderList({
      mode: "project",
      threads: [
        ...makeThreads(8, { projectId: "proj_personal" }),
        ...Array.from({ length: 8 }, (_unused, index) =>
          makeSidebarThread({
            id: `thr_alpha_${index + 1}`,
            title: `Alpha thread ${index + 1}`,
            titleFallback: `Alpha thread ${index + 1}`,
            projectId: "proj_alpha",
          }),
        ),
      ],
      projects: [
        makePluginProject({ id: "proj_alpha", name: "Alpha" }),
        makePluginProject({
          id: "proj_personal",
          name: "Personal",
          isPersonal: true,
        }),
      ],
    });

    await waitFor(() =>
      expect(withinGroupToggle("project:proj_alpha")).not.toBeNull(),
    );
    expect(requireGroupToggle("project:proj_alpha").textContent).toBe(
      "Show 3 more",
    );

    fireEvent.click(requireGroupToggle("threads"));

    expect(renderedThreadIds(withinGroup("threads"))).toHaveLength(8);
    expect(requireGroupToggle("project:proj_alpha").textContent).toBe(
      "Show 3 more",
    );
    expect(renderedThreadIds(withinGroup("project:proj_alpha"))).toHaveLength(
      5,
    );
  });
});
