// @vitest-environment jsdom

import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  installTestPluginRuntime,
  renderSlot,
} from "@get-bb/plugin-sdk/testing/app";
import { makeSidebarProject } from "../model/fixtures.js";

installTestPluginRuntime();
const { ProjectActionsContextMenu, ProjectActionsMenuItems } =
  await import("./ProjectActionsMenu.js");
const { SidebarHeaderControls } = await import("./SidebarHeaderControls.js");

type MenuSurface = "context" | "dropdown";

function renderMenu(
  surface: MenuSurface,
  { revealable = false }: { revealable?: boolean } = {},
) {
  const project = makeSidebarProject();
  const Harness = () => (
    <TooltipProvider>
      {surface === "context" ? (
        <ProjectActionsContextMenu
          project={project}
          onRename={vi.fn()}
          onRemove={vi.fn()}
        >
          <span>Project row</span>
        </ProjectActionsContextMenu>
      ) : (
        <SidebarHeaderControls label={project.name} showNewThread={false}>
          <ProjectActionsMenuItems
            project={project}
            surface="dropdown"
            onRename={vi.fn()}
            onRemove={vi.fn()}
          />
        </SidebarHeaderControls>
      )}
    </TooltipProvider>
  );
  const revealableProjectIds = revealable ? [project.id] : [];
  const slot = renderSlot({ component: Harness }, {}, { revealableProjectIds });
  return { ...slot, project };
}

async function openMenu(surface: MenuSurface) {
  if (surface === "context") {
    fireEvent.contextMenu(screen.getByText("Project row"));
  } else {
    fireEvent.keyDown(
      screen.getByRole("button", { name: "Test project actions" }),
      { key: "Enter" },
    );
  }
  await screen.findByRole("menuitem", { name: "Rename" });
}

function menuItemNames(): Array<string | null> {
  return screen.getAllByRole("menuitem").map((item) => item.textContent);
}

describe.each(["context", "dropdown"] as const)(
  "project actions menu on the %s surface",
  (surface) => {
    afterEach(() => {
      cleanup();
    });

    it("hides Show in Finder without a local source", async () => {
      renderMenu(surface);
      await openMenu(surface);
      expect(menuItemNames()).toContain("Rename");
      expect(
        screen.queryByRole("menuitem", { name: "Show in Finder" }),
      ).toBeNull();
    });

    it("shows Show in Finder after Rename and reveals on select", async () => {
      const { inspection, project } = renderMenu(surface, { revealable: true });
      await openMenu(surface);
      const names = menuItemNames();
      expect(names.indexOf("Show in Finder")).toBeGreaterThan(
        names.indexOf("Rename"),
      );
      fireEvent.click(screen.getByRole("menuitem", { name: "Show in Finder" }));
      await waitFor(() =>
        expect(inspection.experimental_projectFinderReveals).toEqual([
          project.id,
        ]),
      );
    });
  },
);
