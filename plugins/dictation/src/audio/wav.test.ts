import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { WAV_HEADER_BYTES, parseWav, pcm16WavHeader } from "./wav.js";

const FIXTURE_DIR = path.join(import.meta.dirname, "__fixtures__");

function buildWav(args: {
  formatTag: number;
  channels: number;
  sampleRate: number;
  bitsPerSample: number;
  data: Uint8Array;
  byteRate?: number;
  blockAlign?: number;
}): Uint8Array {
  const byteRate =
    args.byteRate ?? (args.sampleRate * args.channels * args.bitsPerSample) / 8;
  const bytes = new Uint8Array(36 + 8 + args.data.byteLength);
  const view = new DataView(bytes.buffer);
  bytes.set(new TextEncoder().encode("RIFF"), 0);
  view.setUint32(4, bytes.byteLength - 8, true);
  bytes.set(new TextEncoder().encode("WAVE"), 8);
  bytes.set(new TextEncoder().encode("fmt "), 12);
  view.setUint32(16, 16, true);
  view.setUint16(20, args.formatTag, true);
  view.setUint16(22, args.channels, true);
  view.setUint32(24, args.sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(
    32,
    args.blockAlign ?? (args.channels * args.bitsPerSample) / 8,
    true,
  );
  view.setUint16(34, args.bitsPerSample, true);
  bytes.set(new TextEncoder().encode("data"), 36);
  view.setUint32(40, args.data.byteLength, true);
  bytes.set(args.data, 44);
  return bytes;
}

function messageOf(parse: () => unknown): string {
  try {
    parse();
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error("expected parseWav to throw");
}

describe("parseWav", () => {
  it("reads the format and duration of a PCM recording", async () => {
    const info = parseWav(await readFile(path.join(FIXTURE_DIR, "speech.wav")));
    expect(info.channels).toBe(1);
    expect(info.sampleRate).toBe(16_000);
    expect(info.bitsPerSample).toBe(16);
    expect(info.byteRate).toBe(32_000);
    expect(Math.abs(info.durationMs - 3_863)).toBeLessThan(2);
  });

  it("reads a PCM16 header that was written by the decoder", () => {
    const header = pcm16WavHeader({
      dataByteLength: 96_000,
      sampleRate: 48_000,
      channels: 1,
    });
    const bytes = new Uint8Array(WAV_HEADER_BYTES + 96_000);
    bytes.set(header);
    const info = parseWav(bytes);
    expect(info.channels).toBe(1);
    expect(info.sampleRate).toBe(48_000);
    expect(info.durationMs).toBe(1_000);
  });

  it("rejects a WAV whose data chunk is truncated", async () => {
    const bytes = await readFile(path.join(FIXTURE_DIR, "speech.wav"));
    expect(() => parseWav(bytes.subarray(0, 20_000))).toThrow(
      /a WAV chunk is truncated/,
    );
  });

  it("rejects a truncated chunk without echoing the uploaded chunk identifier", () => {
    const bytes = buildWav({
      formatTag: 1,
      channels: 1,
      sampleRate: 8_000,
      bitsPerSample: 16,
      data: new Uint8Array(160),
    });
    bytes.set(new TextEncoder().encode("SECR"), 12);
    new DataView(bytes.buffer).setUint32(16, 0x00ff_ffff, true);
    const message = messageOf(() => parseWav(bytes));
    expect(message).toMatch(/a WAV chunk is truncated/);
    expect(message).not.toContain("SECR");
  });

  it("rejects a WAV whose byte rate understates the audio format", () => {
    const bytes = buildWav({
      formatTag: 1,
      channels: 1,
      sampleRate: 16_000,
      bitsPerSample: 16,
      byteRate: 8_000,
      data: new Uint8Array(32_000),
    });
    expect(() => parseWav(bytes)).toThrow(/byte rate is inconsistent/);
  });

  it("rejects a WAV whose block alignment is inconsistent with its format", () => {
    const bytes = buildWav({
      formatTag: 1,
      channels: 2,
      sampleRate: 16_000,
      bitsPerSample: 16,
      blockAlign: 2,
      data: new Uint8Array(32_000),
    });
    expect(() => parseWav(bytes)).toThrow(/block alignment is inconsistent/);
  });

  it("rejects WAV audio that is not PCM", () => {
    const bytes = buildWav({
      formatTag: 7,
      channels: 1,
      sampleRate: 8_000,
      bitsPerSample: 8,
      data: new Uint8Array(8_000),
    });
    expect(() => parseWav(bytes)).toThrow(/WAV audio must be PCM/);
  });

  it("rejects a WAV without an audio data chunk", () => {
    const header = pcm16WavHeader({
      dataByteLength: 0,
      sampleRate: 8_000,
      channels: 1,
    });
    const bytes = new Uint8Array(44);
    bytes.set(header.subarray(0, 36));
    expect(() => parseWav(bytes)).toThrow(/no format or audio data chunk/);
  });

  it("rejects an empty WAV recording", () => {
    const bytes = buildWav({
      formatTag: 1,
      channels: 1,
      sampleRate: 8_000,
      bitsPerSample: 16,
      data: new Uint8Array(0),
    });
    expect(() => parseWav(bytes)).toThrow(/Recording is empty/);
  });

  it("rejects bytes that are not RIFF/WAVE", () => {
    const bytes = new Uint8Array(64).fill(0x41);
    expect(() => parseWav(bytes)).toThrow(/not RIFF\/WAVE/);
  });

  it("rejects a WAV file that is too short to hold a header", () => {
    expect(() => parseWav(new Uint8Array(16))).toThrow(/WAV file is too short/);
  });
});
