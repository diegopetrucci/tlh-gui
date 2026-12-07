import {
  chmod,
  mkdtemp,
  open,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { BufferSource, Input, MP4, QTFF } from "mediabunny";
import {
  AFCONVERT_OUTPUT_BITS_PER_SAMPLE,
  AFCONVERT_OUTPUT_CHANNELS,
  AFCONVERT_OUTPUT_SAMPLE_RATE,
  convertRecordingWithAfconvert,
} from "./afconvert.js";
import {
  MAX_RECORDING_DURATION_MS,
  RECORDING_TOO_LONG_MESSAGE,
  RecordingDecodeError,
  assertRecordingDuration,
  assertRecordingSize,
} from "./limits.js";
import { WAV_HEADER_BYTES, parseWav, pcm16WavHeader } from "./wav.js";
import { OPUS_SAMPLE_RATE, decodeWebmOpus } from "./webm-opus.js";

export type RecordingFormat = "webm" | "mp4" | "wav" | "ogg" | "unknown";

export interface DecodedRecording {
  wavPath: string;
  durationMs: number;
  remove: () => Promise<void>;
}

export interface DecodeRecordingOptions {
  signal?: AbortSignal;
  tempDir?: string;
}

const TEMP_DIR_PREFIX = "dictation-";
const PRIVATE_DIR_MODE = 0o700;
const RECORDING_FILE_MODE = 0o600;
const WAV_FILE_NAME = "recording.wav";
const MP4_UNREADABLE_DETAIL = "the MP4 recording could not be read";
const CONVERTED_WAV_CHUNK_OVERHEAD_BYTES = 8 * 1024;
const MAX_CONVERTED_WAV_BYTES =
  WAV_HEADER_BYTES +
  Math.ceil(
    (MAX_RECORDING_DURATION_MS / 1000) *
      AFCONVERT_OUTPUT_SAMPLE_RATE *
      AFCONVERT_OUTPUT_CHANNELS *
      (AFCONVERT_OUTPUT_BITS_PER_SAMPLE / 8),
  ) +
  CONVERTED_WAV_CHUNK_OVERHEAD_BYTES;

function readFourCc(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(
    bytes[offset],
    bytes[offset + 1],
    bytes[offset + 2],
    bytes[offset + 3],
  );
}

export function sniffRecordingFormat(bytes: Uint8Array): RecordingFormat {
  if (bytes.byteLength < 4) return "unknown";
  if (
    bytes[0] === 0x1a &&
    bytes[1] === 0x45 &&
    bytes[2] === 0xdf &&
    bytes[3] === 0xa3
  ) {
    return "webm";
  }
  if (readFourCc(bytes, 0) === "OggS") return "ogg";
  if (bytes.byteLength < 12) return "unknown";
  if (readFourCc(bytes, 4) === "ftyp") return "mp4";
  if (readFourCc(bytes, 0) === "RIFF" && readFourCc(bytes, 8) === "WAVE") {
    return "wav";
  }
  return "unknown";
}

function unsupportedRecordingFormat(
  format: RecordingFormat,
): RecordingDecodeError {
  if (format === "ogg") {
    return new RecordingDecodeError(
      "Unsupported recording format: Ogg recordings cannot be transcribed.",
    );
  }
  if (format === "mp4") {
    return new RecordingDecodeError(
      "Unsupported recording format: MP4 recordings can only be decoded on macOS.",
    );
  }
  return new RecordingDecodeError(
    "Unsupported recording format: recordings must be WebM, MP4 or WAV.",
  );
}

function corrupt(detail: string): RecordingDecodeError {
  return new RecordingDecodeError(
    `Recording is incomplete or corrupt: ${detail}.`,
  );
}

async function assertMp4Duration(args: {
  bytes: Uint8Array;
  signal: AbortSignal;
}): Promise<void> {
  const input = new Input({
    source: new BufferSource(args.bytes),
    formats: [MP4, QTFF],
  });
  try {
    const track = await input.getPrimaryAudioTrack();
    if (track === null) throw corrupt("the MP4 file has no audio track");
    args.signal.throwIfAborted();
    const seconds = await input.computeDuration();
    assertRecordingDuration(seconds * 1000);
    args.signal.throwIfAborted();
  } catch (error) {
    if (error instanceof RecordingDecodeError) throw error;
    if (error instanceof Error && error.name === "AbortError") throw error;
    throw corrupt(MP4_UNREADABLE_DETAIL);
  } finally {
    input.dispose();
  }
}

async function createPrivateTempDir(baseDir?: string): Promise<string> {
  const dir = await mkdtemp(path.join(baseDir ?? os.tmpdir(), TEMP_DIR_PREFIX));
  await chmod(dir, PRIVATE_DIR_MODE);
  return dir;
}

function decodedRecording(args: {
  tempDir: string;
  durationMs: number;
}): DecodedRecording {
  return {
    wavPath: path.join(args.tempDir, WAV_FILE_NAME),
    durationMs: args.durationMs,
    remove: async () => {
      await rm(args.tempDir, { recursive: true, force: true });
    },
  };
}

async function writeAll(handle: FileHandle, chunk: Uint8Array): Promise<void> {
  let offset = 0;
  while (offset < chunk.byteLength) {
    const { bytesWritten } = await handle.write(
      chunk,
      offset,
      chunk.byteLength - offset,
    );
    offset += bytesWritten;
  }
}

async function decodeWavBytes(
  bytes: Uint8Array,
  tempDir: string,
): Promise<DecodedRecording> {
  const info = parseWav(bytes);
  assertRecordingDuration(info.durationMs);
  const wavPath = path.join(tempDir, WAV_FILE_NAME);
  await writeFile(wavPath, bytes, { mode: RECORDING_FILE_MODE });
  return decodedRecording({ tempDir, durationMs: info.durationMs });
}

async function decodeWebmBytes(args: {
  bytes: Uint8Array;
  tempDir: string;
  signal: AbortSignal;
}): Promise<DecodedRecording> {
  const wavPath = path.join(args.tempDir, WAV_FILE_NAME);
  const handle = await open(wavPath, "w", RECORDING_FILE_MODE);
  try {
    await writeAll(
      handle,
      pcm16WavHeader({
        dataByteLength: 0,
        sampleRate: OPUS_SAMPLE_RATE,
        channels: 1,
      }),
    );
    let dataByteLength = 0;
    const { durationMs } = await decodeWebmOpus({
      bytes: args.bytes,
      signal: args.signal,
      onPcm: async (samples) => {
        dataByteLength += samples.byteLength;
        await writeAll(
          handle,
          new Uint8Array(
            samples.buffer,
            samples.byteOffset,
            samples.byteLength,
          ),
        );
      },
    });
    const header = pcm16WavHeader({
      dataByteLength,
      sampleRate: OPUS_SAMPLE_RATE,
      channels: 1,
    });
    await handle.write(header, 0, WAV_HEADER_BYTES, 0);
    return decodedRecording({ tempDir: args.tempDir, durationMs });
  } finally {
    await handle.close();
  }
}

async function decodeMp4Bytes(args: {
  bytes: Uint8Array;
  tempDir: string;
  signal: AbortSignal;
}): Promise<DecodedRecording> {
  if (process.platform !== "darwin") {
    throw unsupportedRecordingFormat("mp4");
  }
  await assertMp4Duration(args);
  const inputPath = path.join(args.tempDir, "recording.m4a");
  const wavPath = path.join(args.tempDir, WAV_FILE_NAME);
  await writeFile(inputPath, args.bytes, { mode: RECORDING_FILE_MODE });
  args.signal.throwIfAborted();
  await convertRecordingWithAfconvert({
    inputPath,
    outputPath: wavPath,
    signal: args.signal,
  });
  const { size } = await stat(wavPath);
  if (size > MAX_CONVERTED_WAV_BYTES) {
    throw new RecordingDecodeError(RECORDING_TOO_LONG_MESSAGE);
  }
  const info = parseWav(await readFile(wavPath));
  assertRecordingDuration(info.durationMs);
  await chmod(wavPath, RECORDING_FILE_MODE);
  return decodedRecording({
    tempDir: args.tempDir,
    durationMs: info.durationMs,
  });
}

export async function decodeRecordingToWav(
  recording: File,
  options: DecodeRecordingOptions = {},
): Promise<DecodedRecording> {
  const signal = options.signal ?? new AbortController().signal;
  signal.throwIfAborted();
  assertRecordingSize(recording.size);
  const tempDir = await createPrivateTempDir(options.tempDir);
  try {
    const bytes = new Uint8Array(await recording.arrayBuffer());
    assertRecordingSize(bytes.byteLength);
    signal.throwIfAborted();
    const format = sniffRecordingFormat(bytes);
    if (format === "wav") return await decodeWavBytes(bytes, tempDir);
    if (format === "webm") {
      return await decodeWebmBytes({ bytes, tempDir, signal });
    }
    if (format === "mp4") {
      return await decodeMp4Bytes({ bytes, tempDir, signal });
    }
    throw unsupportedRecordingFormat(format);
  } catch (error) {
    await rm(tempDir, { recursive: true, force: true });
    throw error;
  }
}
