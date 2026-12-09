// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  backgroundCommandRow,
  workflowRow,
} from "@/test/fixtures/thread-timeline-rows";
import { CompactViewportOverrideProvider } from "@bb/shared-ui/hooks/use-compact-viewport";
import { ThreadBackgroundCommandsCard } from "./ThreadBackgroundCommandsCard";

let resizeObserverCallback: ResizeObserverCallback | null = null;
let resizeObserver: TestResizeObserver | null = null;

class TestResizeObserver implements ResizeObserver {
  constructor(callback: ResizeObserverCallback) {
    resizeObserverCallback = callback;
    resizeObserver = this;
  }

  observe() {}
  unobserve() {}
  disconnect() {}
}

function reportCardWidth(target: Element, width: number): void {
  if (!resizeObserverCallback || !resizeObserver) {
    throw new Error("Expected the background card to observe its width.");
  }
  const callback = resizeObserverCallback;
  const observer = resizeObserver;
  const size: ResizeObserverSize = { inlineSize: width, blockSize: 32 };
  const entry: ResizeObserverEntry = {
    target,
    contentRect: new DOMRect(0, 0, width, 32),
    borderBoxSize: [size],
    contentBoxSize: [size],
    devicePixelContentBoxSize: [size],
  };
  act(() => callback([entry], observer));
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  resizeObserverCallback = null;
  resizeObserver = null;
});

describe("ThreadBackgroundCommandsCard", () => {
  it("summarizes and expands a single background command in compact mode", () => {
    const description = "Poll all CI runs for batching head until completion";
    const setIntervalSpy = vi.spyOn(window, "setInterval");

    function CompactCard() {
      const [isExpanded, setIsExpanded] = useState(false);
      return (
        <CompactViewportOverrideProvider isCompactViewport>
          <ThreadBackgroundCommandsCard
            commands={[
              backgroundCommandRow({
                description,
                startedAt: 1,
                status: "pending",
                taskStatus: "running",
              }),
            ]}
            isExpanded={isExpanded}
            onToggle={() => setIsExpanded((value) => !value)}
          />
        </CompactViewportOverrideProvider>
      );
    }

    render(<CompactCard />);

    const toggle = screen.getByRole("button", {
      name: "Running 1 background command",
    });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(setIntervalSpy).not.toHaveBeenCalled();

    fireEvent.click(toggle);

    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText(description).textContent).toBe(description);
    expect(setIntervalSpy).toHaveBeenCalledTimes(1);
  });

  it("uses the card width when a narrow composer sits in a wide viewport", () => {
    const description = "Poll all CI runs for batching head until completion";
    vi.stubGlobal("ResizeObserver", TestResizeObserver);
    render(
      <CompactViewportOverrideProvider isCompactViewport={false}>
        <ThreadBackgroundCommandsCard
          commands={[
            backgroundCommandRow({
              description,
              startedAt: 1,
              status: "pending",
              taskStatus: "running",
            }),
          ]}
          isExpanded={false}
          onToggle={() => {}}
        />
      </CompactViewportOverrideProvider>,
    );

    const card = screen.getByRole("region", { name: "Background commands" });
    expect(screen.queryByRole("button")).toBeNull();

    reportCardWidth(card, 320);

    expect(
      screen.getByRole("button", { name: "Running 1 background command" }),
    ).not.toBeNull();
  });

  it("summarizes and expands a single local subagent in compact mode", () => {
    const description = "Inspect mobile background banner";

    function CompactCard() {
      const [isExpanded, setIsExpanded] = useState(false);
      return (
        <CompactViewportOverrideProvider isCompactViewport>
          <ThreadBackgroundCommandsCard
            commands={[
              workflowRow({
                description,
                model: "haiku",
                startedAt: 1,
                status: "pending",
                taskStatus: "running",
                taskType: "local_subagent",
                workflowName: null,
              }),
            ]}
            isExpanded={isExpanded}
            onToggle={() => setIsExpanded((value) => !value)}
          />
        </CompactViewportOverrideProvider>
      );
    }

    render(<CompactCard />);

    const toggle = screen.getByRole("button", {
      name: "Running: Inspect mobile background banner",
    });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");

    fireEvent.click(toggle);

    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText(description).textContent).toBe(description);
    expect(screen.getByTitle("Model: haiku").textContent).toBe("haiku");
  });

  it("keeps the detailed single-agent summary on wider screens", () => {
    const description = "Inspect mobile background banner";
    render(
      <CompactViewportOverrideProvider isCompactViewport={false}>
        <ThreadBackgroundCommandsCard
          commands={[
            workflowRow({
              description,
              model: "haiku",
              startedAt: Date.now() - 2_000,
              status: "pending",
              taskStatus: "running",
              taskType: "local_agent",
              workflowName: null,
            }),
          ]}
          isExpanded={false}
          onToggle={() => {}}
        />
      </CompactViewportOverrideProvider>,
    );

    const item = screen.getByRole("group", {
      name: `Running: ${description} · Model haiku`,
    });
    expect(item.textContent).toContain("Running:");
    expect(item.textContent).not.toContain("Running background agent:");
    expect(item.textContent).toContain(description);
    expect(item.textContent).toMatch(/\d+s/);
    expect(screen.getByTitle("Model: haiku").textContent).toBe("haiku");
    expect(screen.queryByRole("button")).toBeNull();
  });

  const agent = (id: string, description: string) =>
    workflowRow({
      id,
      description,
      model: "haiku",
      startedAt: Date.now() - 2_000,
      status: "pending",
      taskStatus: "running",
      taskType: "local_agent",
      workflowName: null,
    });
  const command = (id: string) =>
    backgroundCommandRow({
      id,
      description: `cmd ${id}`,
      startedAt: 1,
      status: "pending",
      taskStatus: "running",
    });

  it.each([
    ["one agent", () => [agent("a", "web-scout")], "Running: web-scout"],
    [
      "two agents in row order",
      () => [agent("a", "web-scout"), agent("b", "librarian")],
      "Running: web-scout, librarian",
    ],
    [
      "agent plus two commands",
      () => [agent("a", "web-scout"), command("c1"), command("c2")],
      "Running: web-scout + 2 commands",
    ],
    [
      "agent plus one command",
      () => [agent("a", "web-scout"), command("c1")],
      "Running: web-scout + 1 command",
    ],
  ])("renders the compact label for %s", (_name, rows, label) => {
    render(
      <CompactViewportOverrideProvider isCompactViewport>
        <ThreadBackgroundCommandsCard
          commands={rows()}
          isExpanded={false}
          onToggle={() => {}}
        />
      </CompactViewportOverrideProvider>,
    );
    expect(screen.getByRole("button", { name: label }).textContent).toBe(label);
  });

  it("shows the agents label with the count badge on a wide multi-row header", () => {
    render(
      <CompactViewportOverrideProvider isCompactViewport={false}>
        <ThreadBackgroundCommandsCard
          commands={[agent("a", "web-scout"), command("c1")]}
          isExpanded={false}
          onToggle={() => {}}
        />
      </CompactViewportOverrideProvider>,
    );
    const toggle = screen.getByRole("button", {
      name: "Running: web-scout + 1 command",
    });
    expect(toggle.textContent).toContain("Running:");
    expect(toggle.textContent).toContain("web-scout + 1 command");
    expect(toggle.textContent).toContain("2");
    expect(screen.queryByTitle("Model: haiku")).toBeNull();
  });

  it("keeps the primary command details when a wide aggregate header expands", () => {
    render(
      <CompactViewportOverrideProvider isCompactViewport={false}>
        <ThreadBackgroundCommandsCard
          commands={[command("c1"), agent("a", "web-scout")]}
          isExpanded
          onToggle={() => {}}
        />
      </CompactViewportOverrideProvider>,
    );
    expect(
      screen.getByRole("button", { name: "Running: web-scout + 1 command" }),
    ).not.toBeNull();
    expect(screen.getByText("cmd c1")).not.toBeNull();
  });

  it("keeps the command-only wide header unchanged", () => {
    render(
      <CompactViewportOverrideProvider isCompactViewport={false}>
        <ThreadBackgroundCommandsCard
          commands={[command("c1"), command("c2")]}
          isExpanded={false}
          onToggle={() => {}}
        />
      </CompactViewportOverrideProvider>,
    );
    const toggle = screen.getByRole("button", {
      name: "Background commands: cmd c1",
    });
    expect(toggle.textContent).toContain("Running background command:");
  });
});

describe("prompt-stack card bodies", () => {
  it("does not mount per-row live durations for a collapsed background-activity card", () => {
    vi.useFakeTimers();
    const setInterval = vi.spyOn(globalThis, "setInterval");
    const startedAt = Date.now() - 5_000;
    function Card() {
      const [isExpanded, setIsExpanded] = useState(false);
      return (
        <ThreadBackgroundCommandsCard
          commands={[1, 2, 3].map((index) =>
            workflowRow({
              id: `wf_${index}`,
              description: `Background agent ${index}`,
              model: "haiku",
              startedAt,
              status: "pending",
              taskStatus: "running",
              taskType: "local_agent",
              workflowName: null,
            }),
          )}
          isExpanded={isExpanded}
          onToggle={() => setIsExpanded((value) => !value)}
        />
      );
    }
    render(<Card />);
    expect(screen.queryByText("Background agent 2")).toBeNull();
    expect(setInterval).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { expanded: false }));
    expect(screen.getByText("Background agent 2")).not.toBeNull();
    expect(setInterval).toHaveBeenCalledTimes(1);
  });
});
