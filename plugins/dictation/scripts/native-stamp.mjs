import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

export const NATIVE_DIR_NAME = "native";
export const STAMP_FILE_NAME = "build.json";
export const BINARY_RELATIVE_PATH = path.join("bin", "whisper-cli");
export const SUPPORTED_TARGET = "darwin-arm64";
export const SKIP_HELPER_ENV = "TLH_DICTATION_SKIP_HELPER";

export function hostTarget() {
  return `${process.platform}-${process.arch}`;
}

export function helperSkipRequested(env = process.env) {
  return env[SKIP_HELPER_ENV] === "1";
}

export function nativeDir(pluginRoot) {
  return path.join(pluginRoot, NATIVE_DIR_NAME);
}

export function nativeBinaryPath(pluginRoot) {
  return path.join(nativeDir(pluginRoot), BINARY_RELATIVE_PATH);
}

export function nativeStampPath(pluginRoot) {
  return path.join(nativeDir(pluginRoot), STAMP_FILE_NAME);
}

export async function writeNativeStamp(pluginRoot, stamp) {
  const stampPath = nativeStampPath(pluginRoot);
  await mkdir(path.dirname(stampPath), { recursive: true });
  await writeFile(stampPath, `${JSON.stringify(stamp, null, 2)}\n`);
}

export async function readNativeStamp(pluginRoot) {
  try {
    const parsed = JSON.parse(
      await readFile(nativeStampPath(pluginRoot), "utf8"),
    );
    return parsed !== null && typeof parsed === "object" ? parsed : undefined;
  } catch {
    return undefined;
  }
}
