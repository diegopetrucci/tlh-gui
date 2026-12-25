import type { ChildProcess } from "node:child_process";
import { basename } from "node:path";
import { PassThrough, Writable } from "node:stream";
import {
  experimental_isProviderBridgeRecording,
  experimental_killPortableProcess,
  experimental_readBoundedLines,
  experimental_recordProviderChildIo,
  experimental_spawnPortableProcess,
  sanitizeInheritedChildProcessEnv,
  withoutBridgeRuntimeEnv,
} from "@get-bb/plugin-sdk/provider-bridge";

import {
  DEFAULT_PI_BRIDGE_OPTIONS,
  type PiBridgeOptions,
} from "../bridge-options.js";
import { PiBridgeChannel } from "./bridge-channel.js";

export const PI_BRIDGE_COMMAND_ENV = "BB_PI_BRIDGE_COMMAND";
export const PI_BRIDGE_ARGS_ENV = "BB_PI_BRIDGE_ARGS";

export const PI_CHANNEL_RECORDING_KEY = "bbChannel";

const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
export const NO_REQUEST_TIMEOUT = 0;
const STDERR_TAIL_BYTES = 4_096;
const EXIT_STDIO_DRAIN_MS = 300;
const SIGTERM_GRACE_MS = 4_000;
const SIGKILL_ESCALATION_MS = 4_000;

export interface PiRpcChildExitInfo {
  code: number | null;
  signal: NodeJS.Signals | null;
  stderrTail: string;
  startup?: PiRpcChildStartupContext;
}

export interface PiRpcChildStartupContext {
  cwd: string;
  command: string;
  pendingDialogTitle: string | null;
}

export interface PiRpcResponse {
  id?: string;
  type: "response";
  command: string;
  success: boolean;
  data?: unknown;
  error?: string;
}

export interface SpawnPiRpcChildArgs {
  cwd: string;
  env: NodeJS.ProcessEnv;
  args: readonly string[];
  onEvent: (event: Record<string, unknown>) => void;
  onChannelMessage: (message: Record<string, unknown>) => void;
  onExit: (info: PiRpcChildExitInfo) => void;
  recordThreadId: string | null;
  bridgeOptions: PiBridgeOptions;
  onExtensionUiRequest?: (request: Record<string, unknown>) => void;
}

export class PiRpcChildExitedError extends Error {
  constructor(info: PiRpcChildExitInfo) {
    super(
      info.startup
        ? startupExitMessage(info.startup)
        : `pi exited (code ${info.code ?? "null"}, signal ${info.signal ?? "null"})${
            info.stderrTail ? `: ${info.stderrTail.trim()}` : ""
          }`,
    );
    this.name = "PiRpcChildExitedError";
  }
}

function startupExitMessage(startup: PiRpcChildStartupContext): string {
  const { command, cwd, pendingDialogTitle } = startup;
  if (pendingDialogTitle) {
    return `${command} stopped while starting because an extension asked "${pendingDialogTitle}", and ${command} can't receive answers while it starts inside the app. Run \`${command}\` in ${cwd} to answer it, then try again.`;
  }
  return `${command} stopped while starting without reporting an error (exit code 0). Run \`${command}\` in ${cwd} to see what stops it.`;
}

const DIALOG_METHODS = new Set(["select", "confirm", "input", "editor"]);
const DIALOG_TITLE_MAX_LENGTH = 200;

function dialogTitle(message: Record<string, unknown>): string {
  const raw = typeof message.title === "string" ? message.title : "";
  const firstLine = (raw.split(/\r?\n/u)[0] ?? "").trim();
  return firstLine.length > DIALOG_TITLE_MAX_LENGTH
    ? `${firstLine.slice(0, DIALOG_TITLE_MAX_LENGTH - 1)}…`
    : firstLine;
}

interface PendingRequest {
  resolve: (response: PiRpcResponse) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout> | null;
}

export function resolvePiLaunch(
  env: NodeJS.ProcessEnv,
  options: PiBridgeOptions = DEFAULT_PI_BRIDGE_OPTIONS,
): {
  command: string;
  args: string[];
} {
  if (options.piFlavor !== "pi") {
    return { command: options.command, args: [] };
  }
  const command = env[PI_BRIDGE_COMMAND_ENV];
  if (!command) {
    return { command: options.command, args: [] };
  }
  const rawArgs = env[PI_BRIDGE_ARGS_ENV];
  if (!rawArgs) {
    return { command, args: [] };
  }
  const parsed: unknown = JSON.parse(rawArgs);
  if (
    !Array.isArray(parsed) ||
    !parsed.every((entry): entry is string => typeof entry === "string")
  ) {
    throw new Error(`${PI_BRIDGE_ARGS_ENV} must be a JSON array of strings`);
  }
  return { command, args: parsed };
}

export function buildPiChildEnv(
  overrides: Record<string, string>,
): NodeJS.ProcessEnv {
  const inheritedEnv = withoutBridgeRuntimeEnv(
    sanitizeInheritedChildProcessEnv({ env: process.env }),
  );
  delete inheritedEnv.PI_BB_TOOLS_FILE;
  return {
    ...inheritedEnv,
    ...overrides,
  };
}

export class PiRpcChild {
  readonly child: ChildProcess;
  private readonly pending = new Map<string, PendingRequest>();
  private nextRequestId = 0;
  private stderrTail = "";
  private exitInfo: PiRpcChildExitInfo | null = null;
  private readonly settledExit: Promise<PiRpcChildExitInfo>;
  private readonly channel: PiBridgeChannel;
  private readonly channelRecorder: ChannelRecorder | null;
  private killEscalation: ReturnType<typeof setTimeout> | null = null;
  private readonly stdoutLines: string[] = [];
  private stdoutDraining = false;
  private responseReceived = false;
  private exitRequested = false;
  private startupDialogTitle: string | null = null;
  private readonly launchCommandName: string;

  constructor(private readonly args: SpawnPiRpcChildArgs) {
    let resolveSettledExit: (info: PiRpcChildExitInfo) => void = () =>
      undefined;
    this.settledExit = new Promise((resolve) => {
      resolveSettledExit = resolve;
    });
    this.channel = new PiBridgeChannel({
      onLine: (line) => this.handleChannelLine(line),
      onOverflow: (bytes) => {
        process.stderr.write(
          `pi bridge: dropped a ${bytes}-byte channel line\n`,
        );
      },
      onError: (error) => {
        this.stderrTail = `${this.stderrTail}pi bridge channel: ${error.message}\n`;
        this.kill();
      },
    });
    const launch = resolvePiLaunch(process.env, args.bridgeOptions);
    this.launchCommandName = basename(launch.command);
    try {
      this.child = experimental_spawnPortableProcess({
        command: launch.command,
        args: [...launch.args, ...args.args],
        cwd: args.cwd,
        env: { ...args.env, ...this.channel.env },
        stdio: ["pipe", "pipe", "pipe"],
      });
    } catch (error) {
      this.channel.close();
      throw error;
    }
    experimental_recordProviderChildIo(this.child, {
      threadId: args.recordThreadId,
    });
    this.channelRecorder = createChannelRecorder(args.recordThreadId);
    const stdout = this.child.stdout;
    const stderr = this.child.stderr;
    this.child.stdin?.on("error", () => undefined);
    if (stdout) {
      experimental_readBoundedLines({
        input: stdout,
        onLine: (line) => this.queueStdoutLine(line),
        onOverflow: (bytes) => {
          process.stderr.write(
            `pi bridge: dropped a ${bytes}-byte stdout line\n`,
          );
        },
      });
    }
    if (stderr) {
      stderr.on("data", (chunk: Buffer | string) => {
        const text = chunk.toString();
        this.stderrTail = (this.stderrTail + text).slice(-STDERR_TAIL_BYTES);
        process.stderr.write(`pi[${String(this.child.pid ?? "?")}]: ${text}`);
      });
    }
    let exitFallback: ReturnType<typeof setTimeout> | null = null;
    let exitRequestedAtExit: boolean | null = null;
    const settleExit = (code: number | null, signal: NodeJS.Signals | null) => {
      if (this.exitInfo !== null) {
        return;
      }
      if (exitFallback !== null) {
        clearTimeout(exitFallback);
        exitFallback = null;
      }
      this.flushStdoutLines();
      if (this.killEscalation !== null) {
        clearTimeout(this.killEscalation);
        this.killEscalation = null;
      }
      const info: PiRpcChildExitInfo = {
        code,
        signal,
        stderrTail: this.stderrTail,
      };
      if (
        code === 0 &&
        signal === null &&
        this.stderrTail.trim() === "" &&
        !this.responseReceived &&
        !(exitRequestedAtExit ?? this.exitRequested)
      ) {
        info.startup = {
          cwd: args.cwd,
          command: this.launchCommandName,
          pendingDialogTitle: this.startupDialogTitle,
        };
      }
      this.exitInfo = info;
      this.channel.close();
      resolveSettledExit(info);
      for (const [, pending] of this.pending) {
        if (pending.timer !== null) clearTimeout(pending.timer);
        pending.reject(new PiRpcChildExitedError(info));
      }
      this.pending.clear();
      args.onExit(info);
    };
    this.child.on("error", (error) => {
      this.stderrTail = `${this.stderrTail}${error.message}`;
    });
    this.child.on("exit", (code, signal) => {
      if (this.exitInfo !== null || exitFallback !== null) {
        return;
      }
      exitRequestedAtExit = this.exitRequested;
      exitFallback = setTimeout(
        () => settleExit(code, signal),
        EXIT_STDIO_DRAIN_MS,
      );
      exitFallback.unref?.();
    });
    this.child.on("close", (code, signal) => settleExit(code, signal));
  }

  get answered(): boolean {
    return this.responseReceived;
  }

  get exited(): boolean {
    return this.exitInfo !== null;
  }

  waitForExit(): Promise<PiRpcChildExitInfo> {
    return this.settledExit;
  }

  request(
    command: Record<string, unknown>,
    timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
  ): Promise<PiRpcResponse> {
    if (this.exitInfo !== null) {
      return Promise.reject(new PiRpcChildExitedError(this.exitInfo));
    }
    this.nextRequestId += 1;
    const id = `bb-${this.nextRequestId}`;
    return new Promise<PiRpcResponse>((resolve, reject) => {
      const timer =
        timeoutMs === NO_REQUEST_TIMEOUT
          ? null
          : setTimeout(() => {
              this.pending.delete(id);
              reject(
                new Error(`pi did not answer ${String(command.type)} in time`),
              );
            }, timeoutMs);
      timer?.unref?.();
      this.pending.set(id, { resolve, reject, timer });
      this.writeStdin(`${JSON.stringify({ ...command, id })}\n`);
    });
  }

  async requestOk(
    command: Record<string, unknown>,
    timeoutMs?: number,
  ): Promise<unknown> {
    const response = await this.request(command, timeoutMs);
    if (!response.success) {
      throw new Error(response.error ?? `pi rejected ${String(command.type)}`);
    }
    return response.data;
  }

  sendChannel(message: Record<string, unknown>): void {
    if (
      this.exitInfo === null &&
      this.channel.write(`${JSON.stringify(message)}\n`)
    ) {
      this.channelRecorder?.toChild(message);
    }
  }

  closeGracefully(): void {
    if (this.exitInfo !== null) {
      return;
    }
    this.exitRequested = true;
    this.endWriters();
    const timer = setTimeout(() => {
      if (this.exitInfo === null) {
        this.kill();
      }
    }, SIGTERM_GRACE_MS);
    timer.unref?.();
  }

  kill(): void {
    if (this.exitInfo !== null) {
      return;
    }
    this.exitRequested = true;
    this.endWriters();
    if (this.killEscalation === null) {
      this.killEscalation = setTimeout(() => {
        this.killEscalation = null;
        if (this.exitInfo === null) {
          experimental_killPortableProcess(this.child, "SIGKILL");
        }
      }, SIGKILL_ESCALATION_MS);
      this.killEscalation.unref?.();
    }
    experimental_killPortableProcess(this.child, "SIGTERM");
  }

  respondToExtensionUi(
    id: string | number,
    fields: Record<string, unknown>,
  ): void {
    this.writeStdin(
      `${JSON.stringify({ type: "extension_ui_response", id, ...fields })}\n`,
    );
  }

  private endWriters(): void {
    try {
      this.child.stdin?.end();
    } catch {}
    this.channel.end();
  }

  private writeStdin(line: string): void {
    const stdin = this.child.stdin;
    if (!stdin || stdin.destroyed) {
      return;
    }
    stdin.write(line);
  }

  private queueStdoutLine(line: string): void {
    this.stdoutLines.push(line);
    if (!this.stdoutDraining) {
      this.stdoutDraining = true;
      this.drainStdoutLine();
    }
  }

  private flushStdoutLines(): void {
    for (const line of this.stdoutLines.splice(0)) {
      this.handleStdoutLine(line);
    }
  }

  private drainStdoutLine(): void {
    const line = this.stdoutLines.shift();
    if (line === undefined) {
      this.stdoutDraining = false;
      return;
    }
    try {
      this.handleStdoutLine(line);
    } finally {
      setImmediate(() => this.drainStdoutLine());
    }
  }

  private handleStdoutLine(line: string): void {
    const trimmed = line.trim();
    if (!trimmed) {
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return;
    }
    if (typeof parsed !== "object" || parsed === null) {
      return;
    }
    const message = parsed as Record<string, unknown>;
    if (message.type === "response") {
      this.responseReceived = true;
      const id = typeof message.id === "string" ? message.id : undefined;
      const pending = id === undefined ? undefined : this.pending.get(id);
      if (pending && id !== undefined) {
        this.pending.delete(id);
        if (pending.timer !== null) clearTimeout(pending.timer);
        pending.resolve(message as unknown as PiRpcResponse);
      }
      return;
    }
    if (message.type === "extension_ui_request") {
      if (
        !this.responseReceived &&
        typeof message.method === "string" &&
        DIALOG_METHODS.has(message.method)
      ) {
        this.startupDialogTitle = dialogTitle(message);
      }
      if (this.args.onExtensionUiRequest) {
        this.args.onExtensionUiRequest(message);
      } else {
        this.writeStdin(
          `${JSON.stringify({
            type: "extension_ui_response",
            id: message.id,
            cancelled: true,
          })}\n`,
        );
      }
      return;
    }
    if (typeof message.type === "string") {
      this.args.onEvent(message);
    }
  }

  private handleChannelLine(line: string): void {
    const trimmed = line.trim();
    if (!trimmed) {
      return;
    }
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (typeof parsed === "object" && parsed !== null) {
        this.channelRecorder?.fromChild(parsed);
        this.args.onChannelMessage(parsed as Record<string, unknown>);
      }
    } catch {}
  }
}

interface ChannelRecorder {
  fromChild(message: unknown): void;
  toChild(message: unknown): void;
}

function createChannelRecorder(
  threadId: string | null,
): ChannelRecorder | null {
  if (!experimental_isProviderBridgeRecording()) {
    return null;
  }
  const fromChild = new PassThrough();
  const toChild = new Writable({
    write(_chunk, _encoding, callback) {
      callback();
    },
  });
  experimental_recordProviderChildIo(
    { stdin: toChild, stdout: fromChild },
    { threadId },
  );
  const wrap = (message: unknown): string =>
    `${JSON.stringify({ [PI_CHANNEL_RECORDING_KEY]: message })}\n`;
  return {
    fromChild: (message) => {
      fromChild.push(wrap(message));
    },
    toChild: (message) => {
      toChild.write(wrap(message));
    },
  };
}
