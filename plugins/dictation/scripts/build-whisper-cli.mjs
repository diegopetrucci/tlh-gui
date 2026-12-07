import { spawn } from "node:child_process";
import { chmod, copyFile, mkdir, mkdtemp, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  helperSkipRequested,
  hostTarget,
  nativeBinaryPath,
  nativeDir,
  SKIP_HELPER_ENV,
  SUPPORTED_TARGET,
  writeNativeStamp,
} from "./native-stamp.mjs";
import {
  downloadVerifiedSourceTarball,
  WHISPER_CPP_SOURCE_SHA256,
  WHISPER_CPP_SOURCE_URL,
  WHISPER_CPP_TAG,
} from "./whisper-cpp-source.mjs";

const PLUGIN_ROOT = path.resolve(import.meta.dirname, "..");
const CMAKE_HINT = [
  `whisper-cli: building the dictation helper on ${SUPPORTED_TARGET} needs CMake, and \`cmake\` is not on PATH.`,
  "Install CMake with: brew install cmake",
  `To build without the helper, set ${SKIP_HELPER_ENV}=1.`,
].join("\n");
const CMAKE_CONFIGURE_FLAGS = [
  "-DCMAKE_BUILD_TYPE=Release",
  "-DBUILD_SHARED_LIBS=OFF",
  "-DGGML_METAL=ON",
  "-DGGML_METAL_EMBED_LIBRARY=ON",
  "-DGGML_NATIVE=OFF",
  "-DGGML_CCACHE=OFF",
  "-DCMAKE_OSX_ARCHITECTURES=arm64",
  "-DCMAKE_OSX_DEPLOYMENT_TARGET=13.0",
  "-DWHISPER_BUILD_IS_DEV=OFF",
  "-DWHISPER_BUILD_TESTS=OFF",
  "-DWHISPER_BUILD_EXAMPLES=ON",
  "-DWHISPER_BUILD_SERVER=OFF",
];

function firstLine(text) {
  const line = text
    .split("\n")
    .map((entry) => entry.trim())
    .find(Boolean);
  return line === undefined ? undefined : line;
}

function spawnCapture(command, args) {
  return new Promise((resolve) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", (error) => {
      resolve({ error, exitCode: null, stderr, stdout });
    });
    child.on("close", (exitCode) => {
      resolve({ error: undefined, exitCode, stderr, stdout });
    });
  });
}

async function runOrThrow(command, args, step) {
  const result = await spawnCapture(command, args);
  if (result.exitCode === 0) return result;
  const detail = `${result.stderr.trim()}\n${result.stdout.trim()}`.trim();
  const tail = detail.split("\n").slice(-20).join("\n");
  const status =
    result.error === undefined
      ? `exit code ${result.exitCode ?? "unknown"}`
      : result.error.message;
  throw new Error(
    `whisper-cli: ${step} failed (${command}: ${status})${tail === "" ? "" : `\n${tail}`}`,
  );
}

async function cmakeVersion() {
  const result = await spawnCapture("cmake", ["--version"]);
  if (result.exitCode !== 0) return undefined;
  return firstLine(result.stdout);
}

async function toolVersion(command, args) {
  const result = await spawnCapture(command, args);
  if (result.exitCode !== 0) return null;
  return firstLine(result.stdout) ?? null;
}

async function skipBuild(reason) {
  await rm(nativeDir(PLUGIN_ROOT), { recursive: true, force: true });
  await writeNativeStamp(PLUGIN_ROOT, {
    target: hostTarget(),
    outcome: "skipped",
    reason,
  });
  console.log(`whisper-cli: skipping build (${reason})`);
}

async function buildWhisperCli() {
  const workDir = await mkdtemp(path.join(os.tmpdir(), "dictation-whisper-"));
  try {
    const tarballPath = path.join(workDir, "whisper.cpp.tar.gz");
    const sourceDir = path.join(workDir, "source");
    const buildDir = path.join(workDir, "build");
    await mkdir(sourceDir, { recursive: true });
    await downloadVerifiedSourceTarball(tarballPath);
    await runOrThrow(
      "tar",
      ["-xzf", tarballPath, "-C", sourceDir, "--strip-components=1"],
      "extract",
    );
    await runOrThrow(
      "cmake",
      ["-S", sourceDir, "-B", buildDir, ...CMAKE_CONFIGURE_FLAGS],
      "configure",
    );
    await runOrThrow(
      "cmake",
      [
        "--build",
        buildDir,
        "--config",
        "Release",
        "--target",
        "whisper-cli",
        "--parallel",
        String(os.availableParallelism()),
      ],
      "build",
    );
    const target = nativeBinaryPath(PLUGIN_ROOT);
    await mkdir(path.dirname(target), { recursive: true });
    await copyFile(path.join(buildDir, "bin", "whisper-cli"), target);
    await chmod(target, 0o755);
    const { size } = await stat(target);
    return size;
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}

async function main() {
  const target = hostTarget();
  if (target !== SUPPORTED_TARGET) {
    await skipBuild(`needs ${SUPPORTED_TARGET}, running ${target}`);
    return;
  }
  if (helperSkipRequested()) {
    await skipBuild(`${SKIP_HELPER_ENV}=1`);
    return;
  }
  const cmake = await cmakeVersion();
  if (cmake === undefined) {
    console.error(CMAKE_HINT);
    process.exitCode = 1;
    return;
  }
  await rm(nativeDir(PLUGIN_ROOT), { recursive: true, force: true });
  const built = await buildWhisperCli();
  await writeNativeStamp(PLUGIN_ROOT, {
    target,
    outcome: "built",
    whisperCppTag: WHISPER_CPP_TAG,
    sourceUrl: WHISPER_CPP_SOURCE_URL,
    sourceSha256: WHISPER_CPP_SOURCE_SHA256,
    cmakeConfigureFlags: CMAKE_CONFIGURE_FLAGS,
    toolchain: {
      cmake,
      compiler: await toolVersion("clang", ["--version"]),
      sdk: await toolVersion("xcrun", ["--show-sdk-version"]),
    },
  });
  console.log(
    `whisper-cli: built native/bin/whisper-cli (whisper.cpp ${WHISPER_CPP_TAG}, ${(built / 1024 / 1024).toFixed(1)} MB)`,
  );
}

await main();
