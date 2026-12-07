// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { CompactViewportOverrideProvider } from "@bb/shared-ui/hooks/use-compact-viewport";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  closeVoiceSetupPrompt,
  type VoiceSetupPrompt as VoiceSetupPromptState,
  type VoiceSetupPromptView,
} from "@/lib/voice-setup-store";
import { VoiceSetupPrompt } from "./VoiceSetupPrompt";

vi.mock("@/lib/voice-setup-store", () => ({
  closeVoiceSetupPrompt: vi.fn(),
  startDictationDownload: vi.fn(),
}));

const CATALOG_BYTES = 574_926_293;
const DEFAULT_VIEWPORT = {
  width: window.innerWidth,
  height: window.innerHeight,
};

interface AnchorRect {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

const addedAnchors: Element[] = [];

function setViewport(width: number, height: number): void {
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    value: width,
  });
  Object.defineProperty(window, "innerHeight", {
    configurable: true,
    value: height,
  });
}

function addAnchor(
  selector: string,
  rect: AnchorRect,
  parent: Element = document.body,
): Element {
  const element = document.createElement(
    selector.startsWith("button") ? "button" : "form",
  );
  if (selector.startsWith("button")) {
    element.setAttribute("aria-label", "Start voice input");
  } else {
    element.setAttribute("data-promptbox", "");
  }
  element.getBoundingClientRect = () =>
    ({
      ...rect,
      x: rect.left,
      y: rect.top,
      width: rect.right - rect.left,
      height: rect.bottom - rect.top,
      toJSON: () => rect,
    }) as DOMRect;
  parent.append(element);
  addedAnchors.push(element);
  return element;
}

function anchorElement(
  selector: string,
  rect: AnchorRect,
  parent: Element,
): HTMLElement {
  return addAnchor(selector, rect, parent) as HTMLElement;
}

function promptState(
  view: VoiceSetupPromptView,
  anchor: HTMLElement | null = null,
  id = 1,
): VoiceSetupPromptState {
  return {
    view,
    downloadOperation: null,
    opening: view.kind === "none" ? null : { id, anchor },
  };
}

function renderPrompt(
  view: VoiceSetupPromptView,
  anchor: HTMLElement | null = null,
  id = 1,
) {
  return render(
    <MemoryRouter>
      <VoiceSetupPrompt prompt={promptState(view, anchor, id)} />
    </MemoryRouter>,
  );
}

function placementOf(container: HTMLElement): {
  wrapper: CSSStyleDeclaration;
  panel: CSSStyleDeclaration;
} {
  const wrapper = container.querySelector<HTMLElement>(
    "[data-voice-setup-prompt]",
  );
  const panel = container.querySelector<HTMLElement>('[role="dialog"]');
  if (wrapper === null || panel === null) throw new Error("Missing prompt");
  return { wrapper: wrapper.style, panel: panel.style };
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  for (const anchor of addedAnchors.splice(0)) anchor.remove();
  setViewport(DEFAULT_VIEWPORT.width, DEFAULT_VIEWPORT.height);
});

describe("voice setup prompt", () => {
  it("offers the dictation download with its size", () => {
    const { container } = renderPrompt({
      kind: "dictation-offer",
      totalBytes: CATALOG_BYTES,
    });

    expect(container.querySelector('[role="dialog"]')).not.toBeNull();
    expect(
      screen.getByText(
        "Dictation runs on this Mac. It needs a one-time download of about 575 MB, and your audio never leaves the Mac.",
      ),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Download" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Not now" })).toBeTruthy();
  });

  it("shows download progress with a close button", () => {
    renderPrompt({
      kind: "dictation-downloading",
      percent: 42,
      totalBytes: CATALOG_BYTES,
    });

    expect(screen.getByText("Downloading dictation models: 42%")).toBeTruthy();
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe(
      "42",
    );
    expect(screen.getByRole("button", { name: "Close" })).toBeTruthy();
  });

  it("shows a download failure with a way to try again", () => {
    renderPrompt({ kind: "dictation-error", message: "Not enough space" });

    expect(screen.getByRole("alert").textContent).toBe("Not enough space");
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  });

  it("points any other blocking service at its settings page", () => {
    renderPrompt({
      kind: "plugin",
      pluginId: "bb--provider-claude-code",
      message: "Sign in to Claude Code",
    });

    expect(screen.getByText("Sign in to Claude Code")).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "Open settings" }).getAttribute("href"),
    ).toBe("/settings/plugins/bb--provider-claude-code");
  });

  it("renders nothing while the dictation status loads", () => {
    const { container } = renderPrompt({ kind: "checking" });

    expect(container.querySelector("[data-voice-setup-prompt]")).toBeNull();
  });

  it("aligns its right edge with the microphone and clears the composer", () => {
    setViewport(1280, 900);
    addAnchor("form", { left: 400, right: 1160, top: 60, bottom: 190 });
    addAnchor("button", { left: 1078, right: 1110, top: 143, bottom: 175 });

    const { container } = renderPrompt({
      kind: "dictation-offer",
      totalBytes: CATALOG_BYTES,
    });

    const { wrapper, panel } = placementOf(container);
    expect(wrapper.right).toBe("170px");
    expect(wrapper.top).toBe("198px");
    expect(wrapper.bottom).toBe("");
    expect(panel.width).toBe("384px");
  });

  it("sits above a composer that is near the bottom of the window", () => {
    setViewport(1280, 900);
    addAnchor("form", { left: 400, right: 1160, top: 780, bottom: 812 });
    addAnchor("button", { left: 1100, right: 1128, top: 785, bottom: 812 });

    const { container } = renderPrompt({
      kind: "dictation-offer",
      totalBytes: CATALOG_BYTES,
    });

    const { wrapper } = placementOf(container);
    expect(wrapper.bottom).toBe("128px");
    expect(wrapper.top).toBe("");
    expect(wrapper.right).toBe("152px");
  });

  it("anchors to the microphone that triggered the prompt, not the last one", () => {
    setViewport(1280, 900);
    const firstComposer = addAnchor("form", {
      left: 100,
      right: 700,
      top: 60,
      bottom: 190,
    });
    const firstMic = anchorElement(
      "button",
      { left: 660, right: 692, top: 143, bottom: 175 },
      firstComposer,
    );
    const secondComposer = addAnchor("form", {
      left: 800,
      right: 1160,
      top: 600,
      bottom: 760,
    });
    anchorElement(
      "button",
      { left: 1120, right: 1152, top: 690, bottom: 722 },
      secondComposer,
    );

    const { container } = renderPrompt(
      { kind: "dictation-offer", totalBytes: CATALOG_BYTES },
      firstMic,
    );

    const { wrapper, panel } = placementOf(container);
    expect(wrapper.right).toBe("588px");
    expect(wrapper.top).toBe("198px");
    expect(wrapper.bottom).toBe("");
    expect(panel.width).toBe("384px");
  });

  it("measures again every time the prompt opens", () => {
    setViewport(1280, 900);
    const { container, rerender } = renderPrompt({ kind: "none" });

    const composer = addAnchor("form", {
      left: 400,
      right: 1160,
      top: 60,
      bottom: 190,
    });
    const mic = anchorElement(
      "button",
      { left: 1078, right: 1110, top: 143, bottom: 175 },
      composer,
    );

    rerender(
      <MemoryRouter>
        <VoiceSetupPrompt
          prompt={promptState(
            { kind: "dictation-offer", totalBytes: CATALOG_BYTES },
            mic,
          )}
        />
      </MemoryRouter>,
    );

    const { wrapper } = placementOf(container);
    expect(wrapper.right).toBe("170px");
    expect(wrapper.top).toBe("198px");
  });

  it("rebinds to the new microphone when it reopens while visible", () => {
    setViewport(1280, 900);
    const firstComposer = addAnchor("form", {
      left: 100,
      right: 700,
      top: 60,
      bottom: 190,
    });
    const firstMic = anchorElement(
      "button",
      { left: 660, right: 692, top: 143, bottom: 175 },
      firstComposer,
    );
    const secondComposer = addAnchor("form", {
      left: 800,
      right: 1160,
      top: 600,
      bottom: 760,
    });
    const secondMic = anchorElement(
      "button",
      { left: 1120, right: 1152, top: 690, bottom: 722 },
      secondComposer,
    );
    const view: VoiceSetupPromptView = {
      kind: "dictation-offer",
      totalBytes: CATALOG_BYTES,
    };

    const { container, rerender } = renderPrompt(view, firstMic, 1);
    expect(placementOf(container).wrapper.right).toBe("588px");

    rerender(
      <MemoryRouter>
        <VoiceSetupPrompt prompt={promptState(view, secondMic, 2)} />
      </MemoryRouter>,
    );

    const { wrapper } = placementOf(container);
    expect(wrapper.right).toBe("128px");
    expect(wrapper.bottom).toBe("308px");
  });

  it("falls back to the focused composer when the attempt has no anchor", () => {
    setViewport(1280, 900);
    const firstComposer = addAnchor("form", {
      left: 100,
      right: 700,
      top: 60,
      bottom: 190,
    });
    const firstMic = anchorElement(
      "button",
      { left: 660, right: 692, top: 143, bottom: 175 },
      firstComposer,
    );
    const secondComposer = addAnchor("form", {
      left: 800,
      right: 1160,
      top: 600,
      bottom: 760,
    });
    anchorElement(
      "button",
      { left: 1120, right: 1152, top: 690, bottom: 722 },
      secondComposer,
    );
    firstMic.focus();

    const { container } = renderPrompt({
      kind: "dictation-offer",
      totalBytes: CATALOG_BYTES,
    });

    const { wrapper } = placementOf(container);
    expect(wrapper.right).toBe("588px");
    expect(wrapper.top).toBe("198px");
  });

  it("ignores an anchor that left the page", () => {
    setViewport(1280, 900);
    const composer = addAnchor("form", {
      left: 400,
      right: 1160,
      top: 60,
      bottom: 190,
    });
    anchorElement(
      "button",
      { left: 1078, right: 1110, top: 143, bottom: 175 },
      composer,
    );
    const staleMic = document.createElement("button");
    staleMic.getBoundingClientRect = () =>
      ({
        left: 0,
        right: 0,
        top: 0,
        bottom: 0,
        x: 0,
        y: 0,
        width: 0,
        height: 0,
        toJSON: () => ({}),
      }) as DOMRect;

    const { container } = renderPrompt(
      { kind: "dictation-offer", totalBytes: CATALOG_BYTES },
      staleMic,
    );

    expect(placementOf(container).wrapper.right).toBe("170px");
  });

  it("falls back to the microphone alone when no composer is rendered", () => {
    setViewport(1280, 900);
    addAnchor("button", { left: 1100, right: 1128, top: 150, bottom: 182 });

    const { container } = renderPrompt({
      kind: "dictation-offer",
      totalBytes: CATALOG_BYTES,
    });

    const { wrapper } = placementOf(container);
    expect(wrapper.top).toBe("190px");
    expect(wrapper.right).toBe("152px");
  });

  it("keeps the whole card on screen at a narrow width", () => {
    setViewport(420, 800);
    addAnchor("form", { left: 16, right: 404, top: 620, bottom: 760 });
    addAnchor("button", { left: 350, right: 378, top: 700, bottom: 732 });

    const { container } = renderPrompt({
      kind: "dictation-offer",
      totalBytes: CATALOG_BYTES,
    });

    const { wrapper, panel } = placementOf(container);
    const rightInset = Number.parseInt(wrapper.right, 10);
    const width = Number.parseInt(panel.width, 10);
    expect(rightInset).toBe(42);
    expect(width).toBe(362);
    expect(wrapper.bottom).toBe("188px");
    expect(420 - rightInset - width).toBeGreaterThanOrEqual(16);
  });
});

describe("voice setup prompt on a compact viewport", () => {
  function renderCompact(view: VoiceSetupPromptView) {
    return render(
      <MemoryRouter>
        <CompactViewportOverrideProvider isCompactViewport>
          <VoiceSetupPrompt prompt={promptState(view)} />
        </CompactViewportOverrideProvider>
      </MemoryRouter>,
    );
  }

  it("hosts the prompt in the shared drawer instead of an anchored panel", async () => {
    addAnchor("form", { left: 16, right: 404, top: 620, bottom: 760 });
    addAnchor("button", { left: 350, right: 378, top: 700, bottom: 732 });

    const { container } = renderCompact({
      kind: "dictation-offer",
      totalBytes: CATALOG_BYTES,
    });

    const dialog = await screen.findByRole("dialog", {
      name: "Set up dictation",
    });
    expect(dialog.getAttribute("data-state")).toBe("open");
    expect(
      await screen.findByText(
        "Dictation runs on this Mac. It needs a one-time download of about 575 MB, and your audio never leaves the Mac.",
      ),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Download" })).toBeTruthy();
    expect(container.querySelector("[data-voice-setup-prompt]")).toBeNull();
  });

  it("closes the prompt when the drawer is dismissed", async () => {
    renderCompact({ kind: "dictation-error", message: "Not enough space" });

    await screen.findByRole("button", { name: "Try again" });
    fireEvent.keyDown(document, { key: "Escape" });

    expect(vi.mocked(closeVoiceSetupPrompt)).toHaveBeenCalledTimes(1);
  });
});
