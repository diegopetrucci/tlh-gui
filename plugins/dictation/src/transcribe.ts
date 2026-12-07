import { chmod, mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { PluginAiTranscribeOptions } from "@get-bb/plugin-sdk";
import {
  decodeRecordingToWav,
  type DecodedRecording,
  type DecodeRecordingOptions,
} from "./audio/decode.js";
import type {
  DictationModelStore,
  DictationTranscriptionFiles,
} from "./model-store.js";
import { buildWhisperPrompt } from "./prompt.js";
import { HELPER_MISSING_MESSAGE, NOT_DOWNLOADED_MESSAGE } from "./status.js";
import { createTranscriptionQueue } from "./transcription-queue.js";
import { findWhisperCli } from "./whisper-cli.js";
import { transcriptFromWhisperOutput } from "./whisper-output.js";
import {
  runWhisperCli,
  whisperCliArgs,
  type WhisperCliRunOptions,
} from "./whisper-runner.js";

const OUTPUT_DIR_PREFIX = "dictation-whisper-";
const OUTPUT_FILE_BASE = "result";
export const TRANSCRIPTION_FAILED_MESSAGE =
  "On-device dictation could not transcribe this recording.";

const PRIVATE_DIR_MODE = 0o700;

export interface TranscriberDependencies {
  readonly store: Pick<DictationModelStore, "status" | "transcriptionFiles">;
  readonly vocabulary: () => Promise<readonly string[]>;
  readonly findHelper?: (() => Promise<string | null>) | undefined;
  readonly decode?:
    | ((
        recording: File,
        options?: DecodeRecordingOptions,
      ) => Promise<DecodedRecording>)
    | undefined;
  readonly runWhisper?:
    | ((options: WhisperCliRunOptions) => Promise<void>)
    | undefined;
  readonly tempDir?: string | undefined;
}

export type Transcriber = (
  recording: File,
  options: PluginAiTranscribeOptions,
) => Promise<string>;

interface RecordingTranscription {
  readonly recording: File;
  readonly signal: AbortSignal;
  readonly files: DictationTranscriptionFiles;
  readonly binaryPath: string;
  readonly prompt: string | null;
}

interface WavTranscription extends RecordingTranscription {
  readonly wavPath: string;
}

async function readTranscript(outputBase: string): Promise<string> {
  let raw: string;
  try {
    raw = await readFile(`${outputBase}.json`, "utf8");
  } catch {
    throw new Error(TRANSCRIPTION_FAILED_MESSAGE);
  }
  return transcriptFromWhisperOutput(raw);
}

export function createTranscriber(deps: TranscriberDependencies): Transcriber {
  const queue = createTranscriptionQueue();
  const findHelper = deps.findHelper ?? (() => findWhisperCli());
  const decode = deps.decode ?? decodeRecordingToWav;
  const runWhisper = deps.runWhisper ?? runWhisperCli;
  const tempBase = deps.tempDir ?? os.tmpdir();

  async function unavailableMessage(): Promise<string> {
    const status = await deps.store.status();
    return status.state === "ready" ? NOT_DOWNLOADED_MESSAGE : status.message;
  }

  async function runOnWav(args: WavTranscription): Promise<string> {
    const outputDir = await mkdtemp(path.join(tempBase, OUTPUT_DIR_PREFIX));
    try {
      await chmod(outputDir, PRIVATE_DIR_MODE);
      const outputBase = path.join(outputDir, OUTPUT_FILE_BASE);
      await runWhisper({
        binaryPath: args.binaryPath,
        args: whisperCliArgs({
          modelPath: args.files.whisperModelPath,
          vadModelPath: args.files.vadModelPath,
          wavPath: args.wavPath,
          outputBase,
          prompt: args.prompt,
        }),
        signal: args.signal,
      });
      return await readTranscript(outputBase);
    } finally {
      await rm(outputDir, { recursive: true, force: true });
    }
  }

  async function transcribeRecording(
    args: RecordingTranscription,
  ): Promise<string> {
    const decoded = await decode(args.recording, {
      signal: args.signal,
      tempDir: deps.tempDir,
    });
    try {
      args.signal.throwIfAborted();
      return await runOnWav({ ...args, wavPath: decoded.wavPath });
    } finally {
      await decoded.remove();
    }
  }

  return async function transcribe(recording, options) {
    const { signal } = options;
    signal.throwIfAborted();
    const files = await deps.store.transcriptionFiles();
    if (files === null) throw new Error(await unavailableMessage());
    const binaryPath = await findHelper();
    if (binaryPath === null) throw new Error(HELPER_MISSING_MESSAGE);
    const prompt = buildWhisperPrompt({
      vocabulary: await deps.vocabulary(),
      hint: options.hint,
    });
    return queue.run(
      () =>
        transcribeRecording({ recording, signal, files, binaryPath, prompt }),
      signal,
    );
  };
}
