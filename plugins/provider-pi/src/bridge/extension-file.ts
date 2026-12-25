import { createHash, randomUUID } from "node:crypto";
import {
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

function holdsSource(path: string, source: string): boolean {
  try {
    return readFileSync(path).equals(Buffer.from(source, "utf8"));
  } catch {
    return false;
  }
}

export function writeSharedExtensionFile(
  directory: string,
  source: string,
): string {
  const digest = createHash("sha256").update(source).digest("hex").slice(0, 16);
  const path = join(directory, `bb-pi-extension-${digest}.mjs`);
  if (holdsSource(path, source)) return path;
  mkdirSync(directory, { recursive: true });
  const stagedPath = `${path}.${randomUUID()}.tmp`;
  try {
    writeFileSync(stagedPath, source, { encoding: "utf8", flag: "wx" });
    renameSync(stagedPath, path);
  } catch (error) {
    rmSync(stagedPath, { force: true });
    throw error;
  }
  return path;
}
