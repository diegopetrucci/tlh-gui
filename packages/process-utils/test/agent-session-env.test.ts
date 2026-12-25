import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { stripAgentSessionEnv } from "../src/index.js";

const { execFileSync } = vi.hoisted(() => ({ execFileSync: vi.fn() }));

vi.mock("node:child_process", async (original) => ({
  ...(await original<typeof import("node:child_process")>()),
  execFileSync,
}));

const hostPlatform = process.platform;
const rexSocket = "/tmp/rex/agent/pane.sock";

function setPlatform(platform: NodeJS.Platform): void {
  Object.defineProperty(process, "platform", {
    value: platform,
    configurable: true,
  });
}

beforeEach(() => {
  execFileSync.mockReset();
});

afterEach(() => {
  setPlatform(hostPlatform);
});

it("removes inherited agent-session keys and keeps user config", () => {
  const input: NodeJS.ProcessEnv = {
    TICKETS_DIR: "/t",
    TLH_TICKETS_DIR_AUTO: "1",
    PI_SESSION_ID: "s",
    PI_SESSION_FILE: "/f",
    PI_BB_TOOLS_FILE: "/b",
    PI_SUBAGENT_CHILD: "1",
    PI_SUBAGENT_RUN_ID: "r",
    PI_SUBAGENT_PARENT_CAPABILITY_TOKEN: "x",
    PI_SUBAGENT_PI_BINARY: "/bin/pi",
    PI_CODING_AGENT_DIR: "/agent",
    REX_BLOCK: "1",
    REX_SERVER: "server",
    REX_BIN_DIR: "/rex/bin",
    REX_SESSION: "session",
    OSC7577_TOKEN: "token",
    TERM_PROGRAM: "rex",
    TERM_PROGRAM_VERSION: "1.0",
    TLH_PROGRAM_STATUS: "ok",
    PATH: "/usr/bin",
  };
  const snapshot = { ...input };
  const result = stripAgentSessionEnv(input);
  expect(result).toEqual({
    PI_SUBAGENT_PI_BINARY: "/bin/pi",
    PI_CODING_AGENT_DIR: "/agent",
    TLH_PROGRAM_STATUS: "ok",
    PATH: "/usr/bin",
  });
  expect(input).toEqual(snapshot);
});

it("drops MCP_DIRECT_TOOLS only when it is __none__", () => {
  expect(
    stripAgentSessionEnv({ MCP_DIRECT_TOOLS: "__none__" }).MCP_DIRECT_TOOLS,
  ).toBeUndefined();
  expect(
    stripAgentSessionEnv({ MCP_DIRECT_TOOLS: "server/tool" }).MCP_DIRECT_TOOLS,
  ).toBe("server/tool");
});

it("replaces a Rex SSH agent socket with the launchd one on darwin", () => {
  setPlatform("darwin");
  execFileSync.mockReturnValue("/tmp/launchd/Listeners\n");
  const input = { SSH_AUTH_SOCK: rexSocket };
  expect(stripAgentSessionEnv(input).SSH_AUTH_SOCK).toBe(
    "/tmp/launchd/Listeners",
  );
  expect(input.SSH_AUTH_SOCK).toBe(rexSocket);
  expect(execFileSync).toHaveBeenCalledWith(
    "/bin/launchctl",
    ["getenv", "SSH_AUTH_SOCK"],
    expect.objectContaining({ timeout: expect.any(Number) }),
  );
});

it("keeps the Rex socket when the launchd lookup fails or is empty", () => {
  setPlatform("darwin");
  execFileSync.mockImplementationOnce(() => {
    throw new Error("timed out");
  });
  execFileSync.mockReturnValueOnce("\n");
  for (let attempt = 0; attempt < 2; attempt += 1) {
    expect(
      stripAgentSessionEnv({ SSH_AUTH_SOCK: rexSocket }).SSH_AUTH_SOCK,
    ).toBe(rexSocket);
  }
  expect(execFileSync).toHaveBeenCalledTimes(2);
});

it.each([
  { platform: "darwin" as const, socket: "/tmp/ssh-agent/Listeners" },
  { platform: "linux" as const, socket: rexSocket },
])("keeps $socket on $platform without a lookup", ({ platform, socket }) => {
  setPlatform(platform);
  expect(stripAgentSessionEnv({ SSH_AUTH_SOCK: socket }).SSH_AUTH_SOCK).toBe(
    socket,
  );
  expect(execFileSync).not.toHaveBeenCalled();
});
