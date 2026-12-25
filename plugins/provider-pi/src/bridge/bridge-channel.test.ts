import { chmodSync, existsSync, rmSync } from "node:fs";
import { connect, type Socket } from "node:net";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import {
  PI_BRIDGE_CHANNEL_ENV,
  PI_BRIDGE_CHANNEL_TOKEN_ENV,
  PiBridgeChannel,
} from "./bridge-channel.js";

const channels: PiBridgeChannel[] = [];
const sockets: Socket[] = [];

afterEach(() => {
  for (const socket of sockets.splice(0)) socket.destroy();
  for (const channel of channels.splice(0)) channel.close();
});

function open(): { channel: PiBridgeChannel; lines: string[] } {
  const lines: string[] = [];
  const channel = new PiBridgeChannel({
    onLine: (line) => lines.push(line),
    onOverflow: () => undefined,
    onError: (error) => {
      throw error;
    },
  });
  channels.push(channel);
  return { channel, lines };
}

function channelDirectory(channel: PiBridgeChannel): string | null {
  return process.platform === "win32"
    ? null
    : path.dirname(channel.env[PI_BRIDGE_CHANNEL_ENV]);
}

async function attach(channel: PiBridgeChannel) {
  channel.write("early\n");
  const extension = dial(channel, channel.env[PI_BRIDGE_CHANNEL_TOKEN_ENV]);
  await vi.waitFor(() => expect(extension.received()).toBe("early\n"));
  return extension;
}

function dial(
  channel: PiBridgeChannel,
  firstLine: string,
): {
  socket: Socket;
  received: () => string;
  closed: Promise<void>;
} {
  const socket = connect(channel.env[PI_BRIDGE_CHANNEL_ENV]);
  sockets.push(socket);
  let received = "";
  socket.setEncoding("utf8");
  socket.on("data", (chunk: string) => {
    received += chunk;
  });
  socket.on("error", () => undefined);
  const closed = new Promise<void>((resolve) => socket.once("close", resolve));
  socket.write(`${firstLine}\n`);
  return { socket, received: () => received, closed };
}

it("serves only the connection that presents the token", async () => {
  const { channel, lines } = open();
  channel.write('{"kind":"request","id":"early"}\n');

  const stranger = dial(channel, "not-the-token");
  stranger.socket.write('{"kind":"tool-call","id":"forged"}\n');
  await stranger.closed;
  expect(stranger.received()).toBe("");

  const extension = dial(channel, channel.env[PI_BRIDGE_CHANNEL_TOKEN_ENV]);
  await vi.waitFor(() =>
    expect(extension.received()).toBe('{"kind":"request","id":"early"}\n'),
  );
  extension.socket.write('{"kind":"ready"}\n');
  await vi.waitFor(() => expect(lines).toEqual(['{"kind":"ready"}']));
});

it("removes its folder once attached and keeps serving both directions", async () => {
  const { channel, lines } = open();
  const directory = channelDirectory(channel);
  const extension = await attach(channel);
  if (directory !== null) expect(existsSync(directory)).toBe(false);

  channel.write("later\n");
  await vi.waitFor(() => expect(extension.received()).toBe("early\nlater\n"));
  extension.socket.write("reply\n");
  await vi.waitFor(() => expect(lines).toEqual(["reply"]));
  expect(() => channel.close()).not.toThrow();
});

it("keeps its folder when a connection is rejected", async () => {
  const { channel } = open();
  const directory = channelDirectory(channel);

  await dial(channel, "not-the-token").closed;

  if (directory !== null) expect(existsSync(directory)).toBe(true);
});

it("removes its folder when closed before anything attached", () => {
  const { channel } = open();
  const directory = channelDirectory(channel);

  channel.close();

  if (directory !== null) expect(existsSync(directory)).toBe(false);
});

it.skipIf(process.platform === "win32")(
  "attaches even when its folder cannot be removed",
  async () => {
    const { channel, lines } = open();
    const directory = path.dirname(channel.env[PI_BRIDGE_CHANNEL_ENV]);
    await vi.waitFor(() =>
      expect(existsSync(channel.env[PI_BRIDGE_CHANNEL_ENV])).toBe(true),
    );
    chmodSync(directory, 0o500);
    try {
      const extension = await attach(channel);
      extension.socket.write("reply\n");
      await vi.waitFor(() => expect(lines).toEqual(["reply"]));
    } finally {
      chmodSync(directory, 0o700);
      rmSync(directory, { recursive: true, force: true });
    }
  },
);
