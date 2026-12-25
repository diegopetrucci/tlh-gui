import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { writeSharedExtensionFile } from "./extension-file.js";

let root: string;
let directory: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "bb-pi-extension-file-"));
  directory = join(root, "data");
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

it("returns the same path without rewriting an intact file", () => {
  const first = writeSharedExtensionFile(directory, "export default 1;\n");
  const past = new Date("2000-01-01T00:00:00Z");
  utimesSync(first, past, past);
  const { ino } = statSync(first);

  const second = writeSharedExtensionFile(directory, "export default 1;\n");

  expect(second).toBe(first);
  expect(basename(first)).toMatch(/^bb-pi-extension-[0-9a-f]{16}\.mjs$/u);
  expect(statSync(second).ino).toBe(ino);
  expect(statSync(second).mtimeMs).toBe(past.getTime());
  expect(readdirSync(directory)).toEqual([basename(first)]);
});

it("gives different source a different path and keeps the older file", () => {
  const older = writeSharedExtensionFile(directory, "export default 1;\n");
  const newer = writeSharedExtensionFile(directory, "export default 2;\n");

  expect(newer).not.toBe(older);
  expect(readFileSync(older, "utf8")).toBe("export default 1;\n");
  expect(readFileSync(newer, "utf8")).toBe("export default 2;\n");
  expect(readdirSync(directory).sort()).toEqual(
    [basename(older), basename(newer)].sort(),
  );
});

it("repairs a damaged file", () => {
  const path = writeSharedExtensionFile(directory, "export default 1;\n");
  writeFileSync(path, "export def");

  expect(writeSharedExtensionFile(directory, "export default 1;\n")).toBe(path);
  expect(readFileSync(path, "utf8")).toBe("export default 1;\n");
  expect(readdirSync(directory)).toEqual([basename(path)]);
});

it("removes its temp file when the file cannot be put in place", () => {
  const path = writeSharedExtensionFile(directory, "export default 1;\n");
  rmSync(path);
  mkdirSync(path);

  expect(() =>
    writeSharedExtensionFile(directory, "export default 1;\n"),
  ).toThrow();
  expect(readdirSync(directory)).toEqual([basename(path)]);
});
