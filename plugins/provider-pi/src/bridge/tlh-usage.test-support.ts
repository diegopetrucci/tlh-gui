import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { vi } from "vitest";

const FAKE_TLH_SOURCE = `
const fs = require("node:fs");
const args = process.argv.slice(2);
const log = process.env.FAKE_TLH_LOG;
if (log) fs.appendFileSync(log, JSON.stringify(args) + "\\n");
const sleep = (ms) =>
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const command = args[0];
if (command === "version") {
  const payload = process.env.FAKE_TLH_VERSION_JSON;
  if (payload === undefined) {
    process.stderr.write("Unknown option: --json\\n");
    process.exit(1);
  }
  process.stdout.write(payload);
  process.exit(0);
}
if (command === "usage") {
  const delay = Number(process.env.FAKE_TLH_USAGE_DELAY_MS || "0");
  if (delay > 0) sleep(delay);
  const exitCode = Number(process.env.FAKE_TLH_USAGE_EXIT_CODE || "0");
  if (exitCode !== 0) process.exit(exitCode);
  process.stdout.write(process.env.FAKE_TLH_USAGE_JSON || "{}");
  process.exit(0);
}
process.exit(1);
`;

export interface FakeTlhExecutables {
  calls(): string[][];
  uninstall(): void;
}

export function installFakeTlh(): FakeTlhExecutables {
  const root = mkdtempSync(join(tmpdir(), "bb-pi-fake-tlh-"));
  const binDir = join(root, "bin");
  const logPath = join(root, "calls.log");
  mkdirSync(binDir);
  for (const name of ["tlh", "tlh-main"]) {
    const file = join(binDir, name);
    writeFileSync(file, `#!${process.execPath}\n${FAKE_TLH_SOURCE}`);
    chmodSync(file, 0o755);
  }
  vi.stubEnv("PATH", `${binDir}${delimiter}${process.env.PATH ?? ""}`);
  vi.stubEnv("FAKE_TLH_LOG", logPath);
  return {
    calls() {
      if (!existsSync(logPath)) return [];
      return readFileSync(logPath, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as string[]);
    },
    uninstall() {
      rmSync(root, { recursive: true, force: true });
    },
  };
}
