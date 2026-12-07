import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { parseWav } from "./wav.js";

const RUNTIME_SERVER = path.resolve(
  import.meta.dirname,
  "..",
  "..",
  ".bundled-runtime",
  "dist",
  "server.js",
);
const FIXTURE_DIR = path.join(import.meta.dirname, "__fixtures__");

interface BundledDecodedRecording {
  wavPath: string;
  durationMs: number;
  remove: () => Promise<void>;
}

interface BundledServerModule {
  decodeRecordingToWav?: (
    recording: File,
    options?: { signal?: AbortSignal; tempDir?: string },
  ) => Promise<BundledDecodedRecording>;
}

describe("bundled runtime", () => {
  it("decodes a WebM recording from the prepared .bundled-runtime bundle", async () => {
    expect(
      (await stat(RUNTIME_SERVER)).isFile(),
      `run pnpm exec turbo run prepare:bundled --filter=bb-plugin-dictation to create ${RUNTIME_SERVER}`,
    ).toBe(true);
    const bundled = (await import(
      pathToFileURL(RUNTIME_SERVER).href
    )) as BundledServerModule;
    const decode = bundled.decodeRecordingToWav;
    if (decode === undefined) {
      throw new Error(
        "the bundled server does not expose decodeRecordingToWav",
      );
    }
    const recording = new File(
      [await readFile(path.join(FIXTURE_DIR, "media-recorder.webm"))],
      "recording.webm",
    );
    const decoded = await decode(recording);
    try {
      const info = parseWav(await readFile(decoded.wavPath));
      expect(info.channels).toBe(1);
      expect(info.sampleRate).toBe(48_000);
      expect(Math.abs(decoded.durationMs - 3_000)).toBeLessThanOrEqual(50);
    } finally {
      await decoded.remove();
    }
  });
});
