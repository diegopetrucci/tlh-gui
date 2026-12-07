// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { ProjectActionsMenu } from "./ProjectActionsMenu";
import { makeProjectResponse } from "@/test/fixtures/projects";

const mockPathPickerHost = vi.hoisted(() => ({
  value: { hostId: null as string | null, hostName: null as string | null },
}));

const mockProjectActions = vi.hoisted(() => ({
  requestRename: vi.fn(),
  requestDelete: vi.fn(),
  requestAddLocalPath: vi.fn(),
}));

const mockUseRevealProjectInFinder = vi.hoisted(() =>
  vi.fn<() => (() => Promise<void>) | null>(),
);

vi.mock("@/hooks/useLocalPathPicker", () => ({
  usePathPickerHost: () => mockPathPickerHost.value,
}));

vi.mock("@/hooks/useRevealProjectInFinder", () => ({
  useRevealProjectInFinder: () => mockUseRevealProjectInFinder(),
}));

vi.mock("./ProjectActionsProvider", () => ({
  useProjectActions: () => mockProjectActions,
}));

async function openProjectActionsMenu(): Promise<void> {
  fireEvent.pointerDown(
    screen.getByRole("button", { name: "Test project actions" }),
    { button: 0 },
  );
  await screen.findByRole("menuitem", { name: "Rename" });
}

describe("ProjectActionsMenu", () => {
  beforeEach(() => {
    mockUseRevealProjectInFinder.mockReturnValue(null);
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    mockPathPickerHost.value = { hostId: null, hostName: null };
  });

  it("closes after selecting an action", async () => {
    const project = makeProjectResponse();

    render(
      <MemoryRouter>
        <ProjectActionsMenu project={project} />
      </MemoryRouter>,
    );

    await openProjectActionsMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Rename" }));

    await waitFor(() => {
      expect(screen.queryByRole("menuitem", { name: "Rename" })).toBeNull();
    });
  });

  it("shows Show in Finder after Rename and reveals the project", async () => {
    const reveal = vi.fn(async () => {});
    mockUseRevealProjectInFinder.mockReturnValue(reveal);
    const project = makeProjectResponse();

    render(
      <MemoryRouter>
        <ProjectActionsMenu project={project} />
      </MemoryRouter>,
    );

    await openProjectActionsMenu();
    const finderItem = await screen.findByRole("menuitem", {
      name: "Show in Finder",
    });
    expect(
      screen
        .getAllByRole("menuitem")
        .map((item) => item.textContent?.trim() ?? ""),
    ).toEqual(["Project settings", "Rename", "Show in Finder", "Remove"]);

    fireEvent.click(finderItem);

    expect(reveal).toHaveBeenCalledTimes(1);
  });

  it("hides Show in Finder when the project cannot be revealed", async () => {
    const project = makeProjectResponse();

    render(
      <MemoryRouter>
        <ProjectActionsMenu project={project} />
      </MemoryRouter>,
    );

    await openProjectActionsMenu();
    await waitFor(() => {
      expect(mockUseRevealProjectInFinder).toHaveBeenCalled();
    });

    expect(
      screen.queryByRole("menuitem", { name: "Show in Finder" }),
    ).toBeNull();
  });
});
