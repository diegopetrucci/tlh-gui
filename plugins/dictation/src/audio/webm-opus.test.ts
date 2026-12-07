import { describe, expect, it } from "vitest";
import { parseOpusHead } from "./webm-opus.js";

function opusHead(args: {
  channels: number;
  preSkip: number;
  mappingFamily: number;
  streamCount?: number;
  coupledStreamCount?: number;
  channelMappingTable?: number[];
}): Uint8Array {
  const withMapping = args.mappingFamily !== 0;
  const bytes = new Uint8Array(withMapping ? 21 + args.channels : 19);
  bytes.set(new TextEncoder().encode("OpusHead"), 0);
  bytes[8] = 1;
  bytes[9] = args.channels;
  new DataView(bytes.buffer).setUint16(10, args.preSkip, true);
  new DataView(bytes.buffer).setUint32(12, 48_000, true);
  bytes[18] = args.mappingFamily;
  if (withMapping) {
    bytes[19] = args.streamCount ?? 1;
    bytes[20] = args.coupledStreamCount ?? 0;
    bytes.set(args.channelMappingTable ?? [0], 21);
  }
  return bytes;
}

describe("parseOpusHead", () => {
  it("reads the pre-skip and channel count of a mono recording", () => {
    expect(
      parseOpusHead(opusHead({ channels: 1, preSkip: 312, mappingFamily: 0 })),
    ).toEqual({
      channels: 1,
      preSkip: 312,
      streamCount: 1,
      coupledStreamCount: 0,
      channelMappingTable: [0],
    });
  });

  it("reads a stereo recording", () => {
    expect(
      parseOpusHead(opusHead({ channels: 2, preSkip: 0, mappingFamily: 0 })),
    ).toMatchObject({
      channels: 2,
      streamCount: 1,
      coupledStreamCount: 1,
      channelMappingTable: [0, 1],
    });
  });

  it("reads the stream layout of a multistream recording", () => {
    expect(
      parseOpusHead(
        opusHead({
          channels: 4,
          preSkip: 0,
          mappingFamily: 1,
          streamCount: 3,
          coupledStreamCount: 1,
          channelMappingTable: [0, 4, 1, 2],
        }),
      ),
    ).toMatchObject({
      channels: 4,
      streamCount: 3,
      coupledStreamCount: 1,
      channelMappingTable: [0, 4, 1, 2],
    });
  });

  it("ignores a header without the OpusHead magic", () => {
    const bytes = opusHead({ channels: 1, preSkip: 0, mappingFamily: 0 });
    bytes.set(new TextEncoder().encode("OpusTags"), 0);
    expect(parseOpusHead(bytes)).toBeNull();
  });

  it("ignores a header that is too short", () => {
    expect(parseOpusHead(new Uint8Array(18))).toBeNull();
  });

  it("ignores a multistream header without its channel mapping table", () => {
    const bytes = opusHead({ channels: 4, preSkip: 0, mappingFamily: 0 });
    bytes[18] = 1;
    expect(parseOpusHead(bytes)).toBeNull();
  });

  it("ignores a multichannel header that claims the mono/stereo layout", () => {
    const bytes = opusHead({ channels: 6, preSkip: 0, mappingFamily: 0 });
    expect(parseOpusHead(bytes)).toBeNull();
  });

  it("ignores a header with an impossible channel count", () => {
    const bytes = opusHead({ channels: 1, preSkip: 0, mappingFamily: 0 });
    bytes[9] = 0;
    expect(parseOpusHead(bytes)).toBeNull();
  });
});
