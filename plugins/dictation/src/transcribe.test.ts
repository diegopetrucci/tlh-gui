import { mkdir, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { experimental_trackChildProcesses } from "@get-bb/plugin-sdk/testing";
import { afterEach, describe, expect, it, onTestFinished } from "vitest";
import type {
  DictationModelStore,
  DictationTranscriptionFiles,
} from "./model-store.js";
import {
  HELPER_MISSING_MESSAGE,
  NOT_DOWNLOADED_MESSAGE,
  type DictationStatus,
} from "./status.js";
import {
  createFakeWhisperCli,
  whisperCliFor,
  whisperOutputFor,
  type FakeWhisperCliOptions,
} from "./testing/fake-whisper-cli.js";
import {
  TRANSCRIPTION_FAILED_MESSAGE,
  createTranscriber,
  type Transcriber,
  type TranscriberDependencies,
} from "./transcribe.js";
import { WHISPER_OUTPUT_INVALID_MESSAGE } from "./whisper-output.js";
import { WHISPER_RUN_FAILED_MESSAGE } from "./whisper-runner.js";
import { runWhisperCli, type WhisperCliRunOptions } from "./whisper-runner.js";

const FIXTURE_DIR = path.join(import.meta.dirname, "audio", "__fixtures__");
const MODEL_FILES: DictationTranscriptionFiles = {
  whisperModelPath: "/models/whisper.bin",
  vadModelPath: "/models/silero.bin",
};
const VOCABULARY = ["TLH", "chezmoi", "Zephyrum"];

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

async function recording(name: string, type: string): Promise<File> {
  const bytes = await readFile(path.join(FIXTURE_DIR, name));
  return new File([bytes], name, { type });
}

type TranscriptionStore = Pick<
  DictationModelStore,
  "status" | "transcriptionFiles"
>;

function downloadingStatus(percent: number): DictationStatus {
  return {
    state: "downloading",
    message: `Downloading dictation models: ${percent}%`,
    percent,
    receivedBytes: percent,
    totalBytes: 100,
  };
}

function storeWith(args: {
  files?: DictationTranscriptionFiles | null;
  status?: DictationStatus;
}): TranscriptionStore {
  const files = args.files === undefined ? MODEL_FILES : args.files;
  const status =
    args.status ??
    (files === null
      ? {
          state: "not-downloaded",
          message: NOT_DOWNLOADED_MESSAGE,
          totalBytes: 574_926_293,
        }
      : { state: "ready", message: "On-device dictation is ready." });
  return {
    transcriptionFiles: async () => files,
    status: async () => status,
  };
}

interface Harness {
  readonly transcriber: Transcriber;
  readonly calls: WhisperCliRunOptions[];
  readonly dir: string;
  useHelper(binaryPath: string): void;
}

async function fakeHelper(
  dir: string,
  options: FakeWhisperCliOptions,
): Promise<string> {
  const binDir = path.join(dir, "bin");
  await mkdir(binDir, { recursive: true });
  return createFakeWhisperCli(binDir, options);
}

function harness(args: {
  dir: string;
  binaryPath: string;
  store?: TranscriptionStore;
  vocabulary?: readonly string[];
}): Harness {
  const calls: WhisperCliRunOptions[] = [];
  let binaryPath = args.binaryPath;
  const deps: TranscriberDependencies = {
    store: args.store ?? storeWith({}),
    vocabulary: async () => args.vocabulary ?? VOCABULARY,
    findHelper: async () => binaryPath,
    runWhisper: async (options) => {
      calls.push(options);
      await runWhisperCli(options);
    },
    tempDir: args.dir,
  };
  return {
    transcriber: createTranscriber(deps),
    calls,
    dir: args.dir,
    useHelper(next: string): void {
      binaryPath = next;
    },
  };
}

function outputBaseOf(call: WhisperCliRunOptions): string {
  return call.args[call.args.indexOf("-of") + 1] ?? "";
}

function promptOf(call: WhisperCliRunOptions): string {
  return call.args[call.args.indexOf("--prompt") + 1] ?? "";
}

async function waitForCall(
  calls: WhisperCliRunOptions[],
  timeoutMs = 5000,
): Promise<WhisperCliRunOptions> {
  const deadline = Date.now() + timeoutMs;
  while (calls.length === 0) {
    if (Date.now() > deadline) throw new Error("the helper never ran");
    await delay(5);
  }
  const [first] = calls;
  if (first === undefined) throw new Error("the helper never ran");
  return first;
}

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

describe("on-device transcription", () => {
  it("transcribes a WAV recording with the packaged helper", async () => {
    const dir = await temporaryDir();
    const test = harness({
      dir,
      binaryPath: await fakeHelper(dir, {
        transcript: whisperOutputFor([
          " rename the renewal job",
          " and open a pull request",
        ]),
      }),
    });

    await expect(
      test.transcriber(await recording("speech.wav", "audio/wav"), {
        signal: new AbortController().signal,
        hint: null,
      }),
    ).resolves.toBe("rename the renewal job and open a pull request");

    const [call] = test.calls;
    if (call === undefined) throw new Error("expected one helper run");
    expect(call.args).toEqual(
      expect.arrayContaining([
        "-m",
        MODEL_FILES.whisperModelPath,
        "-vm",
        MODEL_FILES.vadModelPath,
        "-l",
        "en",
        "-oj",
      ]),
    );
    expect(call.args).not.toContain("-nt");
    expect(promptOf(call)).toBe("TLH, chezmoi, Zephyrum.");
  });

  it("biases the decoder with the text before the cursor", async () => {
    const dir = await temporaryDir();
    const test = harness({
      dir,
      binaryPath: await fakeHelper(dir, {
        transcript: whisperOutputFor([" and then deploy it"]),
      }),
    });

    await test.transcriber(await recording("speech.wav", "audio/wav"), {
      signal: new AbortController().signal,
      hint: "the migration is ready,",
    });

    const [call] = test.calls;
    if (call === undefined) throw new Error("expected one helper run");
    expect(promptOf(call)).toBe(
      "TLH, chezmoi, Zephyrum. the migration is ready,",
    );
  });

  it("returns an empty transcript for a silent recording", async () => {
    const dir = await temporaryDir();
    const test = harness({
      dir,
      binaryPath: await fakeHelper(dir, {
        transcript: whisperOutputFor([]),
      }),
    });

    await expect(
      test.transcriber(await recording("silence.webm", "audio/webm"), {
        signal: new AbortController().signal,
        hint: null,
      }),
    ).resolves.toBe("");
  });

  it("removes its temporary files once the transcript is ready", async () => {
    const dir = await temporaryDir();
    const test = harness({
      dir,
      binaryPath: await fakeHelper(dir, {
        transcript: whisperOutputFor(["hello"]),
      }),
    });

    await test.transcriber(await recording("speech.wav", "audio/wav"), {
      signal: new AbortController().signal,
      hint: null,
    });

    await expect(readdir(dir)).resolves.toEqual(["bin"]);
  });

  it("refuses to transcribe before the models are downloaded", async () => {
    const dir = await temporaryDir();
    const test = harness({
      dir,
      binaryPath: await fakeHelper(dir, {
        transcript: whisperOutputFor(["hello"]),
      }),
      store: storeWith({ files: null }),
    });

    await expect(
      test.transcriber(await recording("speech.wav", "audio/wav"), {
        signal: new AbortController().signal,
        hint: null,
      }),
    ).rejects.toThrow(NOT_DOWNLOADED_MESSAGE);
    expect(test.calls).toHaveLength(0);
  });

  it("reports how far the download got when it is still running", async () => {
    const dir = await temporaryDir();
    const test = harness({
      dir,
      binaryPath: await fakeHelper(dir, {
        transcript: whisperOutputFor(["hello"]),
      }),
      store: storeWith({ files: null, status: downloadingStatus(40) }),
    });

    await expect(
      test.transcriber(await recording("speech.wav", "audio/wav"), {
        signal: new AbortController().signal,
        hint: null,
      }),
    ).rejects.toThrow("Downloading dictation models: 40%");
    expect(test.calls).toHaveLength(0);
  });

  it("refuses to transcribe when the helper is missing", async () => {
    const dir = await temporaryDir();
    const transcriber = createTranscriber({
      store: storeWith({}),
      vocabulary: async () => VOCABULARY,
      findHelper: async () => null,
      tempDir: dir,
    });

    await expect(
      transcriber(await recording("speech.wav", "audio/wav"), {
        signal: new AbortController().signal,
        hint: null,
      }),
    ).rejects.toThrow(HELPER_MISSING_MESSAGE);
    await expect(readdir(dir)).resolves.toEqual([]);
  });

  it("rejects a recording it cannot decode without starting the helper", async () => {
    const dir = await temporaryDir();
    const test = harness({
      dir,
      binaryPath: await fakeHelper(dir, {
        transcript: whisperOutputFor(["hello"]),
      }),
    });

    await expect(
      test.transcriber(await recording("speech.ogg", "audio/ogg"), {
        signal: new AbortController().signal,
        hint: null,
      }),
    ).rejects.toThrow(/unsupported recording format/iu);
    expect(test.calls).toHaveLength(0);
  });

  it("fails without echoing the prompt or the transcript", async () => {
    const dir = await temporaryDir();
    const test = harness({
      dir,
      binaryPath: await fakeHelper(dir, {
        transcript: whisperOutputFor(["private words"]),
        exitCode: 3,
      }),
    });

    const failure = await test
      .transcriber(await recording("speech.wav", "audio/wav"), {
        signal: new AbortController().signal,
        hint: null,
      })
      .catch((reason: unknown) => reason);

    expect(String(failure)).toContain(WHISPER_RUN_FAILED_MESSAGE);
    expect(String(failure)).not.toContain("TLH");
    expect(String(failure)).not.toContain("private words");
  });

  it("refuses a helper that produced no readable transcript", async () => {
    const dir = await temporaryDir();
    const test = harness({
      dir,
      binaryPath: await fakeHelper(dir, { transcript: "not an object" }),
    });

    await expect(
      test.transcriber(await recording("speech.wav", "audio/wav"), {
        signal: new AbortController().signal,
        hint: null,
      }),
    ).rejects.toThrow(WHISPER_OUTPUT_INVALID_MESSAGE);
  });

  it("kills the helper on cancel and transcribes the next recording", async () => {
    const dir = await temporaryDir();
    const hanging = await fakeHelper(dir, {
      transcript: whisperOutputFor(["first"]),
      delayMs: 30_000,
    });
    const quick = await fakeHelper(await temporaryDir(), {
      transcript: whisperOutputFor(["second"]),
    });
    const test = harness({ dir, binaryPath: hanging });
    const controller = new AbortController();
    const file = await recording("speech.wav", "audio/wav");
    const helpers = experimental_trackChildProcesses();
    onTestFinished(() => {
      helpers.killRunning();
      helpers.dispose();
    });

    const cancelled = test.transcriber(file, {
      signal: controller.signal,
      hint: null,
    });
    const first = await waitForCall(test.calls);
    const outputBase = outputBaseOf(first);
    await waitForFile(`${outputBase}.pid`);
    controller.abort(new Error("cancelled"));

    await expect(cancelled).rejects.toThrow("cancelled");
    await helpers.waitForExit();
    expect(helpers.running()).toEqual([]);
    expect(whisperCliFor(helpers.children, outputBase).signalCode).toBe(
      "SIGTERM",
    );

    test.useHelper(quick);
    await expect(
      test.transcriber(file, {
        signal: new AbortController().signal,
        hint: null,
      }),
    ).resolves.toBe("second");
    expect(test.calls).toHaveLength(2);
  });
});
