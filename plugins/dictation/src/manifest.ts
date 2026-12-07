import { randomUUID } from "node:crypto";
import * as fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod";

export const MANIFEST_FILE_NAME = "manifest.json";

const manifestFileSchema = z
  .object({
    name: z.string().min(1),
    sha256: z.string().regex(/^[a-f0-9]{64}$/u),
    sizeBytes: z.number().int().min(0),
  })
  .strict();

const manifestSchema = z
  .object({
    revision: z.string().min(1),
    files: z.array(manifestFileSchema).min(1),
  })
  .strict();

export type ModelManifest = z.infer<typeof manifestSchema>;

export function manifestPath(dir: string): string {
  return path.join(dir, MANIFEST_FILE_NAME);
}

export async function readManifest(dir: string): Promise<ModelManifest | null> {
  let raw: string;
  try {
    raw = await fs.readFile(manifestPath(dir), "utf8");
  } catch {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  const manifest = manifestSchema.safeParse(parsed);
  return manifest.success ? manifest.data : null;
}

export async function writeManifest(
  dir: string,
  manifest: ModelManifest,
): Promise<void> {
  const staging = path.join(dir, `.${MANIFEST_FILE_NAME}.${randomUUID()}.tmp`);
  try {
    await fs.writeFile(staging, `${JSON.stringify(manifest, null, 2)}\n`, {
      mode: 0o600,
    });
    await fs.chmod(staging, 0o600);
    await fs.rename(staging, manifestPath(dir));
  } finally {
    await fs.rm(staging, { force: true });
  }
}
