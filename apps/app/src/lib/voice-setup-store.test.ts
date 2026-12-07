// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { appToast } from "@/components/ui/app-toast";
import {
  requestDictationDownload,
  requestDictationStatus,
  type DictationStatusView,
} from "@/lib/dictation-rpc";
import { DICTATION_READY_TOAST } from "./voice-setup-copy";
import {
  closeVoiceSetupPrompt,
  getVoiceSetupPrompt,
  openVoiceSetupPrompt,
  resetVoiceSetupPromptForTests,
  startDictationDownload,
  subscribeVoiceServiceReady,
  type VoiceSetupPromptView,
} from "./voice-setup-store";

const CATALOG_BYTES = 574_926_293;
const BLOCKER = {
  pluginId: "dictation",
  message: "On-device dictation: Download the models",
};
const OTHER_BLOCKER = { pluginId: "bb--other", message: "Sign in first" };

vi.mock("@/components/ui/app-toast", () => ({
  appToast: { success: vi.fn() },
}));
vi.mock("@/lib/dictation-rpc", () => ({
  requestDictationStatus: vi.fn(),
  requestDictationDownload: vi.fn(),
}));

const requestStatus = vi.mocked(requestDictationStatus);
const requestDownload = vi.mocked(requestDictationDownload);

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function deferredFailure(): {
  promise: Promise<DictationStatusView>;
  fail: (error: Error) => void;
} {
  let fail: (error: Error) => void = () => {};
  const promise = new Promise<DictationStatusView>((_done, reject) => {
    fail = reject;
  });
  return { promise, fail };
}

function trackReadiness(): ReturnType<typeof vi.fn> {
  const ready = vi.fn();
  subscribeVoiceServiceReady(ready);
  return ready;
}

beforeEach(() => {
  requestStatus.mockResolvedValue({
    state: "not-downloaded",
    message: "Download the models",
    totalBytes: CATALOG_BYTES,
  });
});

afterEach(() => {
  resetVoiceSetupPromptForTests();
  vi.clearAllMocks();
});

function promptView(): VoiceSetupPromptView {
  return getVoiceSetupPrompt().view;
}

async function waitForView(expected: VoiceSetupPromptView): Promise<void> {
  await vi.waitFor(() => expect(promptView()).toEqual(expected), {
    timeout: 5_000,
  });
}

describe("voice setup prompt", () => {
  it("offers the dictation download with the size the plugin reports", async () => {
    openVoiceSetupPrompt(BLOCKER);

    await waitForView({
      kind: "dictation-offer",
      totalBytes: CATALOG_BYTES,
    });
    expect(requestStatus).toHaveBeenCalledTimes(1);
  });

  it("offers the settings page of any other blocking service", () => {
    openVoiceSetupPrompt(OTHER_BLOCKER);

    expect(promptView()).toEqual({
      kind: "plugin",
      pluginId: "bb--other",
      message: "Sign in first",
    });
    expect(requestStatus).not.toHaveBeenCalled();
  });

  it("carries the anchor of the microphone that opened it", async () => {
    const mic = document.createElement("button");
    openVoiceSetupPrompt(BLOCKER, mic);

    await waitForView({ kind: "dictation-offer", totalBytes: CATALOG_BYTES });
    expect(getVoiceSetupPrompt().opening).toEqual({ id: 1, anchor: mic });

    const otherMic = document.createElement("button");
    openVoiceSetupPrompt(BLOCKER, otherMic);

    expect(getVoiceSetupPrompt().opening).toEqual({ id: 2, anchor: otherMic });

    closeVoiceSetupPrompt();

    expect(getVoiceSetupPrompt()).toEqual({
      view: { kind: "none" },
      downloadOperation: null,
      opening: null,
    });
  });

  it("shows download progress and reports readiness without recording", async () => {
    const ready = trackReadiness();
    const finished = deferred<DictationStatusView>();
    requestDownload.mockReturnValue(finished.promise);

    openVoiceSetupPrompt(BLOCKER);
    await waitForView({ kind: "dictation-offer", totalBytes: CATALOG_BYTES });

    requestStatus.mockResolvedValue({
      state: "downloading",
      message: "Downloading dictation models: 42%",
      percent: 42,
      receivedBytes: 42_949_672,
      totalBytes: CATALOG_BYTES,
    });
    startDictationDownload();
    await waitForView({
      kind: "dictation-downloading",
      percent: 42,
      totalBytes: CATALOG_BYTES,
    });
    expect(requestDownload).toHaveBeenCalledTimes(1);

    requestStatus.mockResolvedValue({
      state: "ready",
      message: "On-device dictation is ready.",
    });
    finished.resolve({
      state: "ready",
      message: "On-device dictation is ready.",
    });

    await waitForView({ kind: "none" });
    expect(appToast.success).toHaveBeenCalledWith(DICTATION_READY_TOAST);
    expect(ready).toHaveBeenCalledOnce();
  });

  it("keeps the download running when the prompt is closed", async () => {
    const finished = deferred<DictationStatusView>();
    requestDownload.mockReturnValue(finished.promise);

    openVoiceSetupPrompt(BLOCKER);
    await waitForView({ kind: "dictation-offer", totalBytes: CATALOG_BYTES });
    startDictationDownload();
    closeVoiceSetupPrompt();
    expect(promptView()).toEqual({ kind: "none" });

    finished.resolve({
      state: "ready",
      message: "On-device dictation is ready.",
    });

    await vi.waitFor(() =>
      expect(appToast.success).toHaveBeenCalledWith(DICTATION_READY_TOAST),
    );
    expect(promptView()).toEqual({ kind: "none" });
  });

  it("does not close a newer prompt for another service when the download finishes", async () => {
    const ready = trackReadiness();
    const finished = deferred<DictationStatusView>();
    requestDownload.mockReturnValue(finished.promise);

    openVoiceSetupPrompt(BLOCKER);
    await waitForView({ kind: "dictation-offer", totalBytes: CATALOG_BYTES });
    startDictationDownload();
    closeVoiceSetupPrompt();
    openVoiceSetupPrompt(OTHER_BLOCKER);

    finished.resolve({
      state: "ready",
      message: "On-device dictation is ready.",
    });

    await vi.waitFor(() =>
      expect(appToast.success).toHaveBeenCalledWith(DICTATION_READY_TOAST),
    );
    expect(ready).toHaveBeenCalledOnce();
    expect(promptView()).toEqual({
      kind: "plugin",
      pluginId: "bb--other",
      message: "Sign in first",
    });
  });

  it("shows the download failure when a poll saw the download as not started", async () => {
    const download = deferredFailure();
    requestDownload.mockReturnValue(download.promise);

    openVoiceSetupPrompt(BLOCKER);
    await waitForView({ kind: "dictation-offer", totalBytes: CATALOG_BYTES });
    startDictationDownload();
    expect(promptView()).toEqual({
      kind: "dictation-downloading",
      percent: 0,
      totalBytes: CATALOG_BYTES,
    });
    await vi.waitFor(() => expect(requestStatus).toHaveBeenCalledTimes(2), {
      timeout: 5_000,
    });

    download.fail(new Error("Not enough free disk space"));
    await download.promise.catch(() => undefined);

    await waitForView({
      kind: "dictation-error",
      message: "Not enough free disk space",
    });
  });

  it("offers the download again when a poll sees the download stop early", async () => {
    requestDownload.mockReturnValue(new Promise<DictationStatusView>(() => {}));

    openVoiceSetupPrompt(BLOCKER);
    await waitForView({ kind: "dictation-offer", totalBytes: CATALOG_BYTES });
    startDictationDownload();
    await waitForView({
      kind: "dictation-downloading",
      percent: 0,
      totalBytes: CATALOG_BYTES,
    });

    await waitForView({ kind: "dictation-offer", totalBytes: CATALOG_BYTES });

    closeVoiceSetupPrompt();
    openVoiceSetupPrompt(BLOCKER);

    await waitForView({ kind: "dictation-offer", totalBytes: CATALOG_BYTES });
    expect(requestStatus).toHaveBeenCalledTimes(3);
  });

  it("reopens the progress view while the download runs", async () => {
    requestStatus.mockResolvedValue({
      state: "downloading",
      message: "Downloading dictation models: 12%",
      percent: 12,
      receivedBytes: 12_288_491,
      totalBytes: CATALOG_BYTES,
    });

    openVoiceSetupPrompt(BLOCKER);

    await waitForView({
      kind: "dictation-downloading",
      percent: 12,
      totalBytes: CATALOG_BYTES,
    });
  });

  it("keeps the error and retries the download", async () => {
    requestDownload.mockRejectedValueOnce(
      new Error("Not enough free disk space"),
    );

    openVoiceSetupPrompt(BLOCKER);
    await waitForView({ kind: "dictation-offer", totalBytes: CATALOG_BYTES });

    startDictationDownload();
    await waitForView({
      kind: "dictation-error",
      message: "Not enough free disk space",
    });

    requestDownload.mockResolvedValue({
      state: "ready",
      message: "On-device dictation is ready.",
    });
    startDictationDownload();
    await waitForView({ kind: "none" });
    expect(requestDownload).toHaveBeenCalledTimes(2);
    expect(appToast.success).toHaveBeenCalledWith(DICTATION_READY_TOAST);
  });

  it("does not reopen a dismissed prompt when the download fails", async () => {
    const download = deferredFailure();
    requestDownload.mockReturnValue(download.promise);

    openVoiceSetupPrompt(BLOCKER);
    await waitForView({ kind: "dictation-offer", totalBytes: CATALOG_BYTES });
    startDictationDownload();
    closeVoiceSetupPrompt();
    expect(promptView()).toEqual({ kind: "none" });

    download.fail(new Error("Not enough free disk space"));
    await download.promise.catch(() => undefined);

    expect(promptView()).toEqual({ kind: "none" });
    expect(appToast.success).not.toHaveBeenCalled();

    openVoiceSetupPrompt(BLOCKER);
    expect(promptView()).toEqual({
      kind: "dictation-error",
      message: "Not enough free disk space",
    });
    expect(requestStatus).toHaveBeenCalledTimes(1);
  });

  it("dismisses the prompt when dictation is already ready", async () => {
    const ready = trackReadiness();
    requestStatus.mockResolvedValue({
      state: "ready",
      message: "On-device dictation is ready.",
    });

    openVoiceSetupPrompt(BLOCKER);

    await waitForView({ kind: "none" });
    expect(ready).toHaveBeenCalledOnce();
  });

  it("shows a service message it cannot download", async () => {
    requestStatus.mockResolvedValue({
      state: "helper-missing",
      message: "Dictation's helper is missing from this build.",
    });

    openVoiceSetupPrompt(BLOCKER);

    await waitForView({
      kind: "plugin",
      pluginId: "dictation",
      message: "Dictation's helper is missing from this build.",
    });
  });

  it("offers no download on a machine where dictation cannot run", async () => {
    requestStatus.mockResolvedValue({
      state: "unsupported",
      message: "Dictation needs the tlh desktop app on an Apple Silicon Mac.",
    });

    openVoiceSetupPrompt(BLOCKER);

    await waitForView({
      kind: "plugin",
      pluginId: "dictation",
      message: "Dictation needs the tlh desktop app on an Apple Silicon Mac.",
    });
  });
});
