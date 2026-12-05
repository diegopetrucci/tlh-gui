import { defineRpcContract } from "@get-bb/plugin-sdk";
import { experimental_nativeRootsHostContract } from "@get-bb/plugin-sdk/host";
import { z } from "zod";
import type { PiFlavor } from "./bridge-options.js";
import {
  TLH_USAGE_PROVIDERS,
  type TlhUsageProvider,
} from "./tlh-usage-providers.js";

export const TLH_USAGE_FLAVORS = [
  "tlh",
  "tlh-main",
] as const satisfies readonly PiFlavor[];

export const tlhUsageFlavorSchema = z.enum(TLH_USAGE_FLAVORS);
export const tlhUsageIssuerSchema = z.enum(TLH_USAGE_PROVIDERS);

export type TlhUsageFlavor = z.infer<typeof tlhUsageFlavorSchema>;
export type TlhUsageIssuer = TlhUsageProvider;

export const tlhUsageAccountSchema = z
  .object({
    provider: tlhUsageIssuerSchema,
    status: z.enum([
      "ok",
      "not_configured",
      "unauthenticated",
      "expired",
      "rate_limited",
      "error",
    ]),
    accountKey: z.string().min(1).nullable(),
    accountEmail: z.string().min(1).nullable(),
    plan: z
      .object({
        id: z.string().min(1).nullable(),
        label: z.string().min(1).nullable(),
      })
      .strict()
      .nullable(),
    windows: z.array(
      z
        .object({
          kind: z.enum(["five-hour", "daily", "weekly", "custom"]),
          label: z.string().min(1),
          usedPercent: z.number().nonnegative(),
          resetsAt: z.string().min(1).nullable(),
        })
        .strict(),
    ),
    observedAt: z.number().int().nonnegative().nullable(),
    retryAfterSeconds: z.number().int().nonnegative().nullable(),
    message: z.string().min(1).nullable(),
  })
  .strict();
export type TlhUsageAccount = z.infer<typeof tlhUsageAccountSchema>;

export const tlhUsageHostContract = defineRpcContract({
  getTlhUsage: {
    input: z
      .object({
        providerId: tlhUsageFlavorSchema,
        issuer: tlhUsageIssuerSchema,
      })
      .strict(),
    output: tlhUsageAccountSchema,
  },
});

export const piHostContract = {
  ...experimental_nativeRootsHostContract,
  ...tlhUsageHostContract,
};
