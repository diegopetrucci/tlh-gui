import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  downloadVerifiedSourceTarball,
  sha256File,
  WHISPER_CPP_SOURCE_SHA256,
  WHISPER_CPP_SOURCE_URL,
  WHISPER_CPP_TEST_AUDIO_MEMBER,
  WHISPER_CPP_TEST_MODEL_MEMBER,
} from "./whisper-cpp-source.mjs";

const PROGRAM_NAME = "smoke-whisper-cli";
const TARBALL_FILE_NAME = "whisper.cpp.tar.gz";
const RUN_TIMEOUT_MS = 10 * 60 * 1000;
const OUTPUT_TAIL_LINES = 30;
const METAL_DEVICE_PATTERN = /ggml_metal_device_init: GPU name:/;
const METAL_LIBRARY_PATTERN =
  /ggml_metal_library_init: using embedded metal library/;
const PROCESSING_PATTERN = /^main: processing '/m;

const USAGE = `Usage:
  node scripts/smoke-whisper-cli.mjs --helper <path> [--stamp <path>] [--cache-dir <dir>]

Runs the built whisper-cli helper from a fresh temporary directory against
whisper.cpp's tiny test model and the jfk.wav sample from the source tarball
pinned in scripts/whisper-cpp-source.mjs, and fails unless the helper exits 0
with the Metal device and the embedded Metal library initialised.

--helper     whisper-cli to run, for example native/bin/whisper-cli or the
             helper inside a packaged app.
--stamp      native/build.json to require first. The run fails when it does not
             record a build for this machine, so a skipped build cannot pass.
--cache-dir  Where the verified tarball, its tiny test model and jfk.wav are
             kept between runs. Defaults to a per-user temporary directory.`;

function fail(message) {
  throw new Error(`${PROGRAM_NAME}: ${message}`);
}

function parseArgs(argv) {
  const parsed = { cacheDir: null, help: false, helper: null, stamp: null };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--help" || arg === "-h") {
      parsed.help = true;
      continue;
    }
    if (arg !== "--helper" && arg !== "--stamp" && arg !== "--cache-dir") {
      fail(`unknown option ${arg}`);
    }
    const value = argv[index + 1];
    if (value === undefined || value.startsWith("--")) {
      fail(`${arg} requires a path`);
    }
    index += 1;
    if (arg === "--helper") parsed.helper = value;
    if (arg === "--stamp") parsed.stamp = value;
    if (arg === "--cache-dir") parsed.cacheDir = value;
  }
  return parsed;
}

async function isFile(filePath) {
  try {
    return (await stat(filePath)).isFile();
  } catch {
    return false;
  }
}

async function requireBuiltStamp(stampPath) {
  let stamp;
  try {
    stamp = JSON.parse(await readFile(stampPath, "utf8"));
  } catch (error) {
    fail(
      `cannot read ${stampPath} (${error instanceof Error ? error.message : String(error)}); run pnpm exec turbo run build:whisper-cli --filter=bb-plugin-dictation`,
    );
  }
  if (stamp === null || typeof stamp !== "object") {
    fail(`${stampPath} is not a native build stamp`);
  }
  if (stamp.outcome !== "built") {
    fail(
      `${stampPath} records outcome ${String(stamp.outcome)} (${String(stamp.reason ?? "no reason recorded")}), so the helper is not built. CMake and a darwin-arm64 toolchain are required on this machine; run pnpm exec turbo run build:whisper-cli --filter=bb-plugin-dictation --force`,
    );
  }
  const host = `${process.platform}-${process.arch}`;
  if (stamp.target !== host) {
    fail(
      `${stampPath} records a build for ${String(stamp.target)}, but this machine is ${host}`,
    );
  }
}

async function requireHelper(helperPath) {
  if (!(await isFile(helperPath))) {
    fail(`${helperPath} is not a file`);
  }
  const { mode } = await stat(helperPath);
  if ((mode & 0o111) === 0) {
    fail(`${helperPath} is not executable (mode ${mode.toString(8)})`);
  }
  console.log(`${PROGRAM_NAME}: running ${path.resolve(helperPath)}`);
}

function runCommand(command, args, options) {
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, options.timeoutMs);
    child.on("error", (error) => {
      clearTimeout(timer);
      resolve({ exitCode: null, stderr, stdout, timedOut, error });
    });
    child.on("close", (exitCode) => {
      clearTimeout(timer);
      resolve({ error: undefined, exitCode, stderr, stdout, timedOut });
    });
  });
}

function tailOf(text) {
  return text.trim().split("\n").slice(-OUTPUT_TAIL_LINES).join("\n");
}

async function runCaptured(command, args, label) {
  const result = await runCommand(command, args, {
    cwd: undefined,
    timeoutMs: RUN_TIMEOUT_MS,
  });
  if (result.exitCode === 0) return result;
  const status = result.error
    ? result.error.message
    : result.timedOut
      ? `timed out after ${RUN_TIMEOUT_MS} ms`
      : `exit code ${result.exitCode ?? "unknown"}`;
  fail(
    `${label} failed (${command}: ${status})\n${tailOf(`${result.stderr}\n${result.stdout}`)}`,
  );
}

async function ensureFixtures(cacheDir) {
  const modelPath = path.join(cacheDir, WHISPER_CPP_TEST_MODEL_MEMBER);
  const audioPath = path.join(cacheDir, WHISPER_CPP_TEST_AUDIO_MEMBER);
  await mkdir(cacheDir, { recursive: true });
  if ((await isFile(modelPath)) && (await isFile(audioPath))) {
    return { audioPath, modelPath };
  }
  const tarballPath = path.join(cacheDir, TARBALL_FILE_NAME);
  const tarballVerified =
    (await isFile(tarballPath)) &&
    (await sha256File(tarballPath)) === WHISPER_CPP_SOURCE_SHA256;
  if (!tarballVerified) {
    console.log(`${PROGRAM_NAME}: downloading ${WHISPER_CPP_SOURCE_URL}`);
    await downloadVerifiedSourceTarball(tarballPath);
  }
  await runCaptured(
    "tar",
    [
      "-xzf",
      tarballPath,
      "-C",
      cacheDir,
      WHISPER_CPP_TEST_MODEL_MEMBER,
      WHISPER_CPP_TEST_AUDIO_MEMBER,
    ],
    "extracting the tiny test model",
  );
  for (const filePath of [modelPath, audioPath]) {
    if (!(await isFile(filePath))) {
      fail(`${filePath} is missing after extracting ${WHISPER_CPP_SOURCE_URL}`);
    }
  }
  return { audioPath, modelPath };
}

function requireOutputLine(output, pattern, description) {
  const line = output
    .split("\n")
    .map((entry) => entry.trim())
    .find((entry) => pattern.test(entry));
  if (line === undefined) {
    fail(`the helper never reported ${description}\n${tailOf(output)}`);
  }
  console.log(`  ok  ${description}: ${line}`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(USAGE);
    return;
  }
  if (args.helper === null) {
    fail(`--helper is required\n\n${USAGE}`);
  }
  if (args.stamp !== null) await requireBuiltStamp(args.stamp);
  await requireHelper(args.helper);
  const cacheDir =
    args.cacheDir ?? path.join(os.tmpdir(), "dictation-whisper-smoke");
  const fixtures = await ensureFixtures(cacheDir);
  const runDir = await mkdtemp(path.join(os.tmpdir(), "dictation-smoke-"));
  try {
    const result = await runCommand(
      path.resolve(args.helper),
      ["-m", fixtures.modelPath, "-f", fixtures.audioPath, "-l", "en", "-nt"],
      { cwd: runDir, timeoutMs: RUN_TIMEOUT_MS },
    );
    const output = `${result.stdout}\n${result.stderr}`;
    if (result.exitCode !== 0) {
      const status = result.error
        ? result.error.message
        : result.timedOut
          ? `timed out after ${RUN_TIMEOUT_MS} ms`
          : `exit code ${result.exitCode ?? "unknown"}`;
      fail(
        `the helper did not transcribe ${fixtures.audioPath} from ${runDir} (${status})\n${tailOf(output)}`,
      );
    }
    console.log(`  ok  exited 0 from ${runDir}, outside any build tree`);
    requireOutputLine(output, METAL_DEVICE_PATTERN, "a Metal device");
    requireOutputLine(
      output,
      METAL_LIBRARY_PATTERN,
      "the embedded Metal library",
    );
    requireOutputLine(
      output,
      PROCESSING_PATTERN,
      "decoded audio to transcribe",
    );
  } finally {
    await rm(runDir, { force: true, recursive: true });
  }
  console.log(`${PROGRAM_NAME}: passed`);
}

try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
