import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { experimental_trackChildProcesses } from "@get-bb/plugin-sdk/testing";
import { afterEach, describe, expect, it, onTestFinished } from "vitest";
import {
  createFakeWhisperCli,
  whisperCliFor,
  whisperOutputFor,
} from "./testing/fake-whisper-cli.js";
import {
  WHISPER_RUN_FAILED_MESSAGE,
  WhisperRunError,
  runWhisperCli,
  whisperCliArgs,
} from "./whisper-runner.js";

const temporaryDirs: string[] = [];

async function temporaryDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "dictation-"));
  temporaryDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(
    temporaryDirs
      .splice(0)
      .map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

async function waitForFile(file: string, timeoutMs = 5000): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      return await readFile(file, "utf8");
    } catch {
      if (Date.now() > deadline) throw new Error(`timed out reading ${file}`);
      await delay(10);
    }
  }
}

describe("whisper-cli arguments", () => {
  it("asks for language, VAD, prompt and JSON output without dropping timestamps", () => {
    const args = whisperCliArgs({
      modelPath: "/models/whisper.bin",
      vadModelPath: "/models/silero.bin",
      wavPath: "/private/recording.wav",
      outputBase: "/private/result",
      prompt: "TLH, chezmoi.",
    });
    expect(args).toEqual([
      "-m",
      "/models/whisper.bin",
      "-f",
      "/private/recording.wav",
      "-l",
      "en",
      "--vad",
      "-vm",
      "/models/silero.bin",
      "--prompt",
      "TLH, chezmoi.",
      "-oj",
      "-of",
      "/private/result",
      "-np",
    ]);
    expect(args).not.toContain("-nt");
  });

  it("omits the prompt flag when there is no prompt", () => {
    const args = whisperCliArgs({
      modelPath: "/models/whisper.bin",
      vadModelPath: "/models/silero.bin",
      wavPath: "/private/recording.wav",
      outputBase: "/private/result",
      prompt: null,
    });
    expect(args).not.toContain("--prompt");
  });
});

describe.skipIf(process.platform === "win32")("whisper-cli process", () => {
  it("runs the helper to completion", async () => {
    const dir = await temporaryDir();
    const binaryPath = await createFakeWhisperCli(dir, {
      transcript: whisperOutputFor([" a short transcript"]),
    });
    const outputBase = path.join(dir, "result");

    await runWhisperCli({
      binaryPath,
      args: whisperCliArgs({
        modelPath: "/models/whisper.bin",
        vadModelPath: "/models/silero.bin",
        wavPath: "/private/recording.wav",
        outputBase,
        prompt: null,
      }),
      signal: new AbortController().signal,
    });

    expect(JSON.parse(await waitForFile(`${outputBase}.json`))).toEqual(
      whisperOutputFor([" a short transcript"]),
    );
  });

  it("reports a failed helper without quoting its output", async () => {
    const dir = await temporaryDir();
    const binaryPath = await createFakeWhisperCli(dir, { exitCode: 3 });

    const run = runWhisperCli({
      binaryPath,
      args: ["-of", path.join(dir, "result")],
      signal: new AbortController().signal,
    });

    await expect(run).rejects.toBeInstanceOf(WhisperRunError);
    await expect(run).rejects.toThrow(WHISPER_RUN_FAILED_MESSAGE);
  });

  it("kills the helper with SIGTERM when the request is cancelled", async () => {
    const dir = await temporaryDir();
    const outputBase = path.join(dir, "result");
    const binaryPath = await createFakeWhisperCli(dir, { delayMs: 30_000 });
    const controller = new AbortController();
    const reason = new Error("cancelled");
    const helpers = experimental_trackChildProcesses();
    onTestFinished(() => {
      helpers.killRunning();
      helpers.dispose();
    });
    const run = runWhisperCli({
      binaryPath,
      args: ["-of", outputBase],
      signal: controller.signal,
    });

    await waitForFile(`${outputBase}.pid`);
    controller.abort(reason);

    await expect(run).rejects.toBe(reason);
    await helpers.waitForExit();
    expect(helpers.running()).toEqual([]);
    expect(whisperCliFor(helpers.children, outputBase).signalCode).toBe(
      "SIGTERM",
    );
  });

  it("escalates to SIGKILL when the helper ignores SIGTERM", async () => {
    const dir = await temporaryDir();
    const outputBase = path.join(dir, "result");
    const binaryPath = await createFakeWhisperCli(dir, {
      delayMs: 30_000,
      ignoreSigterm: true,
    });
    const controller = new AbortController();
    const helpers = experimental_trackChildProcesses();
    onTestFinished(() => {
      helpers.killRunning();
      helpers.dispose();
    });
    const run = runWhisperCli({
      binaryPath,
      args: ["-of", outputBase],
      signal: controller.signal,
      terminateGraceMs: 100,
    });

    await waitForFile(`${outputBase}.pid`);
    controller.abort(new Error("cancelled"));

    await expect(run).rejects.toThrow("cancelled");
    await helpers.waitForExit();
    expect(helpers.running()).toEqual([]);
    expect(whisperCliFor(helpers.children, outputBase).signalCode).toBe(
      "SIGKILL",
    );
  });

  it("never starts the helper for an already cancelled request", async () => {
    const dir = await temporaryDir();
    const outputBase = path.join(dir, "result");
    const binaryPath = await createFakeWhisperCli(dir);
    const controller = new AbortController();
    const reason = new Error("cancelled");
    controller.abort(reason);

    await expect(
      runWhisperCli({
        binaryPath,
        args: ["-of", outputBase],
        signal: controller.signal,
      }),
    ).rejects.toBe(reason);
    await expect(waitForFile(`${outputBase}.pid`, 200)).rejects.toThrow();
  });

  it("fails when the helper cannot be started at all", async () => {
    const dir = await temporaryDir();
    await expect(
      runWhisperCli({
        binaryPath: path.join(dir, "missing-whisper-cli"),
        args: [],
        signal: new AbortController().signal,
      }),
    ).rejects.toBeInstanceOf(WhisperRunError);
  });
});
