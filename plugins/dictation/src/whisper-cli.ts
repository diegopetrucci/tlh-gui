import { stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const WHISPER_CLI_BINARY_NAME = "whisper-cli";

function bundledModuleDir(): string {
  return path.dirname(fileURLToPath(import.meta.url));
}

export function whisperCliCandidates(moduleDir: string): readonly string[] {
  return [
    path.join(moduleDir, "bin", WHISPER_CLI_BINARY_NAME),
    path.join(moduleDir, "..", "native", "bin", WHISPER_CLI_BINARY_NAME),
  ];
}

export async function isExecutableFile(filePath: string): Promise<boolean> {
  try {
    const stats = await stat(filePath);
    return stats.isFile() && (stats.mode & 0o111) !== 0;
  } catch {
    return false;
  }
}

export async function findWhisperCli(
  moduleDir: string = bundledModuleDir(),
): Promise<string | null> {
  for (const candidate of whisperCliCandidates(moduleDir)) {
    if (await isExecutableFile(candidate)) return candidate;
  }
  return null;
}
