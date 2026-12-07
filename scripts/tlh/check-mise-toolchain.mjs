#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));

function readText(file) {
  try {
    return readFileSync(join(root, file), "utf8");
  } catch {
    return undefined;
  }
}

function readPins() {
  const node = (readText(".nvmrc") ?? "").trim();
  if (node === "")
    throw new Error(".nvmrc is missing or does not pin a Node version.");

  const manifestText = readText("package.json");
  if (manifestText === undefined) throw new Error("package.json is missing.");
  let manifest;
  try {
    manifest = JSON.parse(manifestText);
  } catch (error) {
    throw new Error(`package.json is not valid JSON: ${error.message}`);
  }

  const packageManager = manifest.packageManager;
  if (
    typeof packageManager !== "string" ||
    !packageManager.startsWith("pnpm@") ||
    packageManager.length === "pnpm@".length
  )
    throw new Error(
      `package.json "packageManager" must pin pnpm as "pnpm@<version>" (found ${JSON.stringify(packageManager)}).`,
    );

  return { node, pnpm: packageManager.slice("pnpm@".length) };
}

function main() {
  let pins;
  try {
    pins = readPins();
  } catch (error) {
    console.error(`mise toolchain check FAILED: ${error.message}`);
    return 1;
  }

  const expected = `[tools]\nnode = "${pins.node}"\npnpm = "${pins.pnpm}"\n`;
  const actual = readText("mise.toml");
  if (actual === expected) {
    console.log(
      `mise toolchain check OK: mise.toml pins node ${pins.node} and pnpm ${pins.pnpm}.`,
    );
    return 0;
  }

  console.error(
    `mise toolchain check FAILED: mise.toml must be exactly the three lines below, so mise selects a Node and pnpm version in every worktree. Keep it tools-only: other sections such as [settings] or [env] make mise ask for trust in every directory, and each worktree is a new directory.\n\nExpected:\n${expected}\nFound:\n${actual ?? "(mise.toml is missing)\n"}`,
  );
  return 1;
}

process.exit(main());
