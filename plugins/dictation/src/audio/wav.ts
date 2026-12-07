import { RecordingDecodeError } from "./limits.js";

export const WAV_HEADER_BYTES = 44;

const SUPPORTED_FORMAT_TAGS = new Set([1, 3, 0xfffe]);
const SUPPORTED_BITS_PER_SAMPLE = new Set([8, 16, 24, 32]);

export interface WavInfo {
  channels: number;
  sampleRate: number;
  byteRate: number;
  bitsPerSample: number;
  dataByteLength: number;
  durationMs: number;
}

function corrupt(detail: string): RecordingDecodeError {
  return new RecordingDecodeError(
    `Recording is incomplete or corrupt: ${detail}.`,
  );
}

function readFourCc(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(
    bytes[offset],
    bytes[offset + 1],
    bytes[offset + 2],
    bytes[offset + 3],
  );
}

function writeFourCc(bytes: Uint8Array, offset: number, value: string): void {
  for (let index = 0; index < value.length; index += 1) {
    bytes[offset + index] = value.charCodeAt(index);
  }
}

export function parseWav(bytes: Uint8Array): WavInfo {
  if (bytes.byteLength < WAV_HEADER_BYTES) {
    throw corrupt("the WAV file is too short");
  }
  if (readFourCc(bytes, 0) !== "RIFF" || readFourCc(bytes, 8) !== "WAVE") {
    throw corrupt("the WAV header is not RIFF/WAVE");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let formatTag: number | undefined;
  let channels = 0;
  let sampleRate = 0;
  let byteRate = 0;
  let blockAlign = 0;
  let bitsPerSample = 0;
  let dataByteLength: number | undefined;
  let offset = 12;
  while (offset + 8 <= bytes.byteLength) {
    const chunkId = readFourCc(bytes, offset);
    const chunkSize = view.getUint32(offset + 4, true);
    const payloadOffset = offset + 8;
    if (payloadOffset + chunkSize > bytes.byteLength) {
      throw corrupt("a WAV chunk is truncated");
    }
    if (chunkId === "fmt ") {
      if (chunkSize < 16) {
        throw corrupt("the WAV format chunk is too short");
      }
      formatTag = view.getUint16(payloadOffset, true);
      channels = view.getUint16(payloadOffset + 2, true);
      sampleRate = view.getUint32(payloadOffset + 4, true);
      byteRate = view.getUint32(payloadOffset + 8, true);
      blockAlign = view.getUint16(payloadOffset + 12, true);
      bitsPerSample = view.getUint16(payloadOffset + 14, true);
    } else if (chunkId === "data") {
      dataByteLength = chunkSize;
    }
    offset = payloadOffset + chunkSize + (chunkSize % 2);
  }
  if (formatTag === undefined || dataByteLength === undefined) {
    throw corrupt("the WAV file has no format or audio data chunk");
  }
  if (!SUPPORTED_FORMAT_TAGS.has(formatTag)) {
    throw new RecordingDecodeError(
      `Unsupported recording format: WAV audio must be PCM (found format ${String(formatTag)}).`,
    );
  }
  if (!SUPPORTED_BITS_PER_SAMPLE.has(bitsPerSample)) {
    throw new RecordingDecodeError(
      `Unsupported recording format: WAV audio is ${String(bitsPerSample)} bits per sample.`,
    );
  }
  if (channels < 1 || channels > 8) {
    throw new RecordingDecodeError(
      `Unsupported recording format: WAV audio has ${String(channels)} channels.`,
    );
  }
  if (sampleRate <= 0) {
    throw corrupt("the WAV format chunk has no usable sample rate");
  }
  const blockAlignBytes = channels * (bitsPerSample / 8);
  if (blockAlign !== blockAlignBytes) {
    throw corrupt("the WAV block alignment is inconsistent with its format");
  }
  const bytesPerSecond = sampleRate * blockAlignBytes;
  if (byteRate !== bytesPerSecond) {
    throw corrupt("the WAV byte rate is inconsistent with its format");
  }
  if (dataByteLength <= 0) {
    throw new RecordingDecodeError("Recording is empty.");
  }
  return {
    channels,
    sampleRate,
    byteRate,
    bitsPerSample,
    dataByteLength,
    durationMs: (dataByteLength / bytesPerSecond) * 1000,
  };
}

export function pcm16WavHeader(args: {
  dataByteLength: number;
  sampleRate: number;
  channels: number;
}): Uint8Array {
  const header = new Uint8Array(WAV_HEADER_BYTES);
  const view = new DataView(header.buffer);
  writeFourCc(header, 0, "RIFF");
  view.setUint32(4, WAV_HEADER_BYTES - 8 + args.dataByteLength, true);
  writeFourCc(header, 8, "WAVE");
  writeFourCc(header, 12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, args.channels, true);
  view.setUint32(24, args.sampleRate, true);
  view.setUint32(28, args.sampleRate * args.channels * 2, true);
  view.setUint16(32, args.channels * 2, true);
  view.setUint16(34, 16, true);
  writeFourCc(header, 36, "data");
  view.setUint32(40, args.dataByteLength, true);
  return header;
}
