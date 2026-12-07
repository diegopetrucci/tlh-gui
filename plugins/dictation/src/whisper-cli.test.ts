import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { findWhisperCli, whisperCliCandidates } from "./whisper-cli.js";

const tempRoots: string[] = [];

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "dictation-resolver-"));
  tempRoots.push(dir);
  return dir;
}

async function writeExecutable(filePath: string, mode: number): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, "#!/bin/sh\nexit 0\n");
  await chmod(filePath, mode);
}

afterEach(async () => {
  await Promise.all(
    tempRoots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

describe("whisper-cli resolver", () => {
  it("finds the helper staged beside the packaged server bundle", async () => {
    const moduleDir = await tempDir();
    const expected = whisperCliCandidates(moduleDir)[0];
    await writeExecutable(expected, 0o755);

    await expect(findWhisperCli(moduleDir)).resolves.toBe(expected);
  });

  it("finds the helper in a source checkout next to the plugin", async () => {
    const pluginRoot = await tempDir();
    const moduleDir = path.join(pluginRoot, "src");
    const expected = path.join(pluginRoot, "native", "bin", "whisper-cli");
    await writeExecutable(expected, 0o755);

    await expect(findWhisperCli(moduleDir)).resolves.toBe(expected);
  });

  it("reports missing when no candidate exists", async () => {
    const moduleDir = await tempDir();

    await expect(findWhisperCli(moduleDir)).resolves.toBeNull();
  });

  it("reports missing for a helper without execute permission", async () => {
    const moduleDir = await tempDir();
    await writeExecutable(whisperCliCandidates(moduleDir)[0], 0o644);

    await expect(findWhisperCli(moduleDir)).resolves.toBeNull();
  });

  it("reports missing when the candidate is a directory", async () => {
    const moduleDir = await tempDir();
    await mkdir(whisperCliCandidates(moduleDir)[0], { recursive: true });

    await expect(findWhisperCli(moduleDir)).resolves.toBeNull();
  });

  it("never resolves a helper from PATH", async () => {
    const moduleDir = await tempDir();
    const pathDir = await tempDir();
    await writeExecutable(path.join(pathDir, "whisper-cli"), 0o755);
    const originalPath = process.env.PATH;
    process.env.PATH = `${pathDir}${path.delimiter}${originalPath ?? ""}`;
    try {
      await expect(findWhisperCli(moduleDir)).resolves.toBeNull();
    } finally {
      process.env.PATH = originalPath;
    }
  });
});
