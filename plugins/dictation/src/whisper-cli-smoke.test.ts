import { spawn } from "node:child_process";
import { chmod, mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

const SCRIPT_PATH = path.join(
  import.meta.dirname,
  "..",
  "scripts",
  "smoke-whisper-cli.mjs",
);

interface SmokeResult {
  readonly code: number | null;
  readonly stderr: string;
  readonly stdout: string;
}

function runSmoke(args: readonly string[]): Promise<SmokeResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [SCRIPT_PATH, ...args], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", reject);
    child.on("close", (code) => {
      resolve({ code, stderr, stdout });
    });
  });
}

async function temporaryDirectory(): Promise<string> {
  return mkdtemp(path.join(os.tmpdir(), "dictation-smoke-test-"));
}

describe("whisper-cli smoke script", () => {
  it("refuses a stamp that records a skipped build", async () => {
    const dir = await temporaryDirectory();
    const stampPath = path.join(dir, "build.json");
    await writeFile(
      stampPath,
      `${JSON.stringify({
        target: "darwin-arm64",
        outcome: "skipped",
        reason: "CMake is not installed",
      })}\n`,
    );

    const result = await runSmoke([
      "--stamp",
      stampPath,
      "--helper",
      path.join(dir, "whisper-cli"),
    ]);

    expect(result.code).toBe(1);
    expect(result.stderr).toContain("records outcome skipped");
    expect(result.stderr).toContain("CMake is not installed");
  });

  it("refuses a helper without an executable bit", async () => {
    const dir = await temporaryDirectory();
    const helperPath = path.join(dir, "whisper-cli");
    await writeFile(helperPath, "");
    await chmod(helperPath, 0o644);

    const result = await runSmoke([
      "--helper",
      helperPath,
      "--cache-dir",
      path.join(dir, "cache"),
    ]);

    expect(result.code).toBe(1);
    expect(result.stderr).toContain("is not executable");
  });

  it("prints usage for --help", async () => {
    const result = await runSmoke(["--help"]);

    expect(result.code).toBe(0);
    expect(result.stdout).toContain("--cache-dir");
    expect(result.stdout).toContain("--stamp");
  });
});
