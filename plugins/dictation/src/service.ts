import type { BbPluginApi, PluginAiServiceStatus } from "@get-bb/plugin-sdk";
import type { DictationModelStore } from "./model-store.js";
import { createTranscriber, type Transcriber } from "./transcribe.js";

export const WHISPER_SERVICE_ID = "whisper";
export const WHISPER_DISPLAY_NAME = "Whisper (this Mac)";

export interface WhisperServiceDependencies {
  readonly store: Pick<DictationModelStore, "status" | "transcriptionFiles">;
  readonly vocabulary: () => Promise<readonly string[]>;
  readonly transcribe?: Transcriber | undefined;
}

export function registerWhisperAiService(
  bb: BbPluginApi,
  dependencies: WhisperServiceDependencies,
): void {
  const transcribe =
    dependencies.transcribe ??
    createTranscriber({
      store: dependencies.store,
      vocabulary: dependencies.vocabulary,
    });

  bb.experimental_aiServices.register({
    id: WHISPER_SERVICE_ID,
    displayName: WHISPER_DISPLAY_NAME,
    transcribe,
    async status(): Promise<PluginAiServiceStatus> {
      const status = await dependencies.store.status();
      if (status.state === "ready") return { ready: true };
      return { ready: false, message: status.message };
    },
  });
}
