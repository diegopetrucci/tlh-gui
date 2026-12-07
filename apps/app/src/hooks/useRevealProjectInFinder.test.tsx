// @vitest-environment jsdom

import { act, cleanup, renderHook } from "@testing-library/react";
import type { WorkspaceOpenTarget } from "@bb/host-daemon-contract";
import type { SidebarBootstrapResponse } from "@bb/server-contract";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  makeProjectWithThreadsResponse,
  makeSidebarBootstrapResponse,
} from "@/test/fixtures/projects";
import { useRevealProjectInFinder } from "./useRevealProjectInFinder";

const pathPickerHost = vi.hoisted(() => ({
  value: {
    clientHostId: "host_local" as string | null,
    hostId: "host_local" as string | null,
  },
}));

const sidebarNavigation = vi.hoisted(() => ({
  value: undefined as SidebarBootstrapResponse | undefined,
  isPlaceholderData: false,
}));

const openTargets = vi.hoisted(() => ({
  directoryTargets: [{ id: "finder" }] as Pick<WorkspaceOpenTarget, "id">[],
  openPathInDirectoryTarget: vi.fn(async () => true),
}));

vi.mock("@/hooks/useLocalPathPicker", () => ({
  usePathPickerHost: () => pathPickerHost.value,
}));

vi.mock("@/hooks/queries/sidebar-navigation-query", () => ({
  useSidebarNavigation: () => ({
    data: sidebarNavigation.value,
    isPlaceholderData: sidebarNavigation.isPlaceholderData,
  }),
}));

vi.mock("./useLocalOpenTargets", () => ({
  useLocalOpenTargets: () => ({
    directoryOpenTargets: openTargets.directoryTargets,
    openPathInDirectoryTarget: openTargets.openPathInDirectoryTarget,
  }),
}));

function localSource(hostId: string, path: string) {
  return {
    id: `src_${hostId}`,
    projectId: "proj_test",
    type: "local_path" as const,
    hostId,
    path,
    isDefault: true,
    createdAt: 0,
    updatedAt: 0,
  };
}

function navigationWithProjectSources(
  overrides: Partial<SidebarBootstrapResponse> = {},
): SidebarBootstrapResponse {
  return makeSidebarBootstrapResponse({
    projects: [
      makeProjectWithThreadsResponse({
        sources: [localSource("host_local", "/repos/test")],
      }),
    ],
    ...overrides,
  });
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  pathPickerHost.value = { clientHostId: "host_local", hostId: "host_local" };
  sidebarNavigation.value = undefined;
  sidebarNavigation.isPlaceholderData = false;
  openTargets.directoryTargets = [{ id: "finder" }];
});

describe("useRevealProjectInFinder", () => {
  it("reveals the project's local path with the Finder target", async () => {
    sidebarNavigation.value = navigationWithProjectSources();
    const { result } = renderHook(() => useRevealProjectInFinder("proj_test"));
    const reveal = result.current;
    expect(reveal).not.toBeNull();

    await act(async () => {
      await reveal?.();
    });

    expect(openTargets.openPathInDirectoryTarget).toHaveBeenCalledWith({
      lineNumber: null,
      path: "/repos/test",
      rememberTarget: false,
      targetId: "finder",
    });
  });

  it("reveals the personal project's local path", async () => {
    const personalSource = localSource("host_local", "/repos/personal");
    sidebarNavigation.value = makeSidebarBootstrapResponse({
      personalProject: makeProjectWithThreadsResponse({
        id: "proj_personal",
        kind: "personal",
        sources: [personalSource],
      }),
    });
    const { result } = renderHook(() =>
      useRevealProjectInFinder("proj_personal"),
    );

    expect(result.current).not.toBeNull();
  });

  it("is unavailable without a local daemon host", () => {
    pathPickerHost.value = { clientHostId: null, hostId: null };
    sidebarNavigation.value = navigationWithProjectSources();
    const { result } = renderHook(() => useRevealProjectInFinder("proj_test"));

    expect(result.current).toBeNull();
  });

  it("is unavailable without a local path source on the local daemon host", () => {
    pathPickerHost.value = { clientHostId: "host_other", hostId: "host_other" };
    sidebarNavigation.value = navigationWithProjectSources();
    const { result } = renderHook(() => useRevealProjectInFinder("proj_test"));

    expect(result.current).toBeNull();
  });

  it("is unavailable when only a remote host has the project source", () => {
    pathPickerHost.value = {
      clientHostId: "host_local",
      hostId: "host_remote",
    };
    sidebarNavigation.value = makeSidebarBootstrapResponse({
      projects: [
        makeProjectWithThreadsResponse({
          sources: [localSource("host_remote", "/repos/remote")],
        }),
      ],
    });
    const { result } = renderHook(() => useRevealProjectInFinder("proj_test"));

    expect(openTargets.directoryTargets).toContainEqual({ id: "finder" });
    expect(result.current).toBeNull();
  });

  it("is unavailable before the project is loaded", () => {
    sidebarNavigation.value = undefined;
    const { result } = renderHook(() => useRevealProjectInFinder("proj_test"));

    expect(result.current).toBeNull();
  });

  it("is unavailable for a placeholder sidebar snapshot", () => {
    sidebarNavigation.value = navigationWithProjectSources();
    sidebarNavigation.isPlaceholderData = true;
    const { result } = renderHook(() => useRevealProjectInFinder("proj_test"));

    expect(result.current).toBeNull();
  });

  it("is unavailable without a Finder directory target", () => {
    openTargets.directoryTargets = [{ id: "terminal" }];
    sidebarNavigation.value = navigationWithProjectSources();
    const { result } = renderHook(() => useRevealProjectInFinder("proj_test"));

    expect(result.current).toBeNull();
  });
});
