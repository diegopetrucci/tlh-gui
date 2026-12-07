import type { ChildProcess } from "node:child_process";
import { experimental_execHostFileCallback as execFile } from "@get-bb/plugin-sdk/process";

export const WHISPER_TERMINATE_GRACE_MS = 2000;
export const WHISPER_RUN_FAILED_MESSAGE =
  "On-device dictation's helper failed to transcribe this recording.";

const WHISPER_MAX_OUTPUT_BYTES = 4 * 1024 * 1024;

export interface WhisperCliArgsInput {
  readonly modelPath: string;
  readonly vadModelPath: string;
  readonly wavPath: string;
  readonly outputBase: string;
  readonly prompt: string | null;
}

export interface WhisperCliRunOptions {
  readonly binaryPath: string;
  readonly args: readonly string[];
  readonly signal: AbortSignal;
  readonly terminateGraceMs?: number;
}

export class WhisperRunError extends Error {
  constructor(message: string = WHISPER_RUN_FAILED_MESSAGE) {
    super(message);
    this.name = "WhisperRunError";
  }
}

interface ChildExit {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
}

export function whisperCliArgs(input: WhisperCliArgsInput): string[] {
  return [
    "-m",
    input.modelPath,
    "-f",
    input.wavPath,
    "-l",
    "en",
    "--vad",
    "-vm",
    input.vadModelPath,
    ...(input.prompt === null ? [] : ["--prompt", input.prompt]),
    "-oj",
    "-of",
    input.outputBase,
    "-np",
  ];
}

function waitForExit(child: ChildProcess): Promise<ChildExit> {
  return new Promise<ChildExit>((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code, signal) => resolve({ code, signal }));
  });
}

export async function runWhisperCli(
  options: WhisperCliRunOptions,
): Promise<void> {
  const { signal } = options;
  signal.throwIfAborted();
  const child = execFile(
    options.binaryPath,
    [...options.args],
    { encoding: "utf8", maxBuffer: WHISPER_MAX_OUTPUT_BYTES },
    () => {},
  );
  let killTimer: ReturnType<typeof setTimeout> | null = null;
  const terminate = (): void => {
    child.kill("SIGTERM");
    killTimer = setTimeout(() => {
      child.kill("SIGKILL");
    }, options.terminateGraceMs ?? WHISPER_TERMINATE_GRACE_MS);
  };
  signal.addEventListener("abort", terminate, { once: true });
  if (signal.aborted) terminate();
  try {
    const exit = await waitForExit(child).catch(() => {
      signal.throwIfAborted();
      throw new WhisperRunError();
    });
    signal.throwIfAborted();
    if (exit.code !== 0) throw new WhisperRunError();
  } finally {
    signal.removeEventListener("abort", terminate);
    if (killTimer !== null) clearTimeout(killTimer);
  }
}
