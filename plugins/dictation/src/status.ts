import { z } from "zod";

export const UNSUPPORTED_MESSAGE =
  "Dictation needs the tlh desktop app on an Apple Silicon Mac.";

export const HELPER_MISSING_MESSAGE =
  "Dictation's helper is missing from this build. Reinstall the tlh desktop app.";

export const NOT_DOWNLOADED_MESSAGE =
  "Download dictation models in Settings > Plugins > On-device dictation, the command palette, or run bb dictation download.";

export const READY_MESSAGE = "On-device dictation is ready.";

export function downloadingMessage(percent: number): string {
  return `Downloading dictation models: ${percent}%`;
}

const unsupportedStatusSchema = z
  .object({
    state: z.literal("unsupported"),
    message: z.string().min(1),
  })
  .strict();

const helperMissingStatusSchema = z
  .object({
    state: z.literal("helper-missing"),
    message: z.string().min(1),
  })
  .strict();

const notDownloadedStatusSchema = z
  .object({
    state: z.literal("not-downloaded"),
    message: z.string().min(1),
    totalBytes: z.number().int().nonnegative(),
  })
  .strict();

const downloadingStatusSchema = z
  .object({
    state: z.literal("downloading"),
    message: z.string().min(1),
    percent: z.number().int().min(0).max(99),
    receivedBytes: z.number().int().min(0),
    totalBytes: z.number().int().min(0),
  })
  .strict();

const readyStatusSchema = z
  .object({
    state: z.literal("ready"),
    message: z.string().min(1),
  })
  .strict();

export const dictationStatusSchema = z.discriminatedUnion("state", [
  unsupportedStatusSchema,
  helperMissingStatusSchema,
  notDownloadedStatusSchema,
  downloadingStatusSchema,
  readyStatusSchema,
]);

export type DictationStatus = z.infer<typeof dictationStatusSchema>;
