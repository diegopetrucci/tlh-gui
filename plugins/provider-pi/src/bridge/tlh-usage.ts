import { experimental_clampPercent as clampPercent } from "@get-bb/plugin-sdk/provider-bridge";
import { experimental_execHostFile as execHostFile } from "@get-bb/plugin-sdk/process";
import { z } from "zod";
import type { PiBridgeOptions } from "../bridge-options.js";
import {
  TLH_USAGE_PROVIDERS,
  type TlhUsageProvider,
} from "../tlh-usage-providers.js";
import { resolvePiLaunch } from "./rpc-child.js";
import { probeTlhVersionJson } from "./tlh-maintenance.js";

export { TLH_USAGE_PROVIDERS, type TlhUsageProvider };

export const TLH_USAGE_CAPABILITY = "usage-json";

export type TlhUsageStatus =
  | "ok"
  | "not_configured"
  | "unauthenticated"
  | "expired"
  | "rate_limited"
  | "error";

export type TlhUsageWindowKind = "five-hour" | "daily" | "weekly" | "custom";

export interface TlhUsageWindow {
  kind: TlhUsageWindowKind;
  label: string;
  usedPercent: number;
  resetsAt: string | null;
}

export interface TlhUsageAccount {
  provider: TlhUsageProvider;
  status: TlhUsageStatus;
  accountKey: string | null;
  accountEmail: string | null;
  plan: { id: string | null; label: string | null } | null;
  windows: TlhUsageWindow[];
  observedAt: number | null;
  retryAfterSeconds: number | null;
  message: string | null;
}

export interface TlhUsageReport {
  accounts: TlhUsageAccount[];
}

const TLH_USAGE_TIMEOUT_MS = 20_000;
const TLH_USAGE_MAX_OUTPUT_BYTES = 256 * 1024;
const TLH_CAPABILITY_TTL_MS = 30_000;
const MAX_ACCOUNTS = 4;
const MAX_WINDOWS = 8;
const MAX_TEXT_CHARS = 200;
const MAX_EMAIL_CHARS = 254;
const MAX_EMAIL_FIELD_CHARS = 320;
const MAX_TIMESTAMP_CHARS = 64;

const EMAIL_RE = /^[^\s@\p{Cc}]+@[^\s@\p{Cc}]+\.[^\s@\p{Cc}]+$/u;

const tlhUsageWindowSchema = z.object({
  kind: z.enum(["five-hour", "daily", "weekly", "custom"]).catch("custom"),
  label: z.string().max(MAX_TEXT_CHARS).nullish(),
  usedPercent: z.number().nullish(),
  resetsAt: z.string().max(MAX_TIMESTAMP_CHARS).nullish(),
});

const tlhUsageAccountSchema = z.object({
  provider: z.enum(TLH_USAGE_PROVIDERS),
  status: z.enum([
    "ok",
    "not_configured",
    "unauthenticated",
    "expired",
    "rate_limited",
    "error",
  ]),
  accountKey: z.string().max(MAX_TEXT_CHARS).nullish(),
  accountEmail: z.string().max(MAX_EMAIL_FIELD_CHARS).nullish(),
  plan: z
    .object({
      id: z.string().max(MAX_TEXT_CHARS).nullish(),
      label: z.string().max(MAX_TEXT_CHARS).nullish(),
    })
    .nullish(),
  windows: z.array(tlhUsageWindowSchema).max(MAX_WINDOWS).nullish(),
  observedAt: z.number().int().nonnegative().nullish(),
  retryAfterSeconds: z.number().nullish(),
  message: z.string().max(MAX_TEXT_CHARS).nullish(),
});

const tlhUsageReportSchema = z.object({
  schemaVersion: z.literal(1),
  accounts: z.array(z.unknown()).max(MAX_ACCOUNTS),
});

function textOrNull(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed === undefined || trimmed === "" ? null : trimmed;
}

function emailOrNull(value: string | null | undefined): string | null {
  const text = textOrNull(value);
  return text !== null && text.length <= MAX_EMAIL_CHARS && EMAIL_RE.test(text)
    ? text
    : null;
}

function isoTimestampOrNull(value: string | null | undefined): string | null {
  const text = textOrNull(value);
  if (text === null) return null;
  const parsed = new Date(text);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

function sanitizeWindow(
  window: z.infer<typeof tlhUsageWindowSchema>,
): TlhUsageWindow | null {
  const label = textOrNull(window.label);
  if (
    label === null ||
    window.usedPercent === null ||
    window.usedPercent === undefined
  ) {
    return null;
  }
  return {
    kind: window.kind,
    label,
    usedPercent: clampPercent(window.usedPercent),
    resetsAt: isoTimestampOrNull(window.resetsAt),
  };
}

function sanitizeAccount(
  account: z.infer<typeof tlhUsageAccountSchema>,
): TlhUsageAccount {
  const planId = textOrNull(account.plan?.id);
  const planLabel = textOrNull(account.plan?.label);
  return {
    provider: account.provider,
    status: account.status,
    accountKey: textOrNull(account.accountKey),
    accountEmail: emailOrNull(account.accountEmail),
    plan:
      planId === null && planLabel === null
        ? null
        : { id: planId, label: planLabel },
    windows: (account.windows ?? [])
      .map(sanitizeWindow)
      .filter((window): window is TlhUsageWindow => window !== null),
    observedAt: account.observedAt ?? null,
    retryAfterSeconds:
      account.retryAfterSeconds === null ||
      account.retryAfterSeconds === undefined
        ? null
        : Math.max(0, Math.round(account.retryAfterSeconds)),
    message: textOrNull(account.message),
  };
}

function memoKey(
  options: PiBridgeOptions,
  provider?: TlhUsageProvider,
): string {
  return JSON.stringify([
    options.piFlavor,
    options.command,
    options.agentDir ?? null,
    provider ?? null,
  ]);
}

const capabilityMemo = new Map<
  string,
  { expiresAt: number; value: Promise<boolean> }
>();

export function probeTlhUsageCapability(
  options: PiBridgeOptions,
): Promise<boolean> {
  const key = memoKey(options);
  const now = Date.now();
  const cached = capabilityMemo.get(key);
  if (cached !== undefined && cached.expiresAt > now) return cached.value;
  const value = probeTlhVersionJson(options).then((json) =>
    (json?.capabilities ?? []).includes(TLH_USAGE_CAPABILITY),
  );
  capabilityMemo.set(key, { expiresAt: now + TLH_CAPABILITY_TTL_MS, value });
  return value;
}

async function runTlhUsage(
  options: PiBridgeOptions,
  provider?: TlhUsageProvider,
): Promise<TlhUsageReport | null> {
  let launch: ReturnType<typeof resolvePiLaunch>;
  try {
    launch = resolvePiLaunch(process.env, options);
  } catch {
    return null;
  }
  const args = [
    ...launch.args,
    "usage",
    ...(provider === undefined ? [] : ["--provider", provider]),
    "--json",
  ];
  let stdout: string;
  try {
    ({ stdout } = await execHostFile(launch.command, args, {
      timeout: TLH_USAGE_TIMEOUT_MS,
      maxBuffer: TLH_USAGE_MAX_OUTPUT_BYTES,
    }));
  } catch {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout) as unknown;
  } catch {
    return null;
  }
  const result = tlhUsageReportSchema.safeParse(parsed);
  if (!result.success) return null;
  const accounts = result.data.accounts.flatMap((entry) => {
    const parsedAccount = tlhUsageAccountSchema.safeParse(entry);
    return parsedAccount.success ? [sanitizeAccount(parsedAccount.data)] : [];
  });
  return { accounts };
}

const usageMemo = new Map<string, Promise<TlhUsageReport | null>>();

export function readTlhUsageReport(
  options: PiBridgeOptions,
  provider?: TlhUsageProvider,
): Promise<TlhUsageReport | null> {
  const key = memoKey(options, provider);
  const pending = usageMemo.get(key);
  if (pending !== undefined) return pending;
  const request = runTlhUsage(options, provider).finally(() => {
    if (usageMemo.get(key) === request) usageMemo.delete(key);
  });
  usageMemo.set(key, request);
  return request;
}

export function resetTlhUsageMemoForTests(): void {
  capabilityMemo.clear();
  usageMemo.clear();
}
