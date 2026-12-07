import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { dictationStatusSchema } from "./status.js";

export const DICTATION_STATUS_TAG = "dictation:status";

export const dictationRpcContract = defineRpcContract({
  getStatus: {
    input: z.null(),
    output: dictationStatusSchema,
    tags: () => [DICTATION_STATUS_TAG],
  },
  download: {
    input: z.null(),
    output: dictationStatusSchema,
  },
  remove: {
    input: z.null(),
    output: dictationStatusSchema,
  },
});
