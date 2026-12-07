import { chmod, copyFile, mkdir, stat } from "node:fs/promises";
import path from "node:path";
import {
  hostTarget,
  nativeBinaryPath,
  readNativeStamp,
  SUPPORTED_TARGET,
} from "./native-stamp.mjs";

const PLUGIN_ROOT = path.resolve(import.meta.dirname, "..");
const REBUILD_HINT =
  "pnpm exec turbo run build:whisper-cli --filter=bb-plugin-dictation --force";

async function isExecutableFile(filePath) {
  try {
    const stats = await stat(filePath);
    return stats.isFile() && (stats.mode & 0o111) !== 0;
  } catch {
    return false;
  }
}

const host = hostTarget();
const source = nativeBinaryPath(PLUGIN_ROOT);
const stamp = await readNativeStamp(PLUGIN_ROOT);

if (stamp === undefined) {
  throw new Error(
    `whisper-cli: native/build.json is missing, so the helper was never built for this checkout; run ${REBUILD_HINT}`,
  );
}

if (stamp.target !== host) {
  throw new Error(
    `whisper-cli: native/bin/whisper-cli was built for ${stamp.target} but this machine is ${host}; run ${REBUILD_HINT}`,
  );
}

if (stamp.outcome === "skipped") {
  const guidance =
    host === SUPPORTED_TARGET
      ? ` Install CMake with: brew install cmake and rebuild with: ${REBUILD_HINT}`
      : ` Rebuild with: ${REBUILD_HINT}`;
  console.log(
    `whisper-cli: helper not built for this machine (${String(stamp.reason)}); dictation will report that it is unavailable.${guidance}`,
  );
} else if (stamp.outcome === "built") {
  if (!(await isExecutableFile(source))) {
    throw new Error(
      `whisper-cli: native/build.json records a build for ${host} but native/bin/whisper-cli is missing or not executable; run ${REBUILD_HINT}`,
    );
  }
  const target = path.join(PLUGIN_ROOT, "dist", "bin", "whisper-cli");
  await mkdir(path.dirname(target), { recursive: true });
  await copyFile(source, target);
  await chmod(target, 0o755);
  console.log("whisper-cli: staged dist/bin/whisper-cli");
} else {
  throw new Error(
    `whisper-cli: native/build.json has an unknown outcome (${String(stamp.outcome)}); run ${REBUILD_HINT}`,
  );
}
