import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Button } from "@bb/shared-ui/button";
import { useIsCompactViewport } from "@bb/shared-ui/hooks/use-compact-viewport";
import { cn } from "@bb/shared-ui/lib/utils";
import { observeSharedResize } from "@bb/shared-ui/lib/shared-resize-observer";
import { ResponsiveDrawerShell } from "@bb/shared-ui/responsive-overlay";
import { APP_OVERLAY_LAYER } from "@/components/ui/app-overlay-layers";
import { getPluginConfigurationRoutePath } from "@/lib/route-paths";
import {
  DICTATION_SETUP_TITLE,
  VOICE_SETUP_TITLE,
  dictationSetupText,
} from "@/lib/voice-setup-copy";
import {
  closeVoiceSetupPrompt,
  startDictationDownload,
  type VoiceSetupOpening,
  type VoiceSetupPrompt as VoiceSetupPromptState,
  type VoiceSetupPromptView,
} from "@/lib/voice-setup-store";

const MIC_SELECTOR = 'button[aria-label="Start voice input"]';
const COMPOSER_SELECTOR = "[data-promptbox]";
const ANCHOR_GAP_PX = 8;
const VIEWPORT_INSET_PX = 16;
const PANEL_MAX_WIDTH_PX = 384;
const PANEL_MIN_WIDTH_PX = 240;

const PANEL_CLASS =
  "pointer-events-auto rounded-xl border border-border bg-background p-3 text-foreground shadow-lift";
const TITLE_CLASS = "text-sm font-medium";
const BODY_CLASS = "mt-1 text-xs text-muted-foreground";
const ACTIONS_CLASS = "mt-3 flex items-center justify-end gap-2";
const BUTTON_CLASS = "h-7 shrink-0 px-2.5 max-md:pointer-coarse:h-8";

interface PromptPlacement {
  side: "above" | "below";
  verticalOffset: number;
  rightInset: number;
  maxWidth: number;
}

function lastMatching(selector: string): Element | null {
  const elements = document.querySelectorAll(selector);
  return elements[elements.length - 1] ?? null;
}

function focusedComposer(): Element | null {
  const active = document.activeElement;
  return active instanceof Element ? active.closest(COMPOSER_SELECTOR) : null;
}

function promptAnchors(anchor: HTMLElement | null): {
  horizontal: Element | null;
  vertical: Element | null;
} {
  const focused = focusedComposer();
  const mic =
    (anchor?.isConnected === true ? anchor : null) ??
    focused?.querySelector(MIC_SELECTOR) ??
    lastMatching(MIC_SELECTOR);
  const composer =
    mic?.closest(COMPOSER_SELECTOR) ??
    focused ??
    lastMatching(COMPOSER_SELECTOR);
  return { horizontal: mic ?? composer, vertical: composer ?? mic };
}

function promptPlacement(anchor: HTMLElement | null): PromptPlacement {
  const width = window.innerWidth;
  const { horizontal, vertical } = promptAnchors(anchor);
  if (horizontal === null || vertical === null) {
    return {
      side: "above",
      verticalOffset: VIEWPORT_INSET_PX,
      rightInset: VIEWPORT_INSET_PX,
      maxWidth: Math.min(PANEL_MAX_WIDTH_PX, width - 2 * VIEWPORT_INSET_PX),
    };
  }
  const horizontalRect = horizontal.getBoundingClientRect();
  const rightInset = Math.min(
    Math.max(Math.round(width - horizontalRect.right), VIEWPORT_INSET_PX),
    Math.max(width - PANEL_MIN_WIDTH_PX - VIEWPORT_INSET_PX, VIEWPORT_INSET_PX),
  );
  const verticalRect = vertical.getBoundingClientRect();
  const roomAbove = verticalRect.top;
  const roomBelow = window.innerHeight - verticalRect.bottom;
  return {
    side: roomAbove >= roomBelow ? "above" : "below",
    verticalOffset:
      roomAbove >= roomBelow
        ? Math.round(window.innerHeight - verticalRect.top + ANCHOR_GAP_PX)
        : Math.round(verticalRect.bottom + ANCHOR_GAP_PX),
    rightInset,
    maxWidth: Math.min(
      PANEL_MAX_WIDTH_PX,
      width - rightInset - VIEWPORT_INSET_PX,
    ),
  };
}

function usePromptPlacement(
  active: boolean,
  opening: VoiceSetupOpening | null,
): PromptPlacement {
  const [placement, setPlacement] = useState(() =>
    promptPlacement(opening?.anchor ?? null),
  );
  useEffect(() => {
    if (!active) return;
    const anchor = opening?.anchor ?? null;
    const update = () => setPlacement(promptPlacement(anchor));
    update();
    window.addEventListener("resize", update);
    const { horizontal, vertical } = promptAnchors(anchor);
    const anchors = [
      ...new Set(
        [horizontal, vertical].filter(
          (element): element is Element => element !== null,
        ),
      ),
    ];
    const unobserve =
      anchors.length === 0
        ? () => {}
        : observeSharedResize(anchors, {
            read: () => promptPlacement(anchor),
            write: setPlacement,
          });
    return () => {
      window.removeEventListener("resize", update);
      unobserve();
    };
  }, [active, opening]);
  return placement;
}

function promptTitle(prompt: VoiceSetupPromptView): string {
  return prompt.kind === "plugin" ? VOICE_SETUP_TITLE : DICTATION_SETUP_TITLE;
}

function promptBody(prompt: VoiceSetupPromptView) {
  switch (prompt.kind) {
    case "dictation-offer":
      return (
        <p className={BODY_CLASS}>{dictationSetupText(prompt.totalBytes)}</p>
      );
    case "dictation-downloading":
      return (
        <>
          <p className={BODY_CLASS} aria-live="polite">
            Downloading dictation models: {prompt.percent}%
          </p>
          <div
            role="progressbar"
            aria-label="Dictation model download progress"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={prompt.percent}
            className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-primary/20"
          >
            <div
              className="h-full rounded-full bg-primary transition-all"
              style={{ width: `${prompt.percent}%` }}
            />
          </div>
        </>
      );
    case "dictation-error":
      return (
        <p className={cn(BODY_CLASS, "text-destructive")} role="alert">
          {prompt.message}
        </p>
      );
    case "plugin":
      return <p className={BODY_CLASS}>{prompt.message}</p>;
    case "none":
    case "checking":
      return null;
  }
}

function promptActions(prompt: VoiceSetupPromptView) {
  switch (prompt.kind) {
    case "dictation-offer":
      return (
        <>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className={BUTTON_CLASS}
            onClick={closeVoiceSetupPrompt}
          >
            Not now
          </Button>
          <Button
            type="button"
            size="sm"
            className={BUTTON_CLASS}
            onClick={startDictationDownload}
          >
            Download
          </Button>
        </>
      );
    case "dictation-downloading":
      return (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className={BUTTON_CLASS}
          onClick={closeVoiceSetupPrompt}
        >
          Close
        </Button>
      );
    case "dictation-error":
      return (
        <>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className={BUTTON_CLASS}
            onClick={closeVoiceSetupPrompt}
          >
            Not now
          </Button>
          <Button
            type="button"
            size="sm"
            className={BUTTON_CLASS}
            onClick={startDictationDownload}
          >
            Try again
          </Button>
        </>
      );
    case "plugin":
      return (
        <>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className={BUTTON_CLASS}
            onClick={closeVoiceSetupPrompt}
          >
            Not now
          </Button>
          <Button asChild size="sm" className={BUTTON_CLASS}>
            <Link
              to={getPluginConfigurationRoutePath({
                pluginId: prompt.pluginId,
              })}
            >
              Open settings
            </Link>
          </Button>
        </>
      );
    case "none":
    case "checking":
      return null;
  }
}

export function VoiceSetupPrompt({
  prompt,
}: {
  prompt: VoiceSetupPromptState;
}) {
  const view = prompt.view;
  const visible = view.kind !== "none" && view.kind !== "checking";
  const isCompactViewport = useIsCompactViewport();
  const placement = usePromptPlacement(visible, prompt.opening);
  if (!visible) return null;
  const title = promptTitle(view);
  if (isCompactViewport) {
    return (
      <ResponsiveDrawerShell
        open
        onOpenChange={(next) => {
          if (!next) closeVoiceSetupPrompt();
        }}
        srLabel={title}
        contentClassName="px-4 pb-4"
      >
        <p className={TITLE_CLASS}>{title}</p>
        {promptBody(view)}
        <div className={ACTIONS_CLASS}>{promptActions(view)}</div>
      </ResponsiveDrawerShell>
    );
  }
  return (
    <div
      data-voice-setup-prompt=""
      className="pointer-events-none fixed flex justify-end"
      style={{
        ...(placement.side === "above"
          ? { bottom: placement.verticalOffset }
          : { top: placement.verticalOffset }),
        right: placement.rightInset,
        zIndex: APP_OVERLAY_LAYER.toast,
      }}
    >
      <div
        role="dialog"
        aria-modal={false}
        aria-label={title}
        className={PANEL_CLASS}
        style={{ width: placement.maxWidth }}
      >
        <p className={TITLE_CLASS}>{title}</p>
        {promptBody(view)}
        <div className={ACTIONS_CLASS}>{promptActions(view)}</div>
      </div>
    </div>
  );
}
