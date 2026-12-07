import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { convertRecordingWithAfconvert } from "./afconvert.js";

const tempDirs: string[] = [];

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "dictation-afconvert-"));
  tempDirs.push(dir);
  return dir;
}

async function rejection(call: () => Promise<void>): Promise<string> {
  try {
    await call();
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error("expected the conversion to fail");
}

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

describe("convertRecordingWithAfconvert", () => {
  it.skipIf(process.platform !== "darwin")(
    "reports a fixed diagnostic without quoting the uploaded bytes",
    async () => {
      const dir = await tempDir();
      const inputPath = path.join(dir, "recording.m4a");
      await writeFile(inputPath, "SENTINEL-UPLOADED-BYTES", { mode: 0o600 });
      const message = await rejection(() =>
        convertRecordingWithAfconvert({
          inputPath,
          outputPath: path.join(dir, "recording.wav"),
          signal: new AbortController().signal,
        }),
      );
      expect(message).toBe("Recording could not be converted.");
      expect(message).not.toContain("SENTINEL");
    },
  );
});
