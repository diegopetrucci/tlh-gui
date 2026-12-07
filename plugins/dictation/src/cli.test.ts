import { createHash, randomBytes } from "node:crypto";
import * as fs from "node:fs/promises";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import {
  createFakePluginHost,
  type FakePluginHost,
} from "@get-bb/plugin-sdk/testing";
import { afterEach, describe, expect, it } from "vitest";
import { DICTATION_STATUS_TAG } from "./contract.js";
import type { DictationModelRole, PinnedModelFile } from "./models.js";
import { createDictationPlugin } from "./plugin.js";
import {
  NOT_DOWNLOADED_MESSAGE,
  READY_MESSAGE,
  UNSUPPORTED_MESSAGE,
} from "./status.js";

const PLUGIN_ID = "dictation";
const WHISPER_BYTES = randomBytes(3072);
const VAD_BYTES = randomBytes(1024);

interface ServedFile {
  name: string;
  bytes: Buffer;
}

const temporaryDirs: string[] = [];
const cleanup: (() => Promise<void>)[] = [];

afterEach(async () => {
  await Promise.all(cleanup.splice(0).map((fn) => fn()));
  await Promise.all(
    temporaryDirs
      .splice(0)
      .map((dir) => fs.rm(dir, { recursive: true, force: true })),
  );
});

async function temporaryDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "dictation-cli-"));
  temporaryDirs.push(dir);
  return dir;
}

async function startServer(files: readonly ServedFile[]): Promise<string> {
  const server = createServer(
    (request: IncomingMessage, response: ServerResponse) => {
      const name = decodeURIComponent((request.url ?? "/").replace(/^\//u, ""));
      const file = files.find((candidate) => candidate.name === name);
      if (file === undefined) {
        response.writeHead(404);
        response.end();
        return;
      }
      response.writeHead(200, { "content-length": String(file.bytes.length) });
      response.end(file.bytes);
    },
  );
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  cleanup.push(
    () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  );
  const address = server.address() as AddressInfo;
  return `http://127.0.0.1:${address.port}`;
}

function modelFile(
  baseUrl: string,
  role: DictationModelRole,
  name: string,
  bytes: Buffer,
  revision: string,
  servedBytes: Buffer = bytes,
): PinnedModelFile {
  return {
    role,
    name,
    url: `${baseUrl}/${name}`,
    revision,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    sizeBytes: bytes.length,
  };
}

async function activate(
  models: readonly PinnedModelFile[],
): Promise<FakePluginHost> {
  const dataDir = await temporaryDir();
  const host = createFakePluginHost({ pluginId: PLUGIN_ID, dataDir });
  cleanup.push(() => host.harness.dispose());
  createDictationPlugin({
    models,
    platform: "darwin",
    arch: "arm64",
    findHelper: async () => "/Applications/tlh desktop.app/whisper-cli",
  })(host.bb);
  return host;
}

async function servedModels(): Promise<PinnedModelFile[]> {
  const baseUrl = await startServer([
    { name: "whisper.bin", bytes: WHISPER_BYTES },
    { name: "vad.bin", bytes: VAD_BYTES },
  ]);
  return [
    modelFile(baseUrl, "whisper", "whisper.bin", WHISPER_BYTES, "revision-a"),
    modelFile(baseUrl, "vad", "vad.bin", VAD_BYTES, "revision-b"),
  ];
}

describe("bb dictation CLI", () => {
  it("reports, downloads and removes the models through the plugin CLI", async () => {
    const host = await activate(await servedModels());

    const status = await host.harness.runCli(["status"]);
    expect(status).toMatchObject({
      exitCode: 0,
      stdout: NOT_DOWNLOADED_MESSAGE,
    });

    const download = await host.harness.runCli(["download"]);
    expect(download).toMatchObject({
      exitCode: 0,
      stdout: READY_MESSAGE,
    });
    expect(
      host.harness.inspection.experimental_rpcInvalidations,
    ).toContainEqual([DICTATION_STATUS_TAG]);

    const ready = await host.harness.runCli(["status", "--json"]);
    expect(JSON.parse(ready.stdout)).toEqual({
      state: "ready",
      message: READY_MESSAGE,
    });

    const removed = await host.harness.runCli(["remove"]);
    expect(removed).toMatchObject({
      exitCode: 0,
      stdout: NOT_DOWNLOADED_MESSAGE,
    });

    const afterRemoval = await host.harness.runCli(["status", "--json"]);
    expect(JSON.parse(afterRemoval.stdout)).toMatchObject({
      state: "not-downloaded",
    });
  });

  it("fails with a clear message when a digest does not match", async () => {
    const baseUrl = await startServer([
      { name: "whisper.bin", bytes: Buffer.alloc(WHISPER_BYTES.length, 7) },
    ]);
    const models = [
      modelFile(baseUrl, "whisper", "whisper.bin", WHISPER_BYTES, "revision-a"),
    ];
    const host = await activate(models);

    const download = await host.harness.runCli(["download"]);
    expect(download.exitCode).toBe(1);
    expect(download.stderr).toContain("does not match its pinned SHA-256");
    expect(download.stdout).toBe("");

    const status = await host.harness.runCli(["status", "--json"]);
    expect(JSON.parse(status.stdout)).toMatchObject({
      state: "not-downloaded",
    });
  });

  it("reports an unsupported platform", async () => {
    const dataDir = await temporaryDir();
    const host = createFakePluginHost({ pluginId: PLUGIN_ID, dataDir });
    cleanup.push(() => host.harness.dispose());
    createDictationPlugin({ platform: "linux", arch: "x64" })(host.bb);

    const status = await host.harness.runCli(["status"]);
    expect(status).toMatchObject({ exitCode: 0, stdout: UNSUPPORTED_MESSAGE });
  });
});

describe("dictation RPC", () => {
  it("serves the same operations the CLI and the settings page call", async () => {
    const host = await activate(await servedModels());

    await expect(host.harness.callRpc("getStatus")).resolves.toEqual({
      state: "not-downloaded",
      message: NOT_DOWNLOADED_MESSAGE,
      totalBytes: WHISPER_BYTES.length + VAD_BYTES.length,
    });
    await expect(host.harness.callRpc("download")).resolves.toEqual({
      state: "ready",
      message: READY_MESSAGE,
    });
    await expect(host.harness.callRpc("getStatus")).resolves.toEqual({
      state: "ready",
      message: READY_MESSAGE,
    });
    await expect(host.harness.callRpc("remove")).resolves.toEqual({
      state: "not-downloaded",
      message: NOT_DOWNLOADED_MESSAGE,
      totalBytes: WHISPER_BYTES.length + VAD_BYTES.length,
    });
  });

  it("reports the model status through the Whisper AI service", async () => {
    const host = await activate(await servedModels());
    const [service] = host.harness.registrations.aiServiceRegistrations;
    if (service === undefined) throw new Error("expected a registered service");

    await expect(service.status?.()).resolves.toEqual({
      ready: false,
      message: NOT_DOWNLOADED_MESSAGE,
    });
    await host.harness.callRpc("download");
    await expect(service.status?.()).resolves.toEqual({ ready: true });
  });

  it("registers the dictation CLI command and the model RPC methods", async () => {
    const host = await activate(await servedModels());

    expect(host.harness.registrations.cli?.name).toBe("dictation");
    expect(
      host.harness.registrations.cli?.commands.map((command) => command.name),
    ).toEqual(["status", "download", "remove"]);
    expect(host.harness.registrations.rpcMethods).toEqual([
      "getStatus",
      "download",
      "remove",
    ]);
  });
});
