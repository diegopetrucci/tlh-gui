import {
  BufferSource,
  EncodedPacketSink,
  Input,
  MATROSKA,
  WEBM,
  type Input as MediaInput,
  type InputAudioTrack,
} from "mediabunny";
import { OpusDecoder } from "opus-decoder";
import { RecordingDecodeError, assertRecordingDuration } from "./limits.js";

export const OPUS_SAMPLE_RATE = 48_000;

const OPUS_HEAD_BYTES = 19;
const TRUNCATION_TOLERANCE_MS = 250;
const OPUS_HEAD_MAGIC = "OpusHead";

export interface OpusHead {
  channels: number;
  preSkip: number;
  streamCount: number;
  coupledStreamCount: number;
  channelMappingTable: number[];
}

export interface WebmOpusDecodeArgs {
  bytes: Uint8Array;
  signal: AbortSignal;
  onPcm: (samples: Int16Array) => Promise<void>;
}

function corrupt(detail: string): RecordingDecodeError {
  return new RecordingDecodeError(
    `Recording is incomplete or corrupt: ${detail}.`,
  );
}

function asDecodeError(error: unknown): RecordingDecodeError {
  if (error instanceof RecordingDecodeError) return error;
  const detail = error instanceof Error ? error.message : String(error);
  return corrupt(detail);
}

function rethrowUnlessAborted(error: unknown): never {
  if (error instanceof Error && error.name === "AbortError") throw error;
  throw asDecodeError(error);
}

function bufferView(source: AllowSharedBufferSource): Uint8Array {
  if (ArrayBuffer.isView(source)) {
    return new Uint8Array(source.buffer, source.byteOffset, source.byteLength);
  }
  return new Uint8Array(source);
}

export function parseOpusHead(bytes: Uint8Array): OpusHead | null {
  if (bytes.byteLength < OPUS_HEAD_BYTES) return null;
  let magic = "";
  for (let index = 0; index < OPUS_HEAD_MAGIC.length; index += 1) {
    magic += String.fromCharCode(bytes[index]);
  }
  if (magic !== OPUS_HEAD_MAGIC) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const channels = bytes[9];
  const mappingFamily = bytes[18];
  if (channels < 1 || channels > 8) return null;
  if (mappingFamily === 0 && channels > 2) return null;
  if (mappingFamily !== 0 && bytes.byteLength < 21 + channels) return null;
  const channelMappingTable =
    mappingFamily === 0
      ? channels === 1
        ? [0]
        : [0, 1]
      : Array.from(bytes.subarray(21, 21 + channels));
  return {
    channels,
    preSkip: view.getUint16(10, true),
    streamCount: mappingFamily === 0 ? 1 : bytes[19],
    coupledStreamCount: mappingFamily === 0 ? channels - 1 : bytes[20],
    channelMappingTable,
  };
}

async function readOpusHead(track: InputAudioTrack): Promise<OpusHead | null> {
  const config = await track.getDecoderConfig();
  const description = config?.description;
  if (description === undefined) return null;
  return parseOpusHead(bufferView(description));
}

async function metadataDurationMs(input: MediaInput): Promise<number | null> {
  const seconds = await input.getDurationFromMetadata();
  return seconds === null ? null : seconds * 1000;
}

function downmixToMono(
  channelData: Float32Array[],
  sampleCount: number,
): Int16Array {
  const mono = new Int16Array(sampleCount);
  const channelCount = channelData.length;
  for (let index = 0; index < sampleCount; index += 1) {
    let sum = 0;
    for (const channel of channelData) sum += channel[index];
    const value = channelCount === 0 ? 0 : sum / channelCount;
    mono[index] = Math.round(Math.max(-1, Math.min(1, value)) * 32767);
  }
  return mono;
}

export async function decodeWebmOpus(
  args: WebmOpusDecodeArgs,
): Promise<{ durationMs: number }> {
  args.signal.throwIfAborted();
  const input = new Input({
    source: new BufferSource(args.bytes),
    formats: [WEBM, MATROSKA],
  });
  let decoder: OpusDecoder<48000> | undefined;
  try {
    const track = await input.getPrimaryAudioTrack();
    if (track === null) throw corrupt("the WebM file has no audio track");
    const codec = await track.getCodec();
    if (codec !== "opus") {
      throw new RecordingDecodeError(
        `Unsupported recording format: WebM audio is ${codec ?? "an unknown codec"}, not Opus.`,
      );
    }
    const declaredDurationMs = await metadataDurationMs(input);
    if (declaredDurationMs !== null)
      assertRecordingDuration(declaredDurationMs);
    args.signal.throwIfAborted();

    const head = await readOpusHead(track);
    const channels = head?.channels ?? (await track.getNumberOfChannels());
    const opusDecoder = new OpusDecoder({
      sampleRate: OPUS_SAMPLE_RATE,
      channels,
      preSkip: head?.preSkip ?? 0,
      ...(head === null || head.channels === 1 || head.channels === 2
        ? {}
        : {
            streamCount: head.streamCount,
            coupledStreamCount: head.coupledStreamCount,
            channelMappingTable: head.channelMappingTable,
          }),
    });
    await opusDecoder.ready;
    decoder = opusDecoder;
    args.signal.throwIfAborted();

    const packets = new EncodedPacketSink(track);
    let packet = await packets.getFirstPacket();
    let samplesDecoded = 0;
    while (packet !== null) {
      args.signal.throwIfAborted();
      const audio = opusDecoder.decodeFrame(packet.data);
      const [decodeError] = audio.errors;
      if (decodeError !== undefined) {
        throw corrupt(
          `the Opus audio could not be decoded (${decodeError.message})`,
        );
      }
      if (audio.samplesDecoded > 0) {
        samplesDecoded += audio.samplesDecoded;
        assertRecordingDuration((samplesDecoded / OPUS_SAMPLE_RATE) * 1000);
        await args.onPcm(
          downmixToMono(audio.channelData, audio.samplesDecoded),
        );
      }
      packet = await packets.getNextPacket(packet);
    }
    args.signal.throwIfAborted();

    const durationMs = (samplesDecoded / OPUS_SAMPLE_RATE) * 1000;
    assertRecordingDuration(durationMs);
    if (
      declaredDurationMs !== null &&
      durationMs + TRUNCATION_TOLERANCE_MS < declaredDurationMs
    ) {
      throw corrupt(
        `it ends after ${Math.round(durationMs)} ms of ${Math.round(declaredDurationMs)} ms`,
      );
    }
    return { durationMs };
  } catch (error) {
    rethrowUnlessAborted(error);
  } finally {
    decoder?.free();
    input.dispose();
  }
}
