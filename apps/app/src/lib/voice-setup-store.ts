import { useSyncExternalStore } from "react";
import { appToast } from "@/components/ui/app-toast";
import {
  requestDictationDownload,
  requestDictationStatus,
  type DictationStatusView,
} from "./dictation-rpc";
import { DICTATION_PLUGIN_ID } from "./voice-readiness";
import { DICTATION_READY_TOAST } from "./voice-setup-copy";

const PROGRESS_POLL_INTERVAL_MS = 500;
const DOWNLOAD_FAILED_MESSAGE = "The download failed. Try again.";

export interface VoiceSetupOpening {
  readonly id: number;
  readonly anchor: HTMLElement | null;
}

export type VoiceSetupPromptView =
  | { kind: "none" }
  | { kind: "checking" }
  | { kind: "dictation-offer"; totalBytes: number }
  | { kind: "dictation-downloading"; percent: number; totalBytes: number }
  | { kind: "dictation-error"; message: string }
  | { kind: "plugin"; pluginId: string; message: string };

export interface VoiceSetupPrompt {
  readonly view: VoiceSetupPromptView;
  readonly downloadOperation: number | null;
  readonly opening: VoiceSetupOpening | null;
}

type UnsettledDictationStatus = Exclude<
  DictationStatusView,
  { state: "ready" }
>;

type DictationDownload =
  | { kind: "idle" }
  | {
      kind: "downloading";
      operation: number;
      percent: number;
      totalBytes: number;
    }
  | { kind: "failed"; operation: number; message: string };

const HIDDEN: VoiceSetupPrompt = {
  view: { kind: "none" },
  downloadOperation: null,
  opening: null,
};

let prompt: VoiceSetupPrompt = HIDDEN;
let download: DictationDownload = { kind: "idle" };
const listeners = new Set<() => void>();
const readyListeners = new Set<() => void>();
let pollTimer: ReturnType<typeof setInterval> | null = null;
let pollOperation: number | null = null;
let pollInFlight = false;
let openingCount = 0;
let operationCount = 0;
let readyAnnounced = false;

function show(
  view: VoiceSetupPromptView,
  opening: VoiceSetupOpening | null,
  downloadOperation: number | null = null,
): void {
  prompt = { view, downloadOperation, opening };
  for (const listener of [...listeners]) listener();
}

function hide(): void {
  show({ kind: "none" }, null);
}

function nextOperation(): number {
  operationCount += 1;
  return operationCount;
}

function announceVoiceServiceReady(): void {
  for (const listener of [...readyListeners]) listener();
}

function ownsDownload(operation: number): boolean {
  return download.kind !== "idle" && download.operation === operation;
}

function ownsView(state: VoiceSetupPrompt, operation: number): boolean {
  return state.downloadOperation === operation;
}

function reportDictationReady(operation: number): void {
  if (ownsDownload(operation)) download = { kind: "idle" };
  if (ownsView(prompt, operation)) hide();
  if (readyAnnounced) return;
  readyAnnounced = true;
  appToast.success(DICTATION_READY_TOAST);
  announceVoiceServiceReady();
}

function dictationErrorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const normalized = message.replace(/\s+/g, " ").trim();
  return normalized.length === 0 ? DOWNLOAD_FAILED_MESSAGE : normalized;
}

function dictationView(status: UnsettledDictationStatus): VoiceSetupPromptView {
  switch (status.state) {
    case "not-downloaded":
      return { kind: "dictation-offer", totalBytes: status.totalBytes };
    case "downloading":
      return {
        kind: "dictation-downloading",
        percent: status.percent,
        totalBytes: status.totalBytes,
      };
    case "unsupported":
    case "helper-missing":
      return {
        kind: "plugin",
        pluginId: DICTATION_PLUGIN_ID,
        message: status.message,
      };
  }
}

function stopPolling(): void {
  if (pollTimer !== null) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
  pollOperation = null;
}

function stopPollingFor(operation: number): void {
  if (pollOperation === operation) stopPolling();
}

function beginPolling(operation: number): void {
  stopPolling();
  pollOperation = operation;
  pollTimer = setInterval(() => {
    void pollDictationStatus(operation);
  }, PROGRESS_POLL_INTERVAL_MS);
}

async function pollDictationStatus(operation: number): Promise<void> {
  if (pollInFlight) return;
  pollInFlight = true;
  try {
    const status = await requestDictationStatus();
    if (pollOperation !== operation) return;
    if (status.state === "ready") {
      stopPolling();
      reportDictationReady(operation);
      return;
    }
    if (status.state === "downloading") {
      download = {
        kind: "downloading",
        operation,
        percent: status.percent,
        totalBytes: status.totalBytes,
      };
      if (ownsView(prompt, operation)) {
        show(
          {
            kind: "dictation-downloading",
            percent: status.percent,
            totalBytes: status.totalBytes,
          },
          prompt.opening,
          operation,
        );
      }
      return;
    }
    stopPolling();
    if (ownsDownload(operation)) download = { kind: "idle" };
    if (ownsView(prompt, operation)) {
      show(dictationView(status), prompt.opening, operation);
    }
  } catch {
    return;
  } finally {
    pollInFlight = false;
  }
}

function settleDownload(operation: number, status: DictationStatusView): void {
  stopPollingFor(operation);
  if (status.state === "ready") {
    reportDictationReady(operation);
    return;
  }
  if (ownsDownload(operation)) {
    download =
      status.state === "downloading"
        ? {
            kind: "downloading",
            operation,
            percent: status.percent,
            totalBytes: status.totalBytes,
          }
        : { kind: "idle" };
  }
  if (!ownsView(prompt, operation)) return;
  show(dictationView(status), prompt.opening);
}

function failDownload(operation: number, error: unknown): void {
  const message = dictationErrorMessage(error);
  if (ownsDownload(operation)) {
    download = { kind: "failed", operation, message };
  }
  if (!ownsView(prompt, operation)) return;
  show({ kind: "dictation-error", message }, prompt.opening, operation);
}

function isChecking(opening: VoiceSetupOpening): boolean {
  return prompt.opening?.id === opening.id && prompt.view.kind === "checking";
}

async function loadDictationStatus(opening: VoiceSetupOpening): Promise<void> {
  let status: DictationStatusView;
  try {
    status = await requestDictationStatus();
  } catch (error) {
    if (!isChecking(opening)) return;
    show(
      { kind: "dictation-error", message: dictationErrorMessage(error) },
      opening,
    );
    return;
  }
  if (!isChecking(opening)) return;
  if (status.state === "ready") {
    download = { kind: "idle" };
    announceVoiceServiceReady();
    hide();
    return;
  }
  if (status.state === "downloading") {
    const operation = nextOperation();
    download = {
      kind: "downloading",
      operation,
      percent: status.percent,
      totalBytes: status.totalBytes,
    };
    show(dictationView(status), opening, operation);
    beginPolling(operation);
    return;
  }
  show(dictationView(status), opening);
}

export function openVoiceSetupPrompt(
  blocker: {
    pluginId: string;
    message: string;
  },
  anchor: HTMLElement | null = null,
): void {
  openingCount += 1;
  const opening: VoiceSetupOpening = { id: openingCount, anchor };
  if (blocker.pluginId !== DICTATION_PLUGIN_ID) {
    stopPolling();
    show(
      {
        kind: "plugin",
        pluginId: blocker.pluginId,
        message: blocker.message,
      },
      opening,
    );
    return;
  }
  if (download.kind === "downloading") {
    show(
      {
        kind: "dictation-downloading",
        percent: download.percent,
        totalBytes: download.totalBytes,
      },
      opening,
      download.operation,
    );
    beginPolling(download.operation);
    return;
  }
  if (download.kind === "failed") {
    stopPolling();
    show(
      { kind: "dictation-error", message: download.message },
      opening,
      download.operation,
    );
    return;
  }
  readyAnnounced = false;
  show({ kind: "checking" }, opening);
  void loadDictationStatus(opening);
}

export function closeVoiceSetupPrompt(): void {
  stopPolling();
  hide();
}

export function startDictationDownload(): void {
  const totalBytes =
    prompt.view.kind === "dictation-offer" ? prompt.view.totalBytes : 0;
  const operation = nextOperation();
  readyAnnounced = false;
  download = { kind: "downloading", operation, percent: 0, totalBytes };
  show(
    { kind: "dictation-downloading", percent: 0, totalBytes },
    prompt.opening,
    operation,
  );
  beginPolling(operation);
  void requestDictationDownload().then(
    (status) => settleDownload(operation, status),
    (error: unknown) => failDownload(operation, error),
  );
}

export function subscribeVoiceSetupPrompt(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function subscribeVoiceServiceReady(listener: () => void): () => void {
  readyListeners.add(listener);
  return () => readyListeners.delete(listener);
}

export function getVoiceSetupPrompt(): VoiceSetupPrompt {
  return prompt;
}

export function useVoiceSetupPrompt(): VoiceSetupPrompt {
  return useSyncExternalStore(
    subscribeVoiceSetupPrompt,
    getVoiceSetupPrompt,
    getVoiceSetupPrompt,
  );
}

export function resetVoiceSetupPromptForTests(): void {
  stopPolling();
  pollInFlight = false;
  readyAnnounced = false;
  openingCount = 0;
  operationCount = 0;
  prompt = HIDDEN;
  download = { kind: "idle" };
  listeners.clear();
  readyListeners.clear();
}
