import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { decodeRecordingToWav } from "./decode.js";
import {
  MAX_RECORDING_BYTES,
  MAX_RECORDING_DURATION_MS,
  RecordingDecodeError,
} from "./limits.js";
import { parseWav } from "./wav.js";

const afconvert = vi.hoisted(() => ({ calls: 0 }));

vi.mock("./afconvert.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./afconvert.js")>();
  return {
    ...actual,
    convertRecordingWithAfconvert: async (
      args: Parameters<typeof actual.convertRecordingWithAfconvert>[0],
    ) => {
      afconvert.calls += 1;
      return actual.convertRecordingWithAfconvert(args);
    },
  };
});

const FIXTURE_DIR = path.join(import.meta.dirname, "__fixtures__");
const DURATION_TOLERANCE_MS = 50;
const TEST_TIMEOUT_MS = 30_000;
const tempBases: string[] = [];

async function fixtureFile(name: string): Promise<File> {
  return new File([await readFile(path.join(FIXTURE_DIR, name))], name);
}

async function tempBase(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "dictation-test-"));
  tempBases.push(dir);
  return dir;
}

async function wavInfo(wavPath: string) {
  return parseWav(await readFile(wavPath));
}

async function decodeRejection(
  recording: File,
  options: { tempDir?: string } = {},
): Promise<string> {
  try {
    await decodeRecordingToWav(recording, options);
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error("expected the recording to be rejected");
}

function buildWav(args: {
  formatTag: number;
  channels: number;
  sampleRate: number;
  bitsPerSample: number;
  dataByteLength: number;
  byteRate?: number;
}): File {
  const bytes = new Uint8Array(44 + args.dataByteLength);
  const view = new DataView(bytes.buffer);
  const byteRate =
    args.byteRate ?? (args.sampleRate * args.channels * args.bitsPerSample) / 8;
  bytes.set(new TextEncoder().encode("RIFF"), 0);
  view.setUint32(4, 36 + args.dataByteLength, true);
  bytes.set(new TextEncoder().encode("WAVEfmt "), 8);
  view.setUint32(16, 16, true);
  view.setUint16(20, args.formatTag, true);
  view.setUint16(22, args.channels, true);
  view.setUint32(24, args.sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, (args.channels * args.bitsPerSample) / 8, true);
  view.setUint16(34, args.bitsPerSample, true);
  bytes.set(new TextEncoder().encode("data"), 36);
  view.setUint32(40, args.dataByteLength, true);
  return new File([bytes], "recording.wav");
}

afterEach(async () => {
  await Promise.all(
    tempBases.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

describe("decodeRecordingToWav", { timeout: TEST_TIMEOUT_MS }, () => {
  it("decodes a Chromium MediaRecorder WebM recording spanning several timeslices", async () => {
    const decoded = await decodeRecordingToWav(
      await fixtureFile("media-recorder.webm"),
    );
    try {
      const info = await wavInfo(decoded.wavPath);
      expect(info.channels).toBe(1);
      expect(info.sampleRate).toBe(48_000);
      expect(info.durationMs).toBeCloseTo(decoded.durationMs, 3);
      expect(Math.abs(info.durationMs - 3_000)).toBeLessThanOrEqual(
        DURATION_TOLERANCE_MS,
      );
    } finally {
      await decoded.remove();
    }
  });

  it("decodes an ffmpeg WebM/Opus recording with the OpusHead pre-skip honoured", async () => {
    const decoded = await decodeRecordingToWav(
      await fixtureFile("speech.webm"),
    );
    try {
      const info = await wavInfo(decoded.wavPath);
      expect(info.channels).toBe(1);
      expect(info.sampleRate).toBe(48_000);
      expect(Math.abs(info.durationMs - 3_871)).toBeLessThanOrEqual(
        DURATION_TOLERANCE_MS,
      );
    } finally {
      await decoded.remove();
    }
  });

  it.skipIf(process.platform !== "darwin")(
    "decodes a Safari-style fragmented MP4/AAC recording",
    async () => {
      const conversionsBefore = afconvert.calls;
      const decoded = await decodeRecordingToWav(
        await fixtureFile("speech-frag.mp4"),
      );
      try {
        expect(afconvert.calls).toBe(conversionsBefore + 1);
        const info = await wavInfo(decoded.wavPath);
        expect(info.channels).toBe(1);
        expect(info.sampleRate).toBe(16_000);
        expect(Math.abs(info.durationMs - 3_886)).toBeLessThanOrEqual(
          DURATION_TOLERANCE_MS,
        );
      } finally {
        await decoded.remove();
      }
    },
  );

  it("passes a WAV recording through unchanged", async () => {
    const file = await fixtureFile("speech.wav");
    const decoded = await decodeRecordingToWav(file);
    try {
      const info = await wavInfo(decoded.wavPath);
      expect(info.sampleRate).toBe(16_000);
      expect(Math.abs(info.durationMs - 3_863)).toBeLessThanOrEqual(
        DURATION_TOLERANCE_MS,
      );
      expect(new Uint8Array(await readFile(decoded.wavPath))).toEqual(
        new Uint8Array(await file.arrayBuffer()),
      );
    } finally {
      await decoded.remove();
    }
  });

  it("decodes a silent WebM recording into silent PCM", async () => {
    const decoded = await decodeRecordingToWav(
      await fixtureFile("silence.webm"),
    );
    try {
      const info = await wavInfo(decoded.wavPath);
      expect(Math.abs(info.durationMs - 2_008)).toBeLessThanOrEqual(
        DURATION_TOLERANCE_MS,
      );
      const bytes = new Uint8Array(await readFile(decoded.wavPath));
      expect(bytes.subarray(44).every((byte) => byte === 0)).toBe(true);
    } finally {
      await decoded.remove();
    }
  });

  it("rejects an Ogg recording with an unsupported format error", async () => {
    await expect(
      decodeRecordingToWav(await fixtureFile("speech.ogg")),
    ).rejects.toThrow(/Unsupported recording format: Ogg/);
  });

  it("rejects a truncated WebM recording", async () => {
    const rejection = decodeRecordingToWav(await fixtureFile("truncated.webm"));
    await expect(rejection).rejects.toBeInstanceOf(RecordingDecodeError);
    await expect(rejection).rejects.toThrow(/incomplete or corrupt/);
  });

  it.skipIf(process.platform !== "darwin")(
    "reports a fixed MP4 diagnostic without quoting the uploaded header bytes",
    async () => {
      const base = await tempBase();
      const marker = "SENTINEL-UPLOADED-HEADER";
      const bytes = new Uint8Array(12 + marker.length);
      new DataView(bytes.buffer).setUint32(0, bytes.length);
      bytes.set(new TextEncoder().encode("ftyp"), 4);
      bytes.set(new TextEncoder().encode(marker), 12);

      const message = await decodeRejection(
        new File([bytes], "recording.mp4"),
        { tempDir: base },
      );
      expect(message).toBe(
        "Recording is incomplete or corrupt: the MP4 recording could not be read.",
      );
      expect(message).not.toContain("SENTINEL");
      expect(await readdir(base)).toEqual([]);
    },
  );

  it("rejects bytes that are not a supported container", async () => {
    await expect(
      decodeRecordingToWav(new File([new Uint8Array(4_096)], "recording.bin")),
    ).rejects.toThrow(/Unsupported recording format/);
  });

  it("rejects an empty recording", async () => {
    await expect(
      decodeRecordingToWav(new File([], "recording.webm")),
    ).rejects.toThrow(/Recording is empty/);
  });

  it("rejects a recording larger than the 25 MB upload cap", async () => {
    const base = await tempBase();
    await expect(
      decodeRecordingToWav(
        new File([new Uint8Array(MAX_RECORDING_BYTES + 1)], "recording.webm"),
        { tempDir: base },
      ),
    ).rejects.toThrow(/25 MB/);
    expect(await readdir(base)).toEqual([]);
  });

  it("rejects a recording longer than the 10 minute limit", async () => {
    const base = await tempBase();
    const longWav = buildWav({
      formatTag: 1,
      channels: 1,
      sampleRate: 8_000,
      bitsPerSample: 8,
      dataByteLength: 8_000 * 660,
    });
    expect(longWav.size).toBeLessThan(MAX_RECORDING_BYTES);
    expect(longWav.size / 8_000).toBeGreaterThan(
      MAX_RECORDING_DURATION_MS / 1000,
    );
    await expect(
      decodeRecordingToWav(longWav, { tempDir: base }),
    ).rejects.toThrow(/10 minute/);
    expect(await readdir(base)).toEqual([]);
  });

  it("aborts mid-decode, rejects promptly and leaves no temp files", async () => {
    const base = await tempBase();
    const controller = new AbortController();
    const startedAt = Date.now();
    const decoding = decodeRecordingToWav(await fixtureFile("speech.webm"), {
      signal: controller.signal,
      tempDir: base,
    });
    await new Promise((resolve) => setTimeout(resolve, 1));
    controller.abort();
    await expect(decoding).rejects.toMatchObject({ name: "AbortError" });
    expect(Date.now() - startedAt).toBeLessThan(5_000);
    expect(await readdir(base)).toEqual([]);
  });

  it.skipIf(process.platform !== "darwin")(
    "aborts afconvert mid-conversion and leaves no temp files",
    async () => {
      const base = await tempBase();
      const controller = new AbortController();
      const decoding = decodeRecordingToWav(
        await fixtureFile("speech-frag.mp4"),
        { signal: controller.signal, tempDir: base },
      );
      await new Promise((resolve) => setTimeout(resolve, 1));
      controller.abort();
      await expect(decoding).rejects.toMatchObject({ name: "AbortError" });
      expect(await readdir(base)).toEqual([]);
    },
  );

  it("rejects a WAV recording whose byte rate understates its format", async () => {
    const base = await tempBase();
    const understated = buildWav({
      formatTag: 1,
      channels: 1,
      sampleRate: 16_000,
      bitsPerSample: 16,
      byteRate: 16_000,
      dataByteLength: 32_000,
    });
    await expect(
      decodeRecordingToWav(understated, { tempDir: base }),
    ).rejects.toThrow(/byte rate is inconsistent/);
    expect(await readdir(base)).toEqual([]);
  });

  it.skipIf(process.platform !== "darwin")(
    "rejects an MP4 recording longer than the 10 minute limit before converting it",
    async () => {
      const base = await tempBase();
      const conversionsBefore = afconvert.calls;
      await expect(
        decodeRecordingToWav(await fixtureFile("over-limit.mp4"), {
          tempDir: base,
        }),
      ).rejects.toThrow(/10 minute/);
      expect(afconvert.calls).toBe(conversionsBefore);
      expect(await readdir(base)).toEqual([]);
    },
  );

  it("removes its private temp directory after a successful decode", async () => {
    const base = await tempBase();
    const decoded = await decodeRecordingToWav(
      await fixtureFile("silence.webm"),
      { tempDir: base },
    );
    expect(await readdir(base)).toHaveLength(1);
    await decoded.remove();
    expect(await readdir(base)).toEqual([]);
  });
});
