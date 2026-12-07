import { z } from "zod";
import { sdk } from "@/lib/sdk";
import { DICTATION_PLUGIN_ID } from "./voice-readiness";

const notDownloadedDictationStatusSchema = z.looseObject({
  state: z.literal("not-downloaded"),
  message: z.string().min(1),
  totalBytes: z.number().int().nonnegative(),
});

const downloadingDictationStatusSchema = z.looseObject({
  state: z.literal("downloading"),
  message: z.string().min(1),
  percent: z.number().int().min(0).max(99),
  receivedBytes: z.number().int().nonnegative(),
  totalBytes: z.number().int().nonnegative(),
});

const unsupportedDictationStatusSchema = z.looseObject({
  state: z.literal("unsupported"),
  message: z.string().min(1),
});

const helperMissingDictationStatusSchema = z.looseObject({
  state: z.literal("helper-missing"),
  message: z.string().min(1),
});

const readyDictationStatusSchema = z.looseObject({
  state: z.literal("ready"),
  message: z.string().min(1),
});

const dictationStatusViewSchema = z.discriminatedUnion("state", [
  notDownloadedDictationStatusSchema,
  downloadingDictationStatusSchema,
  unsupportedDictationStatusSchema,
  helperMissingDictationStatusSchema,
  readyDictationStatusSchema,
]);

export type DictationStatusView = z.infer<typeof dictationStatusViewSchema>;

function callDictationRpc(
  method: "getStatus" | "download",
  signal?: AbortSignal,
): Promise<DictationStatusView> {
  return sdk.plugins.callRpc({
    pluginId: DICTATION_PLUGIN_ID,
    method,
    input: null,
    outputSchema: dictationStatusViewSchema,
    signal,
  });
}

export function requestDictationStatus(
  signal?: AbortSignal,
): Promise<DictationStatusView> {
  return callDictationRpc("getStatus", signal);
}

export function requestDictationDownload(
  signal?: AbortSignal,
): Promise<DictationStatusView> {
  return callDictationRpc("download", signal);
}
