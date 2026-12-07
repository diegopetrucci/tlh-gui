// @vitest-environment jsdom

import { act, cleanup, renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { SystemAiServicesResponse } from "@bb/server-contract";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { appToast } from "@/components/ui/app-toast";
import { invalidateAiServices } from "@/hooks/cache-owners/system-config-cache-owner";
import { HttpError } from "@/lib/api";
import { useAudioInputDevicePreferenceValue } from "@/lib/audio-input-device-preference";
import { requestDictationStatus } from "@/lib/dictation-rpc";
import { saveFile } from "@/lib/save-file";
import {
  noteVoiceSetupStartAnchor,
  takeVoiceSetupStartAnchor,
} from "@/lib/voice-setup-anchor";
import { openVoiceSetupPrompt } from "@/lib/voice-setup-store";
import { useVoiceInput } from "./useVoiceInput";

const { aiServicesQueryFn } = vi.hoisted(() => ({
  aiServicesQueryFn: vi.fn(),
}));

vi.mock("@/hooks/queries/system-queries", () => ({
  systemAiServicesQueryOptions: () => ({
    queryKey: ["systemAiServices"],
    queryFn: aiServicesQueryFn,
  }),
}));
vi.mock("@/lib/voice-setup-store", () => ({ openVoiceSetupPrompt: vi.fn() }));
vi.mock("@/lib/dictation-rpc", () => ({ requestDictationStatus: vi.fn() }));
vi.mock("@/hooks/cache-owners/system-config-cache-owner", () => ({
  invalidateAiServices: vi.fn(),
}));

vi.mock("@/components/ui/app-toast", () => ({ appToast: { error: vi.fn() } }));
vi.mock("@/lib/save-file", () => ({ saveFile: vi.fn() }));
vi.mock("@/lib/audio-input-device-preference", () => ({
  useAudioInputDevicePreferenceValue: vi.fn(() => null),
  requestAudioInputStream: (mediaDevices: MediaDevices) =>
    mediaDevices.getUserMedia({ audio: true }),
}));

class Recorder {
  static isTypeSupported = () => true;
  mimeType = "audio/webm";
  state = "inactive";
  onstart = () => {};
  ondataavailable = (_event: { data: Blob }) => {};
  onstop = async () => {};
  start() {
    this.state = "recording";
    this.onstart();
  }
  stop() {
    this.state = "inactive";
    this.ondataavailable({ data: new Blob(["recorded audio"]) });
    return this.onstop();
  }
}

class DeferredRecorder extends Recorder {
  static current: DeferredRecorder;

  constructor() {
    super();
    DeferredRecorder.current = this;
  }

  stop() {
    this.state = "inactive";
    return Promise.resolve();
  }

  finish() {
    this.ondataavailable({ data: new Blob(["recorded audio"]) });
    return this.onstop();
  }
}

beforeEach(() => {
  vi.mocked(useAudioInputDevicePreferenceValue).mockReturnValue(null);
  vi.mocked(requestDictationStatus).mockResolvedValue({
    state: "not-downloaded",
    message: "Download the dictation models",
    totalBytes: 574_926_293,
  });
  vi.useFakeTimers();
  vi.stubGlobal("MediaRecorder", Recorder);
  vi.stubGlobal("navigator", {
    mediaDevices: {
      getUserMedia: vi.fn().mockResolvedValue({
        getTracks: () => [{ stop: vi.fn() }],
        getAudioTracks: () => [],
      }),
    },
  });
});

const startAnchors: HTMLElement[] = [];

function trackableMic(): HTMLButtonElement {
  const mic = document.createElement("button");
  mic.setAttribute("aria-label", "Start voice input");
  document.body.append(mic);
  startAnchors.push(mic);
  return mic;
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  noteVoiceSetupStartAnchor(null);
  for (const anchor of startAnchors.splice(0)) anchor.remove();
});

it.each([
  new Error("Upload failed"),
  new Error("Audio file exceeds the 20MB limit"),
])("keeps failed audio in its composer after unmount: %s", async (error) => {
  const transcribe = vi.fn().mockRejectedValue(error);
  const transcript = vi.fn();
  const recordingKey = `thread/${error.message}`;
  const { result, unmount } = renderHook(() =>
    useVoiceInput({
      recordingKey,
      onTranscribe: transcribe,
      onTranscript: transcript,
    }),
  );
  await act(() => result.current.start());
  vi.advanceTimersByTime(1500);
  await act(async () => result.current.stop("insert"));
  expect(result.current.state).toBe("idle");
  expect(transcript).not.toHaveBeenCalled();
  expect(appToast.error).not.toHaveBeenCalled();
  unmount();

  const remounted = renderHook(() =>
    useVoiceInput({
      recordingKey,
      onTranscribe: transcribe,
      onTranscript: transcript,
    }),
  );
  const [failed] = remounted.result.current.failedRecordings;
  expect(failed?.errorMessage).toBe(error.message);
  expect(failed?.file).toBe(transcribe.mock.calls[0]?.[0].file);
  if (!failed) throw new Error("Missing failed recording");
  act(() => remounted.result.current.download(failed));
  expect(saveFile).toHaveBeenCalledWith({
    blob: failed.file,
    fileName: "recording.webm",
  });
  act(() => remounted.result.current.discard(failed));
  expect(remounted.result.current.failedRecordings).toEqual([]);
});

it("keeps the not-ready plugin with the failed recording", async () => {
  const transcribe = vi.fn().mockRejectedValue(
    new HttpError({
      status: 501,
      message:
        "On-device dictation: Download the models in Settings > Plugins > On-device dictation",
      code: "not_configured",
      body: {
        code: "not_configured",
        message:
          "On-device dictation: Download the models in Settings > Plugins > On-device dictation",
        details: { pluginId: "dictation" },
      },
    }),
  );
  const { result } = renderHook(() =>
    useVoiceInput({
      recordingKey: "thread/plugin-not-ready",
      onTranscribe: transcribe,
      onTranscript: vi.fn(),
    }),
  );
  await act(() => result.current.start());
  vi.advanceTimersByTime(1500);
  await act(async () => result.current.stop("insert"));

  expect(result.current.failedRecordings[0]?.pluginId).toBe("dictation");
  expect(result.current.failedRecordings[0]?.errorMessage).toBe(
    "On-device dictation: Download the models in Settings > Plugins > On-device dictation",
  );
});

it.each(["insert", "send"] as const)(
  "retries a failed recording with its original context and %s choice",
  async (delivery) => {
    const transcribe = vi
      .fn()
      .mockRejectedValueOnce(new Error("the model did not answer in time"))
      .mockResolvedValueOnce(" Retried words ");
    const onTranscript = vi.fn();
    const { result } = renderHook(() =>
      useVoiceInput({
        recordingKey: `thread/retry-${delivery}`,
        onTranscribe: transcribe,
        onTranscript,
        getPromptContext: () => "draft context",
      }),
    );
    await act(() => result.current.start());
    vi.advanceTimersByTime(1500);
    await act(async () => result.current.stop(delivery));
    const [failed] = result.current.failedRecordings;
    if (!failed) throw new Error("Missing failed recording");
    expect(failed.delivery).toBe(delivery);

    await act(async () => result.current.retry(failed));
    expect(transcribe).toHaveBeenCalledTimes(2);
    expect(transcribe.mock.calls[1]?.[0].file).toBe(
      transcribe.mock.calls[0]?.[0].file,
    );
    expect(transcribe.mock.calls[1]?.[0].promptContext).toBe("draft context");
    expect(onTranscript).toHaveBeenCalledExactlyOnceWith(
      "Retried words",
      delivery,
    );
    expect(result.current.failedRecordings).toEqual([]);
    expect(result.current.state).toBe("idle");
  },
);

it("keeps the first completion choice when stop and send race", async () => {
  vi.stubGlobal("MediaRecorder", DeferredRecorder);
  const onTranscript = vi.fn();
  const { result } = renderHook(() =>
    useVoiceInput({
      recordingKey: null,
      onTranscribe: async () => "Spoken words",
      onTranscript,
    }),
  );
  await act(() => result.current.start());
  vi.advanceTimersByTime(1500);
  act(() => {
    result.current.stop("insert");
    result.current.stop("send");
  });
  await act(async () => DeferredRecorder.current.finish());
  expect(onTranscript).toHaveBeenCalledExactlyOnceWith(
    "Spoken words",
    "insert",
  );
});

it("retries in the banner while the composer stays free, and discarding stops the retry", async () => {
  const transcribe = vi
    .fn()
    .mockRejectedValueOnce(new Error("Service unavailable"))
    .mockImplementationOnce(
      ({ signal }: { signal: AbortSignal }) =>
        new Promise<string>((_resolve, reject) => {
          signal.addEventListener("abort", () =>
            reject(new DOMException("Cancelled", "AbortError")),
          );
        }),
    );
  const onTranscript = vi.fn();
  const { result } = renderHook(() =>
    useVoiceInput({
      recordingKey: "thread/retry-in-banner",
      onTranscribe: transcribe,
      onTranscript,
    }),
  );
  await act(() => result.current.start());
  vi.advanceTimersByTime(1500);
  await act(async () => result.current.stop("send"));
  const [failed] = result.current.failedRecordings;
  if (!failed) throw new Error("Missing failed recording");

  act(() => result.current.retry(failed));
  expect(result.current.state).toBe("idle");
  expect(result.current.failedRecordings).toEqual([
    expect.objectContaining({ id: failed.id, retrying: true }),
  ]);
  await act(() => result.current.start());
  expect(result.current.state).toBe("recording");

  const signal = transcribe.mock.calls[1]?.[0].signal;
  await act(async () => result.current.discard(failed));
  expect(signal?.aborted).toBe(true);
  expect(result.current.failedRecordings).toEqual([]);
  expect(onTranscript).not.toHaveBeenCalled();
});

it.each([false, true])(
  "keeps retry ownership across remounts with discard=%s",
  async (discard) => {
    let resolveRetry!: (text: string) => void;
    const transcribe = vi
      .fn()
      .mockRejectedValueOnce(new Error("Service unavailable"))
      .mockImplementationOnce(
        () =>
          new Promise<string>((resolve) => {
            resolveRetry = resolve;
          }),
      );
    const onTranscript = vi.fn();
    const options = {
      recordingKey: `thread/remounted-retry-${discard}`,
      onTranscribe: transcribe,
      onTranscript,
    };
    const first = renderHook(() => useVoiceInput(options));
    await act(() => first.result.current.start());
    vi.advanceTimersByTime(1500);
    await act(async () => first.result.current.stop("send"));
    const [failed] = first.result.current.failedRecordings;
    if (!failed) throw new Error("Missing failed recording");
    act(() => first.result.current.retry(failed));
    const signal = transcribe.mock.calls[1]?.[0].signal;
    first.unmount();

    const second = renderHook(() => useVoiceInput(options));
    expect(second.result.current.failedRecordings[0]?.retrying).toBe(true);
    if (discard) {
      act(() => second.result.current.discard(failed));
      expect(second.result.current.failedRecordings).toEqual([]);
    }
    await act(async () => resolveRetry("Retried words"));
    expect(signal?.aborted).toBe(discard);
    if (discard) {
      expect(onTranscript).not.toHaveBeenCalled();
    } else {
      expect(onTranscript).toHaveBeenCalledExactlyOnceWith(
        "Retried words",
        "send",
      );
    }
    expect(second.result.current.failedRecordings).toEqual([]);
  },
);

it("delivers a live transcript after the completion transition, but never animates a retry", async () => {
  let finishTransition: (() => void) | undefined;
  const playCompletionTransition = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        finishTransition = resolve;
      }),
  );
  const transcribe = vi
    .fn()
    .mockResolvedValueOnce("Live words")
    .mockRejectedValueOnce(new Error("Service unavailable"))
    .mockResolvedValueOnce("Retried words");
  const onTranscript = vi.fn();
  const { result } = renderHook(() =>
    useVoiceInput({
      recordingKey: "thread/transition",
      onTranscribe: transcribe,
      onTranscript,
      playCompletionTransition,
    }),
  );
  await act(() => result.current.start());
  vi.advanceTimersByTime(1500);
  await act(async () => result.current.stop("insert"));
  expect(playCompletionTransition).toHaveBeenCalledOnce();
  expect(onTranscript).not.toHaveBeenCalled();
  await act(async () => finishTransition?.());
  expect(onTranscript).toHaveBeenCalledExactlyOnceWith("Live words", "insert");

  await act(() => result.current.start());
  vi.advanceTimersByTime(1500);
  await act(async () => result.current.stop("insert"));
  const [failed] = result.current.failedRecordings;
  if (!failed) throw new Error("Missing failed recording");
  await act(async () => result.current.retry(failed));
  expect(onTranscript).toHaveBeenLastCalledWith("Retried words", "insert");
  expect(playCompletionTransition).toHaveBeenCalledOnce();
});

it("discards the recording when the user cancels its first transcription", async () => {
  const { result } = renderHook(() =>
    useVoiceInput({
      recordingKey: "thread/cancelled",
      onTranscribe: vi
        .fn()
        .mockRejectedValue(new DOMException("Cancelled", "AbortError")),
      onTranscript: vi.fn(),
    }),
  );
  await act(() => result.current.start());
  vi.advanceTimersByTime(1500);
  await act(async () => result.current.stop("insert"));
  expect(result.current.state).toBe("idle");
  expect(result.current.failedRecordings).toEqual([]);
  expect(appToast.error).not.toHaveBeenCalled();
});

it.each(["", "  \n "])(
  "ends quietly and keeps nothing when the transcript is empty: %j",
  async (transcript) => {
    const onTranscript = vi.fn();
    const playCompletionTransition = vi.fn();
    const { result } = renderHook(() =>
      useVoiceInput({
        recordingKey: "thread/empty",
        onTranscribe: vi.fn().mockResolvedValue(transcript),
        onTranscript,
        playCompletionTransition,
      }),
    );
    await act(() => result.current.start());
    vi.advanceTimersByTime(1500);
    await act(async () => result.current.stop("send"));
    expect(result.current.state).toBe("idle");
    expect(result.current.failedRecordings).toEqual([]);
    expect(onTranscript).not.toHaveBeenCalled();
    expect(playCompletionTransition).not.toHaveBeenCalled();
    expect(appToast.error).not.toHaveBeenCalled();
  },
);

it("clears a failed recording whose retry transcribes to nothing", async () => {
  const transcribe = vi
    .fn()
    .mockRejectedValueOnce(new Error("Upload failed"))
    .mockResolvedValueOnce("");
  const onTranscript = vi.fn();
  const { result } = renderHook(() =>
    useVoiceInput({
      recordingKey: "thread/empty-retry",
      onTranscribe: transcribe,
      onTranscript,
    }),
  );
  await act(() => result.current.start());
  vi.advanceTimersByTime(1500);
  await act(async () => result.current.stop("insert"));
  const [failed] = result.current.failedRecordings;
  if (!failed) throw new Error("Missing failed recording");

  await act(async () => result.current.retry(failed));
  expect(transcribe).toHaveBeenCalledTimes(2);
  expect(result.current.failedRecordings).toEqual([]);
  expect(onTranscript).not.toHaveBeenCalled();
});

it("tells the user where a recording went when it fails after its composer unmounts", async () => {
  let failTranscription: ((error: Error) => void) | undefined;
  const onTranscribe = vi.fn(
    () =>
      new Promise<string>((_resolve, reject) => {
        failTranscription = reject;
      }),
  );
  const options = {
    recordingKey: "thread/failed-after-unmount",
    onTranscribe,
    onTranscript: vi.fn(),
  };
  const { result, unmount } = renderHook(() => useVoiceInput(options));
  await act(() => result.current.start());
  vi.advanceTimersByTime(1500);
  await act(async () => result.current.stop("send"));
  unmount();
  await act(async () => failTranscription?.(new Error("HTTP 500: ASR down")));
  expect(appToast.error).toHaveBeenCalledWith(
    "Couldn't transcribe your recording",
    expect.objectContaining({
      description: "It's saved in its composer so you can retry.",
    }),
  );

  const remounted = renderHook(() => useVoiceInput(options));
  expect(remounted.result.current.failedRecordings).toEqual([
    expect.objectContaining({ delivery: "send", errorMessage: "ASR down" }),
  ]);
});

it("keeps an accepted transcription running after unmount", async () => {
  let finishTranscription: ((text: string) => void) | undefined;
  const transcribe = vi.fn(
    (_args: { file: File; promptContext?: string; signal?: AbortSignal }) =>
      new Promise<string>((resolve) => {
        finishTranscription = resolve;
      }),
  );
  const onTranscript = vi.fn();
  const { result, unmount } = renderHook(() =>
    useVoiceInput({
      recordingKey: null,
      onTranscribe: transcribe,
      onTranscript,
    }),
  );
  await act(() => result.current.start());
  vi.advanceTimersByTime(1500);
  await act(async () => result.current.stop("insert"));
  const signal = transcribe.mock.calls[0]?.[0].signal;
  expect(signal?.aborted).toBe(false);

  unmount();
  expect(signal?.aborted).toBe(false);
  await act(async () => finishTranscription?.(" Spoken words "));
  expect(onTranscript).toHaveBeenCalledWith("Spoken words", "insert");
});

it("surfaces a failed asynchronous transcript submission after unmount", async () => {
  let finishSubmission: (() => void) | undefined;
  const onTranscript = vi.fn(
    () =>
      new Promise<void>((_resolve, reject) => {
        finishSubmission = () => reject(new Error("Submission failed"));
      }),
  );
  const { result, unmount } = renderHook(() =>
    useVoiceInput({
      recordingKey: null,
      onTranscribe: async () => "Spoken words",
      onTranscript,
    }),
  );
  await act(() => result.current.start());
  vi.advanceTimersByTime(1500);
  act(() => {
    result.current.stop("insert");
  });
  await act(async () => {
    await Promise.resolve();
  });
  expect(onTranscript).toHaveBeenCalledWith("Spoken words", "insert");
  unmount();
  await act(async () => {
    finishSubmission?.();
  });
  expect(appToast.error).toHaveBeenCalledWith(
    "Voice input failed",
    expect.objectContaining({ description: "Submission failed" }),
  );
});

it("discards a stopped recording cancelled before the recorder's stop event", async () => {
  vi.stubGlobal("MediaRecorder", DeferredRecorder);
  const onTranscribe = vi.fn();
  const onTranscript = vi.fn();
  const { result } = renderHook(() =>
    useVoiceInput({ recordingKey: null, onTranscribe, onTranscript }),
  );
  await act(() => result.current.start());
  vi.advanceTimersByTime(1500);
  act(() => {
    result.current.stop("insert");
    result.current.cancel();
  });
  await act(async () => DeferredRecorder.current.finish());
  expect(onTranscribe).not.toHaveBeenCalled();
  expect(onTranscript).not.toHaveBeenCalled();
});

it("transcribes an accepted recording when the recorder stops after unmount", async () => {
  vi.stubGlobal("MediaRecorder", DeferredRecorder);
  const onTranscribe = vi.fn().mockResolvedValue("Delayed words");
  const onTranscript = vi.fn();
  const { result, unmount } = renderHook(() =>
    useVoiceInput({ recordingKey: null, onTranscribe, onTranscript }),
  );
  await act(() => result.current.start());
  vi.advanceTimersByTime(1500);
  act(() => result.current.stop("insert"));
  unmount();

  await act(async () => DeferredRecorder.current.finish());
  expect(onTranscribe).toHaveBeenCalledOnce();
  expect(onTranscript).toHaveBeenCalledWith("Delayed words", "insert");
  expect(appToast.error).not.toHaveBeenCalled();
});

it("transcribes a recording into its draft when its composer unmounts mid-recording", async () => {
  vi.stubGlobal("MediaRecorder", DeferredRecorder);
  const onTranscribe = vi.fn().mockResolvedValue("Dictated words");
  const onTranscript = vi.fn();
  const { result, unmount } = renderHook(() =>
    useVoiceInput({
      recordingKey: "thread/unmounted-while-recording",
      onTranscribe,
      onTranscript,
    }),
  );
  await act(() => result.current.start());
  vi.advanceTimersByTime(180_000);
  act(() => {
    DeferredRecorder.current.ondataavailable({
      data: new Blob(["audio before navigation"]),
    });
  });
  unmount();

  await act(async () => DeferredRecorder.current.finish());
  expect(onTranscribe).toHaveBeenCalledOnce();
  expect(await onTranscribe.mock.calls[0]?.[0].file.text()).toBe(
    "audio before navigationrecorded audio",
  );
  expect(onTranscript).toHaveBeenCalledExactlyOnceWith(
    "Dictated words",
    "insert",
  );
  expect(appToast.error).not.toHaveBeenCalled();
});

it("discards a question-field recording when it unmounts before acceptance", async () => {
  vi.stubGlobal("MediaRecorder", DeferredRecorder);
  const onTranscribe = vi.fn();
  const { result, unmount } = renderHook(() =>
    useVoiceInput({ recordingKey: null, onTranscribe, onTranscript: vi.fn() }),
  );
  await act(() => result.current.start());
  vi.advanceTimersByTime(1500);
  unmount();
  await act(async () => DeferredRecorder.current.finish());
  expect(onTranscribe).not.toHaveBeenCalled();
});

it("aborts transcription when the user cancels it", async () => {
  let finishTranscription: ((text: string) => void) | undefined;
  const onTranscribe = vi.fn(
    (_args: { file: File; promptContext?: string; signal?: AbortSignal }) =>
      new Promise<string>((resolve) => {
        finishTranscription = resolve;
      }),
  );
  const onTranscript = vi.fn();
  const { result } = renderHook(() =>
    useVoiceInput({ recordingKey: null, onTranscribe, onTranscript }),
  );
  await act(() => result.current.start());
  vi.advanceTimersByTime(1500);
  await act(async () => result.current.stop("insert"));
  const signal = onTranscribe.mock.calls[0]?.[0].signal;
  act(() => result.current.cancel());
  expect(signal?.aborted).toBe(true);
  await act(async () => finishTranscription?.("Cancelled words"));
  expect(onTranscript).not.toHaveBeenCalled();
});

it("warns when microphone access fails and clears the warning after a successful retry", async () => {
  vi.mocked(navigator.mediaDevices.getUserMedia).mockRejectedValueOnce(
    new DOMException("Unavailable", "NotReadableError"),
  );
  const { result } = renderHook(() =>
    useVoiceInput({
      recordingKey: null,
      onTranscribe: vi.fn(),
      onTranscript: vi.fn(),
    }),
  );
  await act(() => result.current.start());
  expect(result.current.microphoneWarning).toBe(
    "Microphone is unavailable or already in use",
  );
  await act(() => result.current.start());
  expect(result.current.state).toBe("recording");
  expect(result.current.microphoneWarning).toBeNull();
});

it("tracks interrupted audio and retains a disconnect warning after recording stops", async () => {
  const track = Object.assign(new EventTarget(), {
    muted: false,
    readyState: "live",
    stop: vi.fn(),
  });
  vi.mocked(navigator.mediaDevices.getUserMedia).mockResolvedValue({
    getTracks: () => [track],
    getAudioTracks: () => [track],
  } as unknown as MediaStream);
  const { result } = renderHook(() =>
    useVoiceInput({
      recordingKey: null,
      onTranscribe: vi.fn().mockResolvedValue("hello"),
      onTranscript: vi.fn(),
    }),
  );
  await act(() => result.current.start());
  act(() => {
    track.muted = true;
    track.dispatchEvent(new Event("mute"));
  });
  expect(result.current.microphoneWarning).toContain("not providing audio");
  act(() => {
    track.muted = false;
    track.dispatchEvent(new Event("unmute"));
  });
  expect(result.current.microphoneWarning).toBeNull();
  act(() => {
    track.readyState = "ended";
    track.dispatchEvent(new Event("ended"));
  });
  vi.advanceTimersByTime(1500);
  await act(async () => result.current.stop("insert"));
  expect(result.current.microphoneWarning).toContain(
    "disconnected during recording",
  );
});

it("does not block recording for a missing preference when fallback devices exist", async () => {
  vi.mocked(useAudioInputDevicePreferenceValue).mockReturnValue("built-in");
  const enumerateDevices = vi
    .fn()
    .mockResolvedValue([{ kind: "audioinput", deviceId: "masked", label: "" }]);
  const mediaDevices = Object.assign(new EventTarget(), {
    enumerateDevices,
    getUserMedia: vi.fn(),
  });
  vi.stubGlobal("navigator", { mediaDevices });
  const { result } = renderHook(() =>
    useVoiceInput({
      recordingKey: null,
      onTranscribe: vi.fn(),
      onTranscript: vi.fn(),
    }),
  );
  await act(async () => {});
  expect(result.current.microphoneWarning).toBeNull();
  enumerateDevices.mockResolvedValue([
    { kind: "audioinput", deviceId: "external", label: "Display microphone" },
  ]);
  await act(async () => mediaDevices.dispatchEvent(new Event("devicechange")));
  expect(result.current.microphoneWarning).toBeNull();
  enumerateDevices.mockResolvedValue([
    { kind: "audioinput", deviceId: "built-in", label: "Built-in microphone" },
  ]);
  await act(async () => window.dispatchEvent(new Event("focus")));
  expect(result.current.microphoneWarning).toBeNull();
  enumerateDevices.mockResolvedValue([]);
  await act(async () => mediaDevices.dispatchEvent(new Event("devicechange")));
  expect(result.current.microphoneWarning).not.toBeNull();
});

function installAudioContext() {
  const audio = { amplitude: 0, closed: vi.fn() };
  class TestAudioContext {
    state = "running";
    resume = async () => {};
    close = async () => {
      audio.closed();
    };
    createMediaStreamSource = () => ({ connect: vi.fn(), disconnect: vi.fn() });
    createMediaStreamDestination = () => ({
      stream: { getTracks: () => [{ stop: vi.fn() }] },
    });
    createAnalyser = () => ({
      fftSize: 2048,
      disconnect: vi.fn(),
      getFloatTimeDomainData: (samples: Float32Array) =>
        samples.fill(audio.amplitude),
    });
  }
  vi.stubGlobal("AudioContext", TestAudioContext);
  return audio;
}

it("warns about sustained silence without stopping and clears the warning as soon as sound returns", async () => {
  const audio = installAudioContext();
  const { result } = renderHook(() =>
    useVoiceInput({
      recordingKey: null,
      onTranscribe: vi.fn(),
      onTranscript: vi.fn(),
    }),
  );
  await act(() => result.current.start());
  act(() => {
    vi.advanceTimersByTime(4900);
  });
  expect(result.current.microphoneWarning).toBeNull();
  act(() => {
    vi.advanceTimersByTime(200);
  });
  expect(result.current.microphoneWarning).toContain("No audio detected");
  expect(result.current.state).toBe("recording");
  audio.amplitude = 0.02;
  act(() => {
    vi.advanceTimersByTime(100);
  });
  expect(result.current.microphoneWarning).toBeNull();
});

it("keeps the same recorder and captured audio when a microphone disconnects, and releases a late replacement after stop", async () => {
  installAudioContext();
  const firstTrack = Object.assign(new EventTarget(), {
    muted: false,
    readyState: "live",
    stop: vi.fn(),
  });
  const secondTrack = Object.assign(new EventTarget(), {
    muted: false,
    readyState: "live",
    stop: vi.fn(),
  });
  const first = {
    getTracks: () => [firstTrack],
    getAudioTracks: () => [firstTrack],
  };
  const second = {
    getTracks: () => [secondTrack],
    getAudioTracks: () => [secondTrack],
  };
  const recorders: Recorder[] = [];
  class CountingRecorder extends Recorder {
    constructor() {
      super();
      recorders.push(this);
    }
  }
  vi.stubGlobal("MediaRecorder", CountingRecorder);
  const capture = vi
    .fn()
    .mockResolvedValueOnce(first)
    .mockResolvedValueOnce(second);
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: capture } });
  const transcribe = vi.fn().mockResolvedValue("Kept my dictation");
  const { result } = renderHook(() =>
    useVoiceInput({
      recordingKey: null,
      onTranscribe: transcribe,
      onTranscript: vi.fn(),
    }),
  );
  await act(() => result.current.start());
  await act(async () => {
    firstTrack.readyState = "ended";
    firstTrack.dispatchEvent(new Event("ended"));
  });
  expect(result.current.stream).toBe(second);
  expect(result.current.state).toBe("recording");
  expect(recorders).toHaveLength(1);
  expect(firstTrack.stop).toHaveBeenCalledOnce();
  let finish: (stream: object) => void = () => {};
  capture.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  await act(async () => {
    secondTrack.readyState = "ended";
    secondTrack.dispatchEvent(new Event("ended"));
  });
  act(() => {
    vi.advanceTimersByTime(1500);
  });
  await act(async () => result.current.stop("insert"));
  const lateStop = vi.fn();
  await act(async () => finish({ getTracks: () => [{ stop: lateStop }] }));
  expect(lateStop).toHaveBeenCalledOnce();
  expect(transcribe).toHaveBeenCalledOnce();
  expect(result.current.stream).toBeNull();
});

const readyVoiceServices: SystemAiServicesResponse = {
  selections: {
    "thread-title": { mode: "automatic" },
    "commit-message": { mode: "automatic" },
    voice: { mode: "automatic" },
  },
  services: [
    {
      id: "whisper",
      displayName: "Whisper (this Mac)",
      pluginId: "dictation",
      tasks: ["voice"],
      automaticRank: 0,
      status: { ready: true },
    },
  ],
};

function blockedVoiceServices(
  pluginId: string,
  message: string,
): SystemAiServicesResponse {
  return {
    ...readyVoiceServices,
    services: [
      {
        ...readyVoiceServices.services[0]!,
        pluginId,
        status: { ready: false, message },
      },
    ],
  };
}

function renderVoiceInputWithServices(
  options: Parameters<typeof useVoiceInput>[0],
  cached: SystemAiServicesResponse | undefined,
) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  if (cached !== undefined) {
    queryClient.setQueryData(["systemAiServices"], cached);
  }
  const fetchQuery = vi.spyOn(queryClient, "fetchQuery");
  const rendered = renderHook(() => useVoiceInput(options), {
    wrapper: ({ children }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    ),
  });
  return { ...rendered, fetchQuery };
}

it("records from cached readiness without refetching the voice services", async () => {
  aiServicesQueryFn.mockReset();
  const getUserMedia = vi.mocked(navigator.mediaDevices.getUserMedia);
  const { result, fetchQuery } = renderVoiceInputWithServices(
    {
      recordingKey: "thread/cached-ready",
      onTranscribe: vi.fn(),
      onTranscript: vi.fn(),
    },
    readyVoiceServices,
  );

  await act(() => result.current.start());

  expect(result.current.state).toBe("recording");
  expect(getUserMedia).toHaveBeenCalledOnce();
  expect(fetchQuery).not.toHaveBeenCalled();
  expect(openVoiceSetupPrompt).not.toHaveBeenCalled();
});

it("asks for the microphone in the same turn as the press when readiness is cached", async () => {
  aiServicesQueryFn.mockReset();
  const getUserMedia = vi.mocked(navigator.mediaDevices.getUserMedia);
  const { result } = renderVoiceInputWithServices(
    {
      recordingKey: "thread/cached-ready-sync",
      onTranscribe: vi.fn(),
      onTranscript: vi.fn(),
    },
    readyVoiceServices,
  );

  const started = result.current.start();
  expect(getUserMedia).toHaveBeenCalledOnce();
  await act(async () => {
    await started;
  });

  expect(result.current.state).toBe("recording");
});

it("never opens the microphone when it unmounts during the readiness check", async () => {
  aiServicesQueryFn.mockReset();
  let finish: (view: SystemAiServicesResponse) => void = () => {};
  aiServicesQueryFn.mockReturnValue(
    new Promise<SystemAiServicesResponse>((resolve) => {
      finish = resolve;
    }),
  );
  const getUserMedia = vi.mocked(navigator.mediaDevices.getUserMedia);
  const { result, unmount } = renderVoiceInputWithServices(
    {
      recordingKey: "thread/unmounted-while-checking",
      onTranscribe: vi.fn(),
      onTranscript: vi.fn(),
    },
    blockedVoiceServices("bb--provider-claude-code", "Sign in to Claude Code"),
  );

  const started = result.current.start();
  expect(getUserMedia).not.toHaveBeenCalled();
  unmount();
  await act(async () => {
    finish(readyVoiceServices);
    await started;
  });

  expect(getUserMedia).not.toHaveBeenCalled();
  expect(openVoiceSetupPrompt).not.toHaveBeenCalled();
});

it("stays blocked when the readiness refetch fails behind blocked cached data", async () => {
  aiServicesQueryFn.mockReset();
  aiServicesQueryFn.mockRejectedValue(new Error("offline"));
  const getUserMedia = vi.mocked(navigator.mediaDevices.getUserMedia);
  const { result } = renderVoiceInputWithServices(
    {
      recordingKey: "thread/refetch-failed",
      onTranscribe: vi.fn(),
      onTranscript: vi.fn(),
    },
    blockedVoiceServices("bb--provider-claude-code", "Sign in to Claude Code"),
  );

  await act(() => result.current.start());

  expect(aiServicesQueryFn).toHaveBeenCalledOnce();
  expect(getUserMedia).not.toHaveBeenCalled();
  expect(result.current.state).toBe("idle");
  expect(openVoiceSetupPrompt).toHaveBeenCalledWith(
    {
      pluginId: "bb--provider-claude-code",
      message: "Sign in to Claude Code",
    },
    null,
  );
  expect(requestDictationStatus).not.toHaveBeenCalled();
});

it("records when the dictation plugin reports ready despite a stale blocked view", async () => {
  aiServicesQueryFn.mockReset();
  aiServicesQueryFn.mockResolvedValue(
    blockedVoiceServices("dictation", "Download the dictation models"),
  );
  vi.mocked(requestDictationStatus).mockResolvedValue({
    state: "ready",
    message: "On-device dictation is ready.",
  });
  const getUserMedia = vi.mocked(navigator.mediaDevices.getUserMedia);
  const { result } = renderVoiceInputWithServices(
    {
      recordingKey: "thread/stale-dictation-view",
      onTranscribe: vi.fn(),
      onTranscript: vi.fn(),
    },
    blockedVoiceServices("dictation", "Download the dictation models"),
  );

  await act(() => result.current.start());

  expect(result.current.state).toBe("recording");
  expect(getUserMedia).toHaveBeenCalledOnce();
  expect(invalidateAiServices).toHaveBeenCalledWith({
    queryClient: expect.anything(),
  });
  expect(openVoiceSetupPrompt).not.toHaveBeenCalled();
});

it("does not ask for the microphone when the blocking service is not ready", async () => {
  aiServicesQueryFn.mockReset();
  aiServicesQueryFn.mockResolvedValue(
    blockedVoiceServices("dictation", "Download the dictation models"),
  );
  const getUserMedia = vi.mocked(navigator.mediaDevices.getUserMedia);
  const { result } = renderVoiceInputWithServices(
    {
      recordingKey: "thread/dictation-not-ready",
      onTranscribe: vi.fn(),
      onTranscript: vi.fn(),
    },
    blockedVoiceServices("dictation", "Download the dictation models"),
  );

  await act(() => result.current.start());

  expect(getUserMedia).not.toHaveBeenCalled();
  expect(result.current.state).toBe("idle");
  expect(aiServicesQueryFn).toHaveBeenCalledOnce();
  expect(openVoiceSetupPrompt).toHaveBeenCalledWith(
    {
      pluginId: "dictation",
      message: "Download the dictation models",
    },
    null,
  );
});

it("records when the refetched voice services became ready", async () => {
  aiServicesQueryFn.mockReset();
  aiServicesQueryFn.mockResolvedValue(readyVoiceServices);
  const getUserMedia = vi.mocked(navigator.mediaDevices.getUserMedia);
  const { result } = renderVoiceInputWithServices(
    {
      recordingKey: "thread/refetched-ready",
      onTranscribe: vi.fn(),
      onTranscript: vi.fn(),
    },
    blockedVoiceServices("dictation", "Download the dictation models"),
  );

  await act(() => result.current.start());

  expect(aiServicesQueryFn).toHaveBeenCalledOnce();
  expect(result.current.state).toBe("recording");
  expect(getUserMedia).toHaveBeenCalledOnce();
  expect(openVoiceSetupPrompt).not.toHaveBeenCalled();
});

it("keeps the first attempt's anchor when the microphone is pressed again while readiness is pending", async () => {
  aiServicesQueryFn.mockReset();
  const blocked = blockedVoiceServices(
    "dictation",
    "Download the dictation models",
  );
  let finish: (view: SystemAiServicesResponse) => void = () => {};
  aiServicesQueryFn.mockReturnValue(
    new Promise<SystemAiServicesResponse>((resolve) => {
      finish = resolve;
    }),
  );
  const { result } = renderVoiceInputWithServices(
    {
      recordingKey: "thread/anchor-during-pending-readiness",
      onTranscribe: vi.fn(),
      onTranscript: vi.fn(),
    },
    blocked,
  );
  const firstMic = trackableMic();
  const secondMic = trackableMic();

  noteVoiceSetupStartAnchor(firstMic);
  const started = result.current.start();
  noteVoiceSetupStartAnchor(secondMic);
  act(() => {
    void result.current.start();
  });
  await act(async () => {
    finish(blocked);
    await started;
  });

  expect(openVoiceSetupPrompt).toHaveBeenCalledTimes(1);
  expect(openVoiceSetupPrompt).toHaveBeenCalledWith(
    {
      pluginId: "dictation",
      message: "Download the dictation models",
    },
    firstMic,
  );
});

it("does not let a keyboard start inherit the previous click's anchor", async () => {
  aiServicesQueryFn.mockReset();
  aiServicesQueryFn.mockResolvedValue(
    blockedVoiceServices("dictation", "Download the dictation models"),
  );
  const { result } = renderVoiceInputWithServices(
    {
      recordingKey: "thread/keyboard-start-anchor",
      onTranscribe: vi.fn(),
      onTranscript: vi.fn(),
    },
    blockedVoiceServices("dictation", "Download the dictation models"),
  );
  const mic = trackableMic();

  noteVoiceSetupStartAnchor(mic);
  await act(() => result.current.start());
  await act(() => result.current.start());

  expect(openVoiceSetupPrompt).toHaveBeenNthCalledWith(
    1,
    {
      pluginId: "dictation",
      message: "Download the dictation models",
    },
    mic,
  );
  expect(openVoiceSetupPrompt).toHaveBeenNthCalledWith(
    2,
    {
      pluginId: "dictation",
      message: "Download the dictation models",
    },
    null,
  );
  expect(takeVoiceSetupStartAnchor()).toBeNull();
});

it("points the prompt at any other blocking service", async () => {
  aiServicesQueryFn.mockReset();
  aiServicesQueryFn.mockResolvedValue(
    blockedVoiceServices("bb--provider-claude-code", "Sign in to Claude Code"),
  );
  const getUserMedia = vi.mocked(navigator.mediaDevices.getUserMedia);
  const { result } = renderVoiceInputWithServices(
    {
      recordingKey: "thread/provider-not-ready",
      onTranscribe: vi.fn(),
      onTranscript: vi.fn(),
    },
    blockedVoiceServices("bb--provider-claude-code", "Sign in to Claude Code"),
  );

  await act(() => result.current.start());

  expect(getUserMedia).not.toHaveBeenCalled();
  expect(openVoiceSetupPrompt).toHaveBeenCalledWith(
    {
      pluginId: "bb--provider-claude-code",
      message: "Sign in to Claude Code",
    },
    null,
  );
});
