import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { BB_PI_EXTENSION_SOURCE } from "./bb-pi-extension.js";
import { experimental_providerBridge } from "./bridge.js";
import { type FakePiBridgeHarness, startFakePiBridge } from "./test-support.js";

let harness: FakePiBridgeHarness | undefined;
let root: string | undefined;

afterEach(async () => {
  await harness?.teardown();
  if (root !== undefined) rmSync(root, { recursive: true, force: true });
}, 90_000);

it("passes pi the extension file in the bridge data dir", async () => {
  root = mkdtempSync(join(tmpdir(), "bb-pi-extension-path-"));
  const dataDir = join(root, "data");
  const argvLogPath = join(root, "argv.log");
  experimental_providerBridge.start?.({
    pluginId: "provider-pi",
    dataDir,
    tempDir: join(root, "temp"),
  });
  vi.stubEnv("FAKE_PI_ARGV_LOG", argvLogPath);
  harness = await startFakePiBridge({
    prefix: "bb-pi-extension-path-workspace-",
    initialize: true,
  });

  const response = await harness.request(1, "model/list", {
    cwd: harness.workspaceDir,
  });

  expect(response.result).toMatchObject({ models: expect.any(Array) });
  const files = readdirSync(dataDir).filter((name) =>
    name.startsWith("bb-pi-extension"),
  );
  expect(files).toHaveLength(1);
  const extensionPath = join(dataDir, files[0]!);
  expect(readFileSync(extensionPath, "utf8")).toBe(BB_PI_EXTENSION_SOURCE);
  expect(readFileSync(argvLogPath, "utf8")).toContain(
    JSON.stringify(extensionPath),
  );
}, 90_000);
