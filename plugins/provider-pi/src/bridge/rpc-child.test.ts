import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PI_BRIDGE_OPTIONS_BY_FLAVOR } from "../bridge-options.js";
import {
  PI_BRIDGE_ARGS_ENV,
  PI_BRIDGE_COMMAND_ENV,
  PiRpcChild,
  PiRpcChildExitedError,
  type PiRpcChildExitInfo,
  resolvePiLaunch,
} from "./rpc-child.js";

describe("resolvePiLaunch", () => {
  it("returns the flavor default command with no args when env is empty", () => {
    expect(resolvePiLaunch({})).toEqual({ command: "pi", args: [] });
    expect(resolvePiLaunch({}, PI_BRIDGE_OPTIONS_BY_FLAVOR.tlh)).toEqual({
      command: "tlh",
      args: [],
    });
    expect(
      resolvePiLaunch({}, PI_BRIDGE_OPTIONS_BY_FLAVOR["tlh-main"]),
    ).toEqual({ command: "tlh-main", args: [] });
  });

  it("applies the BB_PI_BRIDGE_* override only to the pi flavor", () => {
    const env = {
      [PI_BRIDGE_COMMAND_ENV]: "/opt/fake-pi",
      [PI_BRIDGE_ARGS_ENV]: JSON.stringify(["--x"]),
    };
    expect(resolvePiLaunch(env, PI_BRIDGE_OPTIONS_BY_FLAVOR.pi)).toEqual({
      command: "/opt/fake-pi",
      args: ["--x"],
    });
    expect(resolvePiLaunch(env, PI_BRIDGE_OPTIONS_BY_FLAVOR.tlh)).toEqual({
      command: "tlh",
      args: [],
    });
    expect(
      resolvePiLaunch(env, PI_BRIDGE_OPTIONS_BY_FLAVOR["tlh-main"]),
    ).toEqual({ command: "tlh-main", args: [] });
  });

  it("uses BB_PI_BRIDGE_COMMAND when set, with no args", () => {
    expect(resolvePiLaunch({ [PI_BRIDGE_COMMAND_ENV]: "pi" })).toEqual({
      command: "pi",
      args: [],
    });
  });

  it("parses BB_PI_BRIDGE_ARGS when BB_PI_BRIDGE_COMMAND is set", () => {
    expect(
      resolvePiLaunch({
        [PI_BRIDGE_COMMAND_ENV]: "pi",
        [PI_BRIDGE_ARGS_ENV]: JSON.stringify(["--x"]),
      }),
    ).toEqual({ command: "pi", args: ["--x"] });
  });
});

describe("PiRpcChild launch", () => {
  const directories: string[] = [];

  afterEach(() => {
    vi.unstubAllEnvs();
    for (const directory of directories.splice(0)) {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform === "win32")(
    "starts a tlh-flavor wrapper launcher with the bridge channel env and ignores BB_PI_BRIDGE_COMMAND",
    async () => {
      const directory = mkdtempSync(path.join(os.tmpdir(), "bb-pi-wrapper-"));
      directories.push(directory);
      const envDump = path.join(directory, "env.txt");
      const wrapper = path.join(directory, "tlh-wrapper");
      writeFileSync(
        wrapper,
        `#!/bin/sh\nprintf '%s\\n%s\\n' "$BB_PI_BRIDGE_CHANNEL" "$BB_PI_BRIDGE_CHANNEL_TOKEN" > "${envDump}"\n`,
      );
      chmodSync(wrapper, 0o755);
      vi.stubEnv(PI_BRIDGE_COMMAND_ENV, "/nonexistent/should-not-be-used");
      const child = new PiRpcChild({
        cwd: directory,
        env: { ...process.env },
        args: [],
        onEvent: () => undefined,
        onChannelMessage: () => undefined,
        onExit: () => undefined,
        recordThreadId: null,
        bridgeOptions: {
          ...PI_BRIDGE_OPTIONS_BY_FLAVOR.tlh,
          command: wrapper,
        },
      });
      await child.waitForExit();
      const [address, token] = readFileSync(envDump, "utf8").split("\n");
      expect(address).toBeTruthy();
      expect(token).toMatch(/^[0-9a-f]{64}$/);
    },
  );
});

describe.skipIf(process.platform === "win32")(
  "PiRpcChild startup exit explanation",
  () => {
    const directories: string[] = [];
    const DIALOG =
      '{"type":"extension_ui_request","id":"d1","method":"select","title":"Allow project MCP server sosumi?\\nProject config: /x","options":["Allow","Deny"]}';

    afterEach(() => {
      for (const directory of directories.splice(0)) {
        rmSync(directory, { recursive: true, force: true });
      }
    });

    function launch(
      body: string,
      options: {
        onEvent?: () => void;
        onExtensionUiRequest?: (
          request: Record<string, unknown>,
          child: PiRpcChild,
        ) => void;
      } = {},
    ): {
      child: PiRpcChild;
      directory: string;
      exit: Promise<PiRpcChildExitInfo>;
    } {
      const directory = mkdtempSync(path.join(os.tmpdir(), "bb-pi-startup-"));
      directories.push(directory);
      const script = path.join(directory, "fake-tlh");
      writeFileSync(
        script,
        `#!/usr/bin/env node\nconst line = (value) => process.stdout.write(JSON.stringify(value) + "\\n");\nconst DIALOG = ${DIALOG};\n${body}\n`,
      );
      chmodSync(script, 0o755);
      let child: PiRpcChild | null = null;
      child = new PiRpcChild({
        cwd: directory,
        env: { ...process.env },
        args: [],
        onEvent: () => options.onEvent?.(),
        onChannelMessage: () => undefined,
        onExit: () => undefined,
        recordThreadId: null,
        bridgeOptions: { ...PI_BRIDGE_OPTIONS_BY_FLAVOR.tlh, command: script },
        ...(options.onExtensionUiRequest
          ? {
              onExtensionUiRequest: (request) =>
                options.onExtensionUiRequest?.(request, child as PiRpcChild),
            }
          : {}),
      });
      return { child, directory, exit: child.waitForExit() };
    }

    it("names the pending dialog, cwd and command when tlh exits 0 during startup", async () => {
      const { directory, exit } = launch(
        "line(DIALOG); setTimeout(() => process.exit(0), 200);",
        { onExtensionUiRequest: () => undefined },
      );
      const message = new PiRpcChildExitedError(await exit).message;
      expect(message).toBe(
        `fake-tlh stopped while starting because an extension asked "Allow project MCP server sosumi?", and fake-tlh can't receive answers while it starts inside the app. Run \`fake-tlh\` in ${directory} to answer it, then try again.`,
      );
    });

    it("gives a generic startup message when there was no dialog", async () => {
      const { directory, exit } = launch("process.exit(0);");
      const message = new PiRpcChildExitedError(await exit).message;
      expect(message).toBe(
        `fake-tlh stopped while starting without reporting an error (exit code 0). Run \`fake-tlh\` in ${directory} to see what stops it.`,
      );
    });

    it("keeps the plain message after a response was received", async () => {
      const { exit } = launch(
        'line({ type: "response", command: "x", success: true }); setTimeout(() => process.exit(0), 200);',
      );
      expect(new PiRpcChildExitedError(await exit).message).toBe(
        "pi exited (code 0, signal null)",
      );
    });

    it.each(["kill", "closeGracefully"] as const)(
      "keeps the plain message after %s()",
      async (method) => {
        let markReady: () => void = () => undefined;
        const ready = new Promise<void>((resolve) => {
          markReady = resolve;
        });
        const { child, exit } = launch(
          'process.stdin.on("end", () => process.exit(0)); process.stdin.resume(); process.on("SIGTERM", () => process.exit(0)); setInterval(() => undefined, 1000); line({ type: "ready" });',
          { onEvent: () => markReady() },
        );
        await ready;
        child[method]();
        const info = await exit;
        expect(info.startup).toBeUndefined();
        expect(new PiRpcChildExitedError(info).message).toBe(
          "pi exited (code 0, signal null)",
        );
      },
    );

    it("keeps the startup explanation when kill() lands between exit and settlement", async () => {
      const { child, exit } = launch(
        'require("node:child_process").spawn(process.execPath, ["-e", "setTimeout(() => undefined, 1500)"], { stdio: ["ignore", "inherit", "ignore"], detached: true }).unref(); process.exit(0);',
      );
      let settledAtExit: boolean | null = null;
      child.child.once("exit", () => {
        settledAtExit = child.exited;
        child.kill();
      });
      const info = await exit;
      expect(settledAtExit).toBe(false);
      expect(info.startup).toBeDefined();
    });

    it("still names a startup dialog that was answered", async () => {
      const { exit } = launch(
        'line(DIALOG); process.stdin.once("data", () => setTimeout(() => process.exit(0), 100));',
        {
          onExtensionUiRequest: (request, child) =>
            child.respondToExtensionUi(request.id as string, {
              cancelled: true,
            }),
        },
      );
      expect(new PiRpcChildExitedError(await exit).message).toContain(
        '"Allow project MCP server sosumi?"',
      );
    });

    it("names a startup dialog on the auto-cancel path", async () => {
      const { exit } = launch(
        'line(DIALOG); process.stdin.once("data", () => setTimeout(() => process.exit(0), 100));',
      );
      expect(new PiRpcChildExitedError(await exit).message).toContain(
        '"Allow project MCP server sosumi?"',
      );
    });

    it("names the dialog when tlh exits immediately after writing it", async () => {
      const { exit } = launch(
        'process.stdout.write(JSON.stringify(DIALOG) + "\\n", () => process.exit(0));',
      );
      expect(new PiRpcChildExitedError(await exit).message).toContain(
        '"Allow project MCP server sosumi?"',
      );
    });
  },
);
