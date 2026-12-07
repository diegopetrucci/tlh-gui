import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import * as fs from "node:fs/promises";
import path from "node:path";
import { Readable, Transform, type TransformCallback } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { PluginLogger } from "@get-bb/plugin-sdk";
import { formatBytes } from "./format-bytes.js";
import { readManifest, writeManifest } from "./manifest.js";
import {
  DICTATION_MODEL_FILES,
  modelWithRole,
  modelsRevision,
  type PinnedModelFile,
} from "./models.js";
import {
  downloadingMessage,
  HELPER_MISSING_MESSAGE,
  NOT_DOWNLOADED_MESSAGE,
  READY_MESSAGE,
  UNSUPPORTED_MESSAGE,
  type DictationStatus,
} from "./status.js";
import { findWhisperCli } from "./whisper-cli.js";

export const MODELS_DIR_NAME = "models";
export const PARTIAL_FILE_SUFFIX = ".part";

const FREE_SPACE_HEADROOM_BYTES = 16 * 1024 * 1024;
const PROGRESS_NOTIFY_INTERVAL_MS = 400;
const PROGRESS_LOG_PERCENTAGES = [25, 50, 75] as const;
const SUPPORTED_PLATFORM = "darwin";
const SUPPORTED_ARCH = "arm64";

export class DictationModelError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DictationModelError";
  }
}

export interface DictationModelStoreOptions {
  dataDir: string;
  pluginId: string;
  models?: readonly PinnedModelFile[] | undefined;
  platform?: string | undefined;
  arch?: string | undefined;
  findHelper?: (() => Promise<string | null>) | undefined;
  fetchImpl?: typeof fetch | undefined;
  availableBytes?: ((dir: string) => Promise<number>) | undefined;
  onStatusChange?: (() => void) | undefined;
  log?: Pick<PluginLogger, "info" | "warn"> | undefined;
  now?: (() => number) | undefined;
}

export interface DictationTranscriptionFiles {
  readonly whisperModelPath: string;
  readonly vadModelPath: string;
}

export interface DictationModelStore {
  isSupported(): boolean;
  status(): Promise<DictationStatus>;
  download(): Promise<DictationStatus>;
  remove(): Promise<DictationStatus>;
  transcriptionFiles(): Promise<DictationTranscriptionFiles | null>;
}

interface DownloadProgress {
  receivedBytes: number;
  totalBytes: number;
  lastNotifyMs: number;
  loggedPercentages: Set<number>;
}

interface ActiveDownload {
  promise: Promise<DictationStatus>;
  controller: AbortController;
  progress: DownloadProgress;
}

interface ContentRange {
  start: number;
  end: number;
  total: number;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function readyStatus(): DictationStatus {
  return { state: "ready", message: READY_MESSAGE };
}

function notDownloadedStatus(totalBytes: number): DictationStatus {
  return {
    state: "not-downloaded",
    message: NOT_DOWNLOADED_MESSAGE,
    totalBytes,
  };
}

async function statfsAvailableBytes(dir: string): Promise<number> {
  const stats = await fs.statfs(dir);
  return stats.bavail * stats.bsize;
}

async function ensurePrivateDir(dir: string): Promise<void> {
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  await fs.chmod(dir, 0o700);
}

async function fileSize(file: string): Promise<number> {
  try {
    const stats = await fs.stat(file);
    return stats.isFile() ? stats.size : 0;
  } catch {
    return 0;
  }
}

async function fileSha256(file: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file))
    hash.update(chunk as Buffer);
  return hash.digest("hex");
}

function parseContentRange(header: string | null): ContentRange | null {
  const match = /^bytes (\d+)-(\d+)\/(\d+)$/u.exec(header ?? "");
  if (match === null) return null;
  const start = Number(match[1]);
  const end = Number(match[2]);
  const total = Number(match[3]);
  if (!Number.isSafeInteger(start)) return null;
  if (!Number.isSafeInteger(end)) return null;
  if (!Number.isSafeInteger(total)) return null;
  return { start, end, total };
}

export function createDictationModelStore(
  options: DictationModelStoreOptions,
): DictationModelStore {
  const models = options.models ?? DICTATION_MODEL_FILES;
  const revision = modelsRevision(models);
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  const findHelper = options.findHelper ?? (() => findWhisperCli());
  const fetchImpl = options.fetchImpl ?? fetch;
  const availableBytes = options.availableBytes ?? statfsAvailableBytes;
  const now = options.now ?? (() => Date.now());
  const log = options.log ?? { info: () => {}, warn: () => {} };
  const modelsRoot = path.join(
    options.dataDir,
    "plugins",
    options.pluginId,
    MODELS_DIR_NAME,
  );
  const modelsDir = path.join(modelsRoot, revision);

  let active: ActiveDownload | null = null;

  function notify(): void {
    options.onStatusChange?.();
  }

  function isSupported(): boolean {
    return platform === SUPPORTED_PLATFORM && arch === SUPPORTED_ARCH;
  }

  function modelPath(model: PinnedModelFile): string {
    return path.join(modelsDir, model.name);
  }

  function partialPath(model: PinnedModelFile): string {
    return `${modelPath(model)}${PARTIAL_FILE_SUFFIX}`;
  }

  function downloadingStatus(progress: DownloadProgress): DictationStatus {
    const receivedBytes = Math.min(progress.receivedBytes, progress.totalBytes);
    const percent =
      progress.totalBytes === 0
        ? 0
        : Math.min(99, Math.floor((receivedBytes / progress.totalBytes) * 100));
    return {
      state: "downloading",
      message: downloadingMessage(percent),
      percent,
      receivedBytes,
      totalBytes: progress.totalBytes,
    };
  }

  async function fileMatchesDigest(
    file: string,
    model: PinnedModelFile,
  ): Promise<boolean> {
    if ((await fileSize(file)) !== model.sizeBytes) return false;
    return (await fileSha256(file)) === model.sha256;
  }

  async function modelsVerified(): Promise<boolean> {
    const manifest = await readManifest(modelsDir);
    if (manifest === null) return false;
    if (manifest.revision !== revision) return false;
    if (manifest.files.length !== models.length) return false;
    for (const model of models) {
      const entry = manifest.files.find((file) => file.name === model.name);
      if (entry === undefined) return false;
      if (entry.sha256 !== model.sha256) return false;
      if (entry.sizeBytes !== model.sizeBytes) return false;
      if ((await fileSize(modelPath(model))) !== model.sizeBytes) return false;
    }
    return true;
  }

  function catalogBytes(): number {
    return models.reduce((total, model) => total + model.sizeBytes, 0);
  }

  async function status(): Promise<DictationStatus> {
    if (!isSupported()) {
      return { state: "unsupported", message: UNSUPPORTED_MESSAGE };
    }
    if ((await findHelper()) === null) {
      return { state: "helper-missing", message: HELPER_MISSING_MESSAGE };
    }
    if (active !== null) return downloadingStatus(active.progress);
    if (await modelsVerified()) return readyStatus();
    return notDownloadedStatus(catalogBytes());
  }

  async function transcriptionFiles(): Promise<DictationTranscriptionFiles | null> {
    if (!isSupported()) return null;
    if (active !== null) return null;
    const whisper = modelWithRole(models, "whisper");
    const vad = modelWithRole(models, "vad");
    if (whisper === null || vad === null) return null;
    if (!(await modelsVerified())) return null;
    return {
      whisperModelPath: modelPath(whisper),
      vadModelPath: modelPath(vad),
    };
  }

  function reportProgress(progress: DownloadProgress, added: number): void {
    progress.receivedBytes = Math.max(0, progress.receivedBytes + added);
    if (progress.totalBytes > 0) {
      const percent = Math.min(
        100,
        Math.floor((progress.receivedBytes / progress.totalBytes) * 100),
      );
      for (const threshold of PROGRESS_LOG_PERCENTAGES) {
        if (percent < threshold) continue;
        if (progress.loggedPercentages.has(threshold)) continue;
        progress.loggedPercentages.add(threshold);
        log.info(`Downloaded ${threshold}% of the on-device dictation models`);
      }
    }
    const nowMs = now();
    if (nowMs - progress.lastNotifyMs < PROGRESS_NOTIFY_INTERVAL_MS) return;
    progress.lastNotifyMs = nowMs;
    notify();
  }

  async function writeResponseBody(
    model: PinnedModelFile,
    response: Response,
    appendFrom: number,
    progress: DownloadProgress,
    signal: AbortSignal,
  ): Promise<number> {
    const body = response.body;
    if (body === null) {
      throw new DictationModelError(
        `Downloading ${model.name} returned no body`,
      );
    }
    const partial = partialPath(model);
    let received = appendFrom;
    let overflowed = false;
    const bound = new Transform({
      transform(
        chunk: Buffer,
        _encoding: BufferEncoding,
        callback: TransformCallback,
      ): void {
        if (received + chunk.byteLength > model.sizeBytes) {
          overflowed = true;
          callback(
            new DictationModelError(
              `Downloading ${model.name} returned more than its ${model.sizeBytes} pinned bytes`,
            ),
          );
          return;
        }
        received += chunk.byteLength;
        reportProgress(progress, chunk.byteLength);
        callback(null, chunk);
      },
    });
    try {
      await pipeline(
        Readable.fromWeb(body as Parameters<typeof Readable.fromWeb>[0]),
        bound,
        createWriteStream(partial, {
          flags: appendFrom > 0 ? "a" : "w",
          mode: 0o600,
        }),
        { signal },
      );
    } catch (error) {
      await body.cancel().catch(() => {});
      if (overflowed) {
        if (appendFrom > 0) await fs.truncate(partial, appendFrom);
        else await fs.rm(partial, { force: true });
      }
      if (signal.aborted || error instanceof DictationModelError) throw error;
      throw new DictationModelError(
        `Downloading ${model.name} failed: ${errorMessage(error)}`,
      );
    }
    await fs.chmod(partial, 0o600);
    return received;
  }

  function appendFromFor(
    response: Response,
    received: number,
    model: PinnedModelFile,
  ): number | null {
    if (response.status === 200) return 0;
    if (response.status !== 206) return null;
    const range = parseContentRange(response.headers.get("content-range"));
    if (range === null) return null;
    if (range.start !== received) return null;
    if (range.end !== model.sizeBytes - 1) return null;
    if (range.total !== model.sizeBytes) return null;
    return received;
  }

  async function stageModel(
    model: PinnedModelFile,
    signal: AbortSignal,
    progress: DownloadProgress,
  ): Promise<void> {
    const partial = partialPath(model);
    let received = await fileSize(partial);
    if (received > model.sizeBytes) {
      await fs.rm(partial, { force: true });
      received = 0;
    }
    if (received === model.sizeBytes) {
      if ((await fileSha256(partial)) === model.sha256) {
        reportProgress(progress, received);
        return;
      }
      await fs.rm(partial, { force: true });
      received = 0;
    }
    if (received > 0) reportProgress(progress, received);

    let restarted = false;
    for (;;) {
      const response = await fetchImpl(model.url, {
        headers: received > 0 ? { range: `bytes=${received}-` } : {},
        signal,
      });
      const appendFrom = appendFromFor(response, received, model);
      if (appendFrom === null) {
        await response.body?.cancel().catch(() => {});
        if (restarted) {
          throw new DictationModelError(
            `Downloading ${model.name} failed: the server answered HTTP ${response.status} without a usable Content-Range`,
          );
        }
        restarted = true;
        if (received > 0) reportProgress(progress, -received);
        received = 0;
        continue;
      }
      if (appendFrom !== received) reportProgress(progress, -received);
      received = await writeResponseBody(
        model,
        response,
        appendFrom,
        progress,
        signal,
      );
      if (received !== model.sizeBytes) {
        throw new DictationModelError(
          `Downloading ${model.name} stopped after ${received} of ${model.sizeBytes} bytes`,
        );
      }
      if ((await fileSha256(partial)) !== model.sha256) {
        await fs.rm(partial, { force: true });
        throw new DictationModelError(
          `${model.name} does not match its pinned SHA-256, so it was discarded`,
        );
      }
      return;
    }
  }

  async function assertFreeSpace(
    dir: string,
    requiredBytes: number,
  ): Promise<void> {
    const freeBytes = await availableBytes(dir);
    if (freeBytes >= requiredBytes) return;
    throw new DictationModelError(
      `Downloading the dictation models needs ${formatBytes(requiredBytes)} of free disk space; ${formatBytes(freeBytes)} is available`,
    );
  }

  async function performDownload(
    signal: AbortSignal,
    progress: DownloadProgress,
  ): Promise<DictationStatus> {
    try {
      await ensurePrivateDir(modelsRoot);
      await ensurePrivateDir(modelsDir);
      const pending: PinnedModelFile[] = [];
      for (const model of models) {
        if (await fileMatchesDigest(modelPath(model), model)) continue;
        await fs.rm(modelPath(model), { force: true });
        pending.push(model);
      }
      progress.totalBytes = pending.reduce(
        (total, model) => total + model.sizeBytes,
        0,
      );
      if (progress.totalBytes > 0) {
        await assertFreeSpace(
          modelsDir,
          progress.totalBytes + FREE_SPACE_HEADROOM_BYTES,
        );
        log.info(
          `Downloading the on-device dictation models (${formatBytes(progress.totalBytes)})`,
        );
      }
      for (const model of pending) await stageModel(model, signal, progress);
      for (const model of pending) {
        await fs.rename(partialPath(model), modelPath(model));
      }
      await writeManifest(modelsDir, {
        revision,
        files: models.map((model) => ({
          name: model.name,
          sha256: model.sha256,
          sizeBytes: model.sizeBytes,
        })),
      });
      if (progress.totalBytes > 0) {
        log.info("Downloaded and verified the on-device dictation models");
      }
      notify();
      return readyStatus();
    } catch (error) {
      if (!signal.aborted) {
        log.warn(
          `Could not download the on-device dictation models: ${errorMessage(error)}`,
        );
      }
      notify();
      throw error;
    }
  }

  function download(): Promise<DictationStatus> {
    if (!isSupported()) {
      return Promise.reject(new DictationModelError(UNSUPPORTED_MESSAGE));
    }
    if (active !== null) return active.promise;
    const controller = new AbortController();
    const progress: DownloadProgress = {
      receivedBytes: 0,
      totalBytes: 0,
      lastNotifyMs: now(),
      loggedPercentages: new Set(),
    };
    let record: ActiveDownload | null = null;
    const promise = (async () => {
      if (await modelsVerified()) return readyStatus();
      return performDownload(controller.signal, progress);
    })().finally(() => {
      if (active === record) active = null;
    });
    record = { promise, controller, progress };
    active = record;
    notify();
    return promise;
  }

  async function remove(): Promise<DictationStatus> {
    const inFlight = active;
    if (inFlight !== null) {
      inFlight.controller.abort();
      await inFlight.promise.catch(() => {});
    }
    await fs.rm(modelsRoot, { recursive: true, force: true });
    notify();
    return status();
  }

  return { isSupported, status, download, remove, transcriptionFiles };
}
