import type { ChildProcess } from "node:child_process";
import { chmod, writeFile } from "node:fs/promises";
import path from "node:path";

export interface FakeWhisperCliOptions {
  readonly transcript?: unknown;
  readonly exitCode?: number;
  readonly delayMs?: number;
  readonly ignoreSigterm?: boolean;
}

const SCRIPT_NAME = "fake-whisper-cli";
const SCRIPT_MODE = 0o755;

function scriptSource(options: FakeWhisperCliOptions): string {
  const transcript = JSON.stringify(
    JSON.stringify(options.transcript ?? { transcription: [] }),
  );
  const exitCode = options.exitCode ?? 0;
  const delayMs = options.delayMs ?? 0;
  const ignoreSigterm = options.ignoreSigterm === true;
  return [
    `#!${process.execPath}`,
    'const fs = require("node:fs");',
    "const args = process.argv.slice(2);",
    'const outputBase = args[args.indexOf("-of") + 1];',
    ignoreSigterm ? 'process.on("SIGTERM", () => {});' : "",
    "fs.writeFileSync(`${outputBase}.pid`, String(process.pid));",
    "fs.writeFileSync(`${outputBase}.argv.json`, JSON.stringify(args));",
    "fs.appendFileSync(`${outputBase}.calls`, `${Date.now()} ${process.pid} start\\n`);",
    "setTimeout(() => {",
    `  fs.writeFileSync(\`\${outputBase}.json\`, ${transcript});`,
    "  fs.appendFileSync(`${outputBase}.calls`, `${Date.now()} ${process.pid} end\\n`);",
    `  process.exit(${exitCode});`,
    `}, ${delayMs});`,
    "",
  ]
    .filter((line) => line !== "")
    .join("\n");
}

export async function createFakeWhisperCli(
  dir: string,
  options: FakeWhisperCliOptions = {},
): Promise<string> {
  const scriptPath = path.join(dir, SCRIPT_NAME);
  await writeFile(scriptPath, scriptSource(options), { mode: SCRIPT_MODE });
  await chmod(scriptPath, SCRIPT_MODE);
  return scriptPath;
}

export function whisperCliFor(
  children: readonly ChildProcess[],
  outputBase: string,
): ChildProcess {
  const [child] = children.filter((candidate) =>
    candidate.spawnargs.includes(outputBase),
  );
  if (child === undefined)
    throw new Error("the whisper helper was not spawned");
  return child;
}

export function whisperOutputFor(texts: readonly string[]): unknown {
  return {
    systeminfo: "WHISPER : MTL : EMBED_LIBRARY = 1",
    params: { language: "en", translate: false },
    result: { language: "en" },
    transcription: texts.map((text) => ({ text })),
  };
}
