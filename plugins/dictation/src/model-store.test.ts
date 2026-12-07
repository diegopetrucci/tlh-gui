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
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createDictationModelStore,
  DictationModelError,
  MODELS_DIR_NAME,
  PARTIAL_FILE_SUFFIX,
  type DictationModelStore,
  type DictationModelStoreOptions,
} from "./model-store.js";
import type { DictationModelRole, PinnedModelFile } from "./models.js";
import {
  HELPER_MISSING_MESSAGE,
  NOT_DOWNLOADED_MESSAGE,
  READY_MESSAGE,
  UNSUPPORTED_MESSAGE,
} from "./status.js";

const PLUGIN_ID = "dictation";

interface ServedFile {
  name: string;
  bytes: Buffer;
}

interface ModelServer {
  baseUrl: string;
  requests: { path: string; range: string | null }[];
  close(): Promise<void>;
}

function sha256(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

async function startServer(
  handle: (
    request: IncomingMessage,
    response: ServerResponse,
  ) => void | Promise<void>,
): Promise<ModelServer> {
  const requests: { path: string; range: string | null }[] = [];
  const server = createServer((request, response) => {
    requests.push({
      path: request.url ?? "",
      range: request.headers.range ?? null,
    });
    void handle(request, response);
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    requests,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  };
}

function requestedName(request: IncomingMessage): string {
  return decodeURIComponent((request.url ?? "/").replace(/^\//u, ""));
}

function fileHandler(
  files: readonly ServedFile[],
  options: { range?: boolean } = {},
): (request: IncomingMessage, response: ServerResponse) => void {
  return (request, response) => {
    const name = requestedName(request);
    const file = files.find((candidate) => candidate.name === name);
    if (file === undefined) {
      response.writeHead(404);
      response.end();
      return;
    }
    const range = request.headers.range;
    if (range !== undefined && options.range !== false) {
      const start = Number(/^bytes=(\d+)-$/u.exec(range)?.[1] ?? 0);
      response.writeHead(206, {
        "content-range": `bytes ${start}-${file.bytes.length - 1}/${file.bytes.length}`,
        "content-length": String(file.bytes.length - start),
      });
      response.end(file.bytes.subarray(start));
      return;
    }
    response.writeHead(200, { "content-length": String(file.bytes.length) });
    response.end(file.bytes);
  };
}

function modelFor(
  server: ModelServer,
  role: DictationModelRole,
  name: string,
  bytes: Buffer,
  revision: string,
): PinnedModelFile {
  return {
    role,
    name,
    url: `${server.baseUrl}/${name}`,
    revision,
    sha256: sha256(bytes),
    sizeBytes: bytes.length,
  };
}

function modelsDirFor(
  dataDir: string,
  models: readonly PinnedModelFile[],
): string {
  return path.join(
    dataDir,
    "plugins",
    PLUGIN_ID,
    MODELS_DIR_NAME,
    models.map((model) => model.revision).join("-"),
  );
}

function storeFor(
  dataDir: string,
  models: readonly PinnedModelFile[],
  overrides: Partial<DictationModelStoreOptions> = {},
): DictationModelStore {
  return createDictationModelStore({
    dataDir,
    pluginId: PLUGIN_ID,
    models,
    platform: "darwin",
    arch: "arm64",
    findHelper: async () => "/Applications/tlh desktop.app/whisper-cli",
    ...overrides,
  });
}

const temporaryDirs: string[] = [];
const servers: ModelServer[] = [];

async function temporaryDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "dictation-"));
  temporaryDirs.push(dir);
  return dir;
}

async function trackServer(server: ModelServer): Promise<ModelServer> {
  servers.push(server);
  return server;
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()));
  await Promise.all(
    temporaryDirs
      .splice(0)
      .map((dir) => fs.rm(dir, { recursive: true, force: true })),
  );
});

async function statMode(file: string): Promise<number> {
  const stats = await fs.stat(file);
  return stats.mode & 0o777;
}

const WHISPER_BYTES = randomBytes(4096);
const VAD_BYTES = randomBytes(2048);

describe("dictation model status", () => {
  it("reports an unsupported platform and refuses to download", async () => {
    const dataDir = await temporaryDir();
    const store = storeFor(dataDir, [], { platform: "linux", arch: "x64" });
    await expect(store.status()).resolves.toEqual({
      state: "unsupported",
      message: UNSUPPORTED_MESSAGE,
    });
    expect(UNSUPPORTED_MESSAGE).toContain(
      "needs the tlh desktop app on an Apple Silicon Mac",
    );
    await expect(store.download()).rejects.toBeInstanceOf(DictationModelError);
  });

  it("reports a missing helper before it reports missing models", async () => {
    const dataDir = await temporaryDir();
    const store = storeFor(dataDir, [], { findHelper: async () => null });
    await expect(store.status()).resolves.toEqual({
      state: "helper-missing",
      message: HELPER_MISSING_MESSAGE,
    });
  });

  it("names the settings page, the command palette and the CLI when nothing is downloaded", async () => {
    const dataDir = await temporaryDir();
    const store = storeFor(dataDir, []);

    await expect(store.status()).resolves.toEqual({
      state: "not-downloaded",
      message: NOT_DOWNLOADED_MESSAGE,
      totalBytes: 0,
    });
    expect(NOT_DOWNLOADED_MESSAGE).toContain(
      "Settings > Plugins > On-device dictation",
    );
    expect(NOT_DOWNLOADED_MESSAGE).toContain("command palette");
    expect(NOT_DOWNLOADED_MESSAGE).toContain("bb dictation download");
  });

  it("reports the catalog size of the models it still has to download", async () => {
    const dataDir = await temporaryDir();
    const server = await trackServer(
      await startServer(
        fileHandler([
          { name: "whisper.bin", bytes: WHISPER_BYTES },
          { name: "vad.bin", bytes: VAD_BYTES },
        ]),
      ),
    );
    const models = [
      modelFor(server, "whisper", "whisper.bin", WHISPER_BYTES, "revision-a"),
      modelFor(server, "vad", "vad.bin", VAD_BYTES, "revision-a"),
    ];
    const store = storeFor(dataDir, models);

    await expect(store.status()).resolves.toEqual({
      state: "not-downloaded",
      message: NOT_DOWNLOADED_MESSAGE,
      totalBytes: WHISPER_BYTES.length + VAD_BYTES.length,
    });
  });

  it("stays not downloaded when the manifest does not match the pinned digests", async () => {
    const dataDir = await temporaryDir();
    const server = await trackServer(
      await startServer(
        fileHandler([{ name: "whisper.bin", bytes: WHISPER_BYTES }]),
      ),
    );
    const models = [
      modelFor(server, "whisper", "whisper.bin", WHISPER_BYTES, "revision-a"),
    ];
    const store = storeFor(dataDir, models);
    await expect(store.download()).resolves.toEqual({
      state: "ready",
      message: READY_MESSAGE,
    });
    const modelsDir = modelsDirFor(dataDir, models);
    await fs.writeFile(
      path.join(modelsDir, "manifest.json"),
      `${JSON.stringify({
        revision: "revision-a",
        files: [
          { name: "whisper.bin", sha256: "0".repeat(64), sizeBytes: 4096 },
        ],
      })}\n`,
    );

    await expect(store.status()).resolves.toEqual({
      state: "not-downloaded",
      message: NOT_DOWNLOADED_MESSAGE,
      totalBytes: WHISPER_BYTES.length,
    });
  });
});

describe("dictation model download", () => {
  it("downloads, verifies and publishes the models with private permissions", async () => {
    const dataDir = await temporaryDir();
    const server = await trackServer(
      await startServer(
        fileHandler([
          { name: "whisper.bin", bytes: WHISPER_BYTES },
          { name: "vad.bin", bytes: VAD_BYTES },
        ]),
      ),
    );
    const models = [
      modelFor(server, "whisper", "whisper.bin", WHISPER_BYTES, "revision-a"),
      modelFor(server, "vad", "vad.bin", VAD_BYTES, "revision-b"),
    ];
    const store = storeFor(dataDir, models);

    await expect(store.download()).resolves.toEqual({
      state: "ready",
      message: READY_MESSAGE,
    });

    const modelsDir = modelsDirFor(dataDir, models);
    expect(await statMode(modelsDir)).toBe(0o700);
    expect(await statMode(path.join(modelsDir, "whisper.bin"))).toBe(0o600);
    expect(await statMode(path.join(modelsDir, "vad.bin"))).toBe(0o600);
    expect(await statMode(path.join(modelsDir, "manifest.json"))).toBe(0o600);
    await expect(
      fs.readFile(path.join(modelsDir, "whisper.bin")),
    ).resolves.toEqual(WHISPER_BYTES);
    await expect(store.status()).resolves.toEqual({
      state: "ready",
      message: READY_MESSAGE,
    });
  });

  it("is idempotent and never re-fetches verified models", async () => {
    const dataDir = await temporaryDir();
    const server = await trackServer(
      await startServer(
        fileHandler([{ name: "whisper.bin", bytes: WHISPER_BYTES }]),
      ),
    );
    const models = [
      modelFor(server, "whisper", "whisper.bin", WHISPER_BYTES, "revision-a"),
    ];
    const store = storeFor(dataDir, models);

    await store.download();
    const requestsAfterFirstDownload = server.requests.length;
    await expect(store.download()).resolves.toEqual({
      state: "ready",
      message: READY_MESSAGE,
    });
    expect(server.requests.length).toBe(requestsAfterFirstDownload);
  });

  it("resumes an interrupted download with a Range request", async () => {
    const dataDir = await temporaryDir();
    const server = await trackServer(
      await startServer(
        fileHandler([{ name: "whisper.bin", bytes: WHISPER_BYTES }]),
      ),
    );
    const models = [
      modelFor(server, "whisper", "whisper.bin", WHISPER_BYTES, "revision-a"),
    ];
    const store = storeFor(dataDir, models);
    const modelsDir = modelsDirFor(dataDir, models);
    await fs.mkdir(modelsDir, { recursive: true, mode: 0o700 });
    const partial = path.join(modelsDir, `whisper.bin${PARTIAL_FILE_SUFFIX}`);
    await fs.writeFile(partial, WHISPER_BYTES.subarray(0, 1500));

    await expect(store.download()).resolves.toEqual({
      state: "ready",
      message: READY_MESSAGE,
    });

    expect(server.requests).toEqual([
      { path: "/whisper.bin", range: "bytes=1500-" },
    ]);
    await expect(
      fs.readFile(path.join(modelsDir, "whisper.bin")),
    ).resolves.toEqual(WHISPER_BYTES);
    await expect(fs.access(partial)).rejects.toThrow();
  });

  it("restarts cleanly when the server ignores Range and answers 200", async () => {
    const dataDir = await temporaryDir();
    const server = await trackServer(
      await startServer(
        fileHandler([{ name: "whisper.bin", bytes: WHISPER_BYTES }], {
          range: false,
        }),
      ),
    );
    const models = [
      modelFor(server, "whisper", "whisper.bin", WHISPER_BYTES, "revision-a"),
    ];
    const store = storeFor(dataDir, models);
    const modelsDir = modelsDirFor(dataDir, models);
    await fs.mkdir(modelsDir, { recursive: true, mode: 0o700 });
    await fs.writeFile(
      path.join(modelsDir, `whisper.bin${PARTIAL_FILE_SUFFIX}`),
      WHISPER_BYTES.subarray(0, 1500),
    );

    await expect(store.download()).resolves.toEqual({
      state: "ready",
      message: READY_MESSAGE,
    });

    expect(server.requests).toEqual([
      { path: "/whisper.bin", range: "bytes=1500-" },
    ]);
    await expect(
      fs.readFile(path.join(modelsDir, "whisper.bin")),
    ).resolves.toEqual(WHISPER_BYTES);
  });

  it("restarts cleanly when a 206 carries an unusable Content-Range", async () => {
    const dataDir = await temporaryDir();
    let requestCount = 0;
    const server = await trackServer(
      await startServer((request, response) => {
        requestCount += 1;
        if (requestCount === 1) {
          response.writeHead(206, {
            "content-range": "bytes 0-10/999",
            "content-length": String(WHISPER_BYTES.length),
          });
          response.end(WHISPER_BYTES);
          return;
        }
        response.writeHead(200, {
          "content-length": String(WHISPER_BYTES.length),
        });
        response.end(WHISPER_BYTES);
      }),
    );
    const models = [
      modelFor(server, "whisper", "whisper.bin", WHISPER_BYTES, "revision-a"),
    ];
    const store = storeFor(dataDir, models);
    const modelsDir = modelsDirFor(dataDir, models);
    await fs.mkdir(modelsDir, { recursive: true, mode: 0o700 });
    await fs.writeFile(
      path.join(modelsDir, `whisper.bin${PARTIAL_FILE_SUFFIX}`),
      WHISPER_BYTES.subarray(0, 1500),
    );

    await expect(store.download()).resolves.toEqual({
      state: "ready",
      message: READY_MESSAGE,
    });

    expect(server.requests).toEqual([
      { path: "/whisper.bin", range: "bytes=1500-" },
      { path: "/whisper.bin", range: null },
    ]);
    await expect(
      fs.readFile(path.join(modelsDir, "whisper.bin")),
    ).resolves.toEqual(WHISPER_BYTES);
  });

  it("keeps the partial prefix when a rejected resume is never recovered", async () => {
    const dataDir = await temporaryDir();
    const served = fileHandler([{ name: "whisper.bin", bytes: WHISPER_BYTES }]);
    let requestCount = 0;
    const server = await trackServer(
      await startServer((request, response) => {
        requestCount += 1;
        if (requestCount <= 2) {
          response.writeHead(206, {
            "content-range": "bytes 0-10/999",
            "content-length": String(WHISPER_BYTES.length),
          });
          response.end(WHISPER_BYTES);
          return;
        }
        served(request, response);
      }),
    );
    const models = [
      modelFor(server, "whisper", "whisper.bin", WHISPER_BYTES, "revision-a"),
    ];
    const store = storeFor(dataDir, models);
    const modelsDir = modelsDirFor(dataDir, models);
    const partial = path.join(modelsDir, `whisper.bin${PARTIAL_FILE_SUFFIX}`);
    await fs.mkdir(modelsDir, { recursive: true, mode: 0o700 });
    await fs.writeFile(partial, WHISPER_BYTES.subarray(0, 1500));

    await expect(store.download()).rejects.toThrow(
      /answered HTTP 206 without a usable Content-Range/u,
    );

    await expect(fs.readFile(partial)).resolves.toEqual(
      WHISPER_BYTES.subarray(0, 1500),
    );

    await expect(store.download()).resolves.toEqual({
      state: "ready",
      message: READY_MESSAGE,
    });
    expect(server.requests).toEqual([
      { path: "/whisper.bin", range: "bytes=1500-" },
      { path: "/whisper.bin", range: null },
      { path: "/whisper.bin", range: "bytes=1500-" },
    ]);
    await expect(
      fs.readFile(path.join(modelsDir, "whisper.bin")),
    ).resolves.toEqual(WHISPER_BYTES);
  });

  it("truncates an overflowing 206 back to the bytes it already had", async () => {
    const dataDir = await temporaryDir();
    const oversized = Buffer.concat([WHISPER_BYTES, randomBytes(1024)]);
    const served = fileHandler([{ name: "whisper.bin", bytes: WHISPER_BYTES }]);
    let requestCount = 0;
    const server = await trackServer(
      await startServer((request, response) => {
        requestCount += 1;
        if (requestCount === 1) {
          response.writeHead(206, {
            "content-range": `bytes 1500-${WHISPER_BYTES.length - 1}/${WHISPER_BYTES.length}`,
            "content-length": String(oversized.length),
          });
          response.write(oversized.subarray(0, 1000), () => {
            setTimeout(() => response.end(oversized.subarray(1000)), 50);
          });
          return;
        }
        served(request, response);
      }),
    );
    const models = [
      modelFor(server, "whisper", "whisper.bin", WHISPER_BYTES, "revision-a"),
    ];
    const store = storeFor(dataDir, models);
    const modelsDir = modelsDirFor(dataDir, models);
    const partial = path.join(modelsDir, `whisper.bin${PARTIAL_FILE_SUFFIX}`);
    await fs.mkdir(modelsDir, { recursive: true, mode: 0o700 });
    await fs.writeFile(partial, WHISPER_BYTES.subarray(0, 1500));

    await expect(store.download()).rejects.toThrow(
      `Downloading whisper.bin returned more than its ${WHISPER_BYTES.length} pinned bytes`,
    );

    await expect(fs.readFile(partial)).resolves.toEqual(
      WHISPER_BYTES.subarray(0, 1500),
    );

    await expect(store.download()).resolves.toEqual({
      state: "ready",
      message: READY_MESSAGE,
    });
    expect(server.requests).toEqual([
      { path: "/whisper.bin", range: "bytes=1500-" },
      { path: "/whisper.bin", range: "bytes=1500-" },
    ]);
    await expect(
      fs.readFile(path.join(modelsDir, "whisper.bin")),
    ).resolves.toEqual(WHISPER_BYTES);
  });

  it("rejects the download when the partial file cannot be written", async () => {
    const dataDir = await temporaryDir();
    const server = await trackServer(
      await startServer(
        fileHandler([{ name: "whisper.bin", bytes: WHISPER_BYTES }]),
      ),
    );
    const models = [
      modelFor(server, "whisper", "whisper.bin", WHISPER_BYTES, "revision-a"),
    ];
    const store = storeFor(dataDir, models);
    const modelsDir = modelsDirFor(dataDir, models);
    await fs.mkdir(modelsDir, { recursive: true, mode: 0o700 });
    await fs.mkdir(path.join(modelsDir, `whisper.bin${PARTIAL_FILE_SUFFIX}`));

    const download = store.download();
    await expect(download).rejects.toBeInstanceOf(DictationModelError);
    await expect(download).rejects.toThrow(/^Downloading whisper\.bin failed/u);
    await expect(store.status()).resolves.toEqual({
      state: "not-downloaded",
      message: NOT_DOWNLOADED_MESSAGE,
      totalBytes: WHISPER_BYTES.length,
    });
    await expect(
      fs.access(path.join(modelsDir, "whisper.bin")),
    ).rejects.toThrow();
  });

  it("keeps the partial bytes and resumes after the body ends early", async () => {
    const dataDir = await temporaryDir();
    const served = fileHandler([{ name: "whisper.bin", bytes: WHISPER_BYTES }]);
    let requestCount = 0;
    const server = await trackServer(
      await startServer((request, response) => {
        requestCount += 1;
        if (requestCount === 1) {
          const start = Number(
            /^bytes=(\d+)-$/u.exec(request.headers.range ?? "")?.[1] ?? 0,
          );
          response.writeHead(206, {
            "content-range": `bytes ${start}-${WHISPER_BYTES.length - 1}/${WHISPER_BYTES.length}`,
            "content-length": String(WHISPER_BYTES.length - start),
          });
          response.write(WHISPER_BYTES.subarray(start, start + 1500), () => {
            response.destroy();
          });
          return;
        }
        served(request, response);
      }),
    );
    const models = [
      modelFor(server, "whisper", "whisper.bin", WHISPER_BYTES, "revision-a"),
    ];
    const store = storeFor(dataDir, models);
    const modelsDir = modelsDirFor(dataDir, models);
    const partial = path.join(modelsDir, `whisper.bin${PARTIAL_FILE_SUFFIX}`);
    await fs.mkdir(modelsDir, { recursive: true, mode: 0o700 });
    await fs.writeFile(partial, WHISPER_BYTES.subarray(0, 1500));

    await expect(store.download()).rejects.toBeInstanceOf(DictationModelError);

    const partialBytes = (await fs.stat(partial)).size;
    expect(partialBytes).toBeGreaterThanOrEqual(1500);
    expect(partialBytes).toBeLessThan(WHISPER_BYTES.length);

    await expect(store.download()).resolves.toEqual({
      state: "ready",
      message: READY_MESSAGE,
    });
    expect(server.requests).toEqual([
      { path: "/whisper.bin", range: "bytes=1500-" },
      { path: "/whisper.bin", range: `bytes=${partialBytes}-` },
    ]);
    await expect(
      fs.readFile(path.join(modelsDir, "whisper.bin")),
    ).resolves.toEqual(WHISPER_BYTES);
  });

  it("rejects a 200 response body larger than the pinned size", async () => {
    const dataDir = await temporaryDir();
    const oversized = Buffer.concat([WHISPER_BYTES, randomBytes(1024)]);
    const server = await trackServer(
      await startServer((_request, response) => {
        response.writeHead(200, {
          "content-length": String(oversized.length),
        });
        response.end(oversized);
      }),
    );
    const models = [
      modelFor(server, "whisper", "whisper.bin", WHISPER_BYTES, "revision-a"),
    ];
    const store = storeFor(dataDir, models);
    const modelsDir = modelsDirFor(dataDir, models);

    await expect(store.download()).rejects.toThrow(
      `Downloading whisper.bin returned more than its ${WHISPER_BYTES.length} pinned bytes`,
    );
    await expect(
      fs.access(path.join(modelsDir, "whisper.bin")),
    ).rejects.toThrow();
    await expect(
      fs.access(path.join(modelsDir, `whisper.bin${PARTIAL_FILE_SUFFIX}`)),
    ).rejects.toThrow();
  });

  it("rejects a 206 response body larger than its Content-Range", async () => {
    const dataDir = await temporaryDir();
    const oversized = Buffer.concat([WHISPER_BYTES, randomBytes(1024)]);
    const server = await trackServer(
      await startServer((_request, response) => {
        response.writeHead(206, {
          "content-range": `bytes 0-${WHISPER_BYTES.length - 1}/${WHISPER_BYTES.length}`,
          "content-length": String(oversized.length),
        });
        response.end(oversized);
      }),
    );
    const models = [
      modelFor(server, "whisper", "whisper.bin", WHISPER_BYTES, "revision-a"),
    ];
    const store = storeFor(dataDir, models);
    const modelsDir = modelsDirFor(dataDir, models);

    await expect(store.download()).rejects.toThrow(
      `Downloading whisper.bin returned more than its ${WHISPER_BYTES.length} pinned bytes`,
    );
    await expect(
      fs.access(path.join(modelsDir, `whisper.bin${PARTIAL_FILE_SUFFIX}`)),
    ).rejects.toThrow();
    await expect(
      fs.access(path.join(modelsDir, "whisper.bin")),
    ).rejects.toThrow();
  });

  it("rejects a Content-Range whose end does not match the pinned size", async () => {
    const dataDir = await temporaryDir();
    const server = await trackServer(
      await startServer((_request, response) => {
        response.writeHead(206, {
          "content-range": `bytes 0-${WHISPER_BYTES.length}/${WHISPER_BYTES.length}`,
          "content-length": String(WHISPER_BYTES.length),
        });
        response.end(WHISPER_BYTES);
      }),
    );
    const models = [
      modelFor(server, "whisper", "whisper.bin", WHISPER_BYTES, "revision-a"),
    ];
    const store = storeFor(dataDir, models);
    const modelsDir = modelsDirFor(dataDir, models);

    await expect(store.download()).rejects.toThrow(
      /answered HTTP 206 without a usable Content-Range/u,
    );
    expect(server.requests).toHaveLength(2);
    await expect(
      fs.access(path.join(modelsDir, `whisper.bin${PARTIAL_FILE_SUFFIX}`)),
    ).rejects.toThrow();
    await expect(
      fs.access(path.join(modelsDir, "whisper.bin")),
    ).rejects.toThrow();
  });

  it("discards a file whose digest does not match and never reports ready", async () => {
    const dataDir = await temporaryDir();
    const corrupted = Buffer.alloc(WHISPER_BYTES.length, 7);
    const server = await trackServer(
      await startServer(
        fileHandler([{ name: "whisper.bin", bytes: corrupted }]),
      ),
    );
    const models = [
      modelFor(server, "whisper", "whisper.bin", WHISPER_BYTES, "revision-a"),
    ];
    const store = storeFor(dataDir, models);

    await expect(store.download()).rejects.toThrow(
      /does not match its pinned SHA-256/u,
    );
    await expect(store.status()).resolves.toEqual({
      state: "not-downloaded",
      message: NOT_DOWNLOADED_MESSAGE,
      totalBytes: WHISPER_BYTES.length,
    });
    const modelsDir = modelsDirFor(dataDir, models);
    await expect(
      fs.access(path.join(modelsDir, "whisper.bin")),
    ).rejects.toThrow();
    await expect(
      fs.access(path.join(modelsDir, `whisper.bin${PARTIAL_FILE_SUFFIX}`)),
    ).rejects.toThrow();
  });

  it("refuses to start when the download does not fit on disk", async () => {
    const dataDir = await temporaryDir();
    const server = await trackServer(
      await startServer(
        fileHandler([{ name: "whisper.bin", bytes: WHISPER_BYTES }]),
      ),
    );
    const models = [
      modelFor(server, "whisper", "whisper.bin", WHISPER_BYTES, "revision-a"),
    ];
    const store = storeFor(dataDir, models, {
      availableBytes: async () => 1024,
    });

    await expect(store.download()).rejects.toThrow(/free disk space/u);
    expect(server.requests).toEqual([]);
    await expect(store.status()).resolves.toEqual({
      state: "not-downloaded",
      message: NOT_DOWNLOADED_MESSAGE,
      totalBytes: WHISPER_BYTES.length,
    });
  });

  it("reports disk space in decimal units, like Finder", async () => {
    const dataDir = await temporaryDir();
    const models: PinnedModelFile[] = [
      {
        role: "whisper",
        name: "whisper.bin",
        url: "http://127.0.0.1:9/whisper.bin",
        revision: "revision-a",
        sha256: "0".repeat(64),
        sizeBytes: 17_222_784,
      },
    ];
    const store = storeFor(dataDir, models, {
      availableBytes: async () => 1_000_000,
    });

    await expect(store.download()).rejects.toThrow(
      "Downloading the dictation models needs 34 MB of free disk space; 1.0 MB is available",
    );
  });

  it("runs at most one download at a time", async () => {
    const dataDir = await temporaryDir();
    let release: () => void = () => {};
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    let requestCount = 0;
    const server = await trackServer(
      await startServer(async (request, response) => {
        requestCount += 1;
        if (requestCount === 1) await released;
        response.writeHead(200, {
          "content-length": String(WHISPER_BYTES.length),
        });
        response.end(WHISPER_BYTES);
      }),
    );
    const models = [
      modelFor(server, "whisper", "whisper.bin", WHISPER_BYTES, "revision-a"),
    ];
    const store = storeFor(dataDir, models);

    const first = store.download();
    const second = store.download();
    expect(second).toBe(first);
    const downloading = await store.status();
    expect(downloading.state).toBe("downloading");
    if (downloading.state !== "downloading") {
      throw new Error("expected a downloading status");
    }
    expect(downloading.message).toMatch(
      /^Downloading dictation models: \d+%$/u,
    );
    release();
    await expect(first).resolves.toEqual({
      state: "ready",
      message: READY_MESSAGE,
    });
    expect(server.requests).toEqual([{ path: "/whisper.bin", range: null }]);
  });

  it("reports download progress before it reports ready", async () => {
    const dataDir = await temporaryDir();
    let release: () => void = () => {};
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    const server = await trackServer(
      await startServer(async (_request, response) => {
        response.writeHead(200, {
          "content-length": String(WHISPER_BYTES.length),
        });
        response.write(WHISPER_BYTES.subarray(0, 2048));
        await released;
        response.end(WHISPER_BYTES.subarray(2048));
      }),
    );
    const models = [
      modelFor(server, "whisper", "whisper.bin", WHISPER_BYTES, "revision-a"),
    ];
    const notifications: string[] = [];
    const store = storeFor(dataDir, models, {
      onStatusChange: () => {
        notifications.push("changed");
      },
    });

    const download = store.download();
    await vi.waitFor(async () => {
      const status = await store.status();
      if (status.state !== "downloading")
        throw new Error("not downloading yet");
      expect(status.percent).toBeGreaterThan(0);
      expect(status.percent).toBeLessThan(100);
      expect(status.receivedBytes).toBeGreaterThan(0);
      expect(status.totalBytes).toBe(WHISPER_BYTES.length);
    });
    release();
    await expect(download).resolves.toEqual({
      state: "ready",
      message: READY_MESSAGE,
    });
    expect(notifications.length).toBeGreaterThan(0);
  });

  it("logs progress without logging file contents", async () => {
    const dataDir = await temporaryDir();
    const marker = Buffer.from("SECRET-MODEL-CONTENT-".repeat(200));
    const server = await trackServer(
      await startServer(fileHandler([{ name: "whisper.bin", bytes: marker }])),
    );
    const models = [
      modelFor(server, "whisper", "whisper.bin", marker, "revision-a"),
    ];
    const messages: string[] = [];
    const store = storeFor(dataDir, models, {
      log: {
        info: (message) => messages.push(message),
        warn: (message) => messages.push(message),
      },
    });

    await store.download();

    expect(messages[0]).toBe(
      "Downloading the on-device dictation models (4 KB)",
    );
    expect(messages.at(-1)).toBe(
      "Downloaded and verified the on-device dictation models",
    );
    expect(messages.join("\n")).not.toContain("SECRET-MODEL-CONTENT");
  });
});

describe("dictation model removal", () => {
  it("deletes models, partial downloads and older revisions", async () => {
    const dataDir = await temporaryDir();
    const server = await trackServer(
      await startServer(
        fileHandler([{ name: "whisper.bin", bytes: WHISPER_BYTES }]),
      ),
    );
    const models = [
      modelFor(server, "whisper", "whisper.bin", WHISPER_BYTES, "revision-a"),
    ];
    const store = storeFor(dataDir, models);
    await store.download();

    const modelsDir = modelsDirFor(dataDir, models);
    await fs.writeFile(
      path.join(modelsDir, `whisper.bin${PARTIAL_FILE_SUFFIX}`),
      WHISPER_BYTES.subarray(0, 10),
    );
    const modelsRoot = path.join(modelsDir, "..");
    const oldRevision = path.join(modelsRoot, "older-revision");
    await fs.mkdir(oldRevision, { recursive: true, mode: 0o700 });
    await fs.writeFile(path.join(oldRevision, "whisper.bin"), WHISPER_BYTES);

    await expect(store.remove()).resolves.toEqual({
      state: "not-downloaded",
      message: NOT_DOWNLOADED_MESSAGE,
      totalBytes: WHISPER_BYTES.length,
    });

    await expect(fs.access(modelsRoot)).rejects.toThrow();
    await expect(store.status()).resolves.toEqual({
      state: "not-downloaded",
      message: NOT_DOWNLOADED_MESSAGE,
      totalBytes: WHISPER_BYTES.length,
    });
  });

  it("cancels an in-flight download before it deletes the models", async () => {
    const dataDir = await temporaryDir();
    let release: () => void = () => {};
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    const server = await trackServer(
      await startServer(async (_request, response) => {
        response.writeHead(200, {
          "content-length": String(WHISPER_BYTES.length),
        });
        response.write(WHISPER_BYTES.subarray(0, 512));
        await released;
        response.end(WHISPER_BYTES.subarray(512));
      }),
    );
    const models = [
      modelFor(server, "whisper", "whisper.bin", WHISPER_BYTES, "revision-a"),
    ];
    const store = storeFor(dataDir, models);

    const download = store.download();
    await store.remove();
    release();
    await expect(download).rejects.toThrow();
    await expect(store.status()).resolves.toEqual({
      state: "not-downloaded",
      message: NOT_DOWNLOADED_MESSAGE,
      totalBytes: WHISPER_BYTES.length,
    });
    const modelsRoot = path.join(modelsDirFor(dataDir, models), "..");
    await expect(fs.access(modelsRoot)).rejects.toThrow();
  });
});

describe("dictation transcription files", () => {
  it("has no transcription files before the models are downloaded", async () => {
    const dataDir = await temporaryDir();
    const server = await trackServer(
      await startServer(
        fileHandler([
          { name: "whisper.bin", bytes: WHISPER_BYTES },
          { name: "vad.bin", bytes: VAD_BYTES },
        ]),
      ),
    );
    const models = [
      modelFor(server, "whisper", "whisper.bin", WHISPER_BYTES, "revision-a"),
      modelFor(server, "vad", "vad.bin", VAD_BYTES, "revision-b"),
    ];
    const store = storeFor(dataDir, models);

    await expect(store.transcriptionFiles()).resolves.toBeNull();
  });

  it("points at the verified model and VAD files once downloaded", async () => {
    const dataDir = await temporaryDir();
    const server = await trackServer(
      await startServer(
        fileHandler([
          { name: "whisper.bin", bytes: WHISPER_BYTES },
          { name: "vad.bin", bytes: VAD_BYTES },
        ]),
      ),
    );
    const models = [
      modelFor(server, "whisper", "whisper.bin", WHISPER_BYTES, "revision-a"),
      modelFor(server, "vad", "vad.bin", VAD_BYTES, "revision-b"),
    ];
    const store = storeFor(dataDir, models);
    await store.download();

    const modelsDir = modelsDirFor(dataDir, models);
    await expect(store.transcriptionFiles()).resolves.toEqual({
      whisperModelPath: path.join(modelsDir, "whisper.bin"),
      vadModelPath: path.join(modelsDir, "vad.bin"),
    });
  });

  it("has no transcription files on an unsupported platform", async () => {
    const dataDir = await temporaryDir();
    const server = await trackServer(
      await startServer(
        fileHandler([
          { name: "whisper.bin", bytes: WHISPER_BYTES },
          { name: "vad.bin", bytes: VAD_BYTES },
        ]),
      ),
    );
    const models = [
      modelFor(server, "whisper", "whisper.bin", WHISPER_BYTES, "revision-a"),
      modelFor(server, "vad", "vad.bin", VAD_BYTES, "revision-b"),
    ];
    const store = storeFor(dataDir, models, { platform: "linux", arch: "x64" });

    await expect(store.transcriptionFiles()).resolves.toBeNull();
  });

  it("has no transcription files when a role is missing from the model set", async () => {
    const dataDir = await temporaryDir();
    const server = await trackServer(
      await startServer(
        fileHandler([{ name: "whisper.bin", bytes: WHISPER_BYTES }]),
      ),
    );
    const models = [
      modelFor(server, "whisper", "whisper.bin", WHISPER_BYTES, "revision-a"),
    ];
    const store = storeFor(dataDir, models);
    await store.download();

    await expect(store.transcriptionFiles()).resolves.toBeNull();
  });
});
