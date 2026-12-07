import { spawn } from "node:child_process";
import { RecordingDecodeError } from "./limits.js";

export const AFCONVERT_PATH = "/usr/bin/afconvert";

export const AFCONVERT_OUTPUT_SAMPLE_RATE = 16_000;
export const AFCONVERT_OUTPUT_CHANNELS = 1;
export const AFCONVERT_OUTPUT_BITS_PER_SAMPLE = 16;

const AFCONVERT_ARGS = [
  "-f",
  "WAVE",
  "-d",
  `LEI${String(AFCONVERT_OUTPUT_BITS_PER_SAMPLE)}@${String(AFCONVERT_OUTPUT_SAMPLE_RATE)}`,
  "-c",
  String(AFCONVERT_OUTPUT_CHANNELS),
] as const;

const CONVERSION_FAILED_MESSAGE = "Recording could not be converted.";

export async function convertRecordingWithAfconvert(args: {
  inputPath: string;
  outputPath: string;
  signal: AbortSignal;
}): Promise<void> {
  args.signal.throwIfAborted();
  const child = spawn(
    AFCONVERT_PATH,
    [...AFCONVERT_ARGS, args.inputPath, args.outputPath],
    { stdio: ["ignore", "ignore", "ignore"] },
  );
  const killOnAbort = () => {
    child.kill("SIGKILL");
  };
  args.signal.addEventListener("abort", killOnAbort, { once: true });
  try {
    const exitCode = await new Promise<number | null>((resolve, reject) => {
      child.once("error", reject);
      child.once("close", resolve);
    });
    args.signal.throwIfAborted();
    if (exitCode !== 0) {
      throw new RecordingDecodeError(CONVERSION_FAILED_MESSAGE);
    }
  } finally {
    args.signal.removeEventListener("abort", killOnAbort);
  }
}
