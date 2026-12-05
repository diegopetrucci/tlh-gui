import {
  experimental_resolveExecutablePath as resolveExecutablePath,
  type ProviderUsage,
  type ProviderUsageWindow,
} from "@get-bb/plugin-sdk/provider-bridge";
import {
  DEFAULT_PI_BRIDGE_OPTIONS,
  type PiBridgeOptions,
} from "../bridge-options.js";
import { resolvePiLaunch } from "./rpc-child.js";
import {
  TLH_USAGE_PROVIDERS,
  probeTlhUsageCapability,
  readTlhUsageReport,
  type TlhUsageAccount,
  type TlhUsageProvider,
} from "./tlh-usage.js";

export const TLH_USAGE_UPDATE_MESSAGE = "Update TLH to see usage.";
export const TLH_USAGE_UNREADABLE_MESSAGE = "TLH usage could not be read.";
const TLH_USAGE_ACCOUNT_ERROR_MESSAGE =
  "TLH reported a usage problem for this account.";

export interface PiUsageAccountEntry {
  issuer: TlhUsageProvider;
  accountKey: string | null;
  observedAt: number | null;
  usage: ProviderUsage;
}

export type PiUsageWithAccounts = ProviderUsage & {
  accounts: PiUsageAccountEntry[];
};

export type PiUsageResult =
  | { supported: false }
  | {
      supported: true;
      usage: ProviderUsage & { accounts?: PiUsageAccountEntry[] };
    };

function usageWindows(account: TlhUsageAccount): ProviderUsageWindow[] {
  return account.windows.map((window) => ({
    label: window.label,
    kind: window.kind,
    usedPercent: window.usedPercent,
    resetsAt: window.resetsAt,
  }));
}

function planFields(account: TlhUsageAccount): {
  planLabel: string | null;
  plan: { id: string; multiplier: null } | null;
} {
  const id = account.plan?.id ?? null;
  return {
    planLabel: account.plan?.label ?? null,
    plan: id === null ? null : { id, multiplier: null },
  };
}

function projectAccount(account: TlhUsageAccount): ProviderUsage {
  switch (account.status) {
    case "ok":
      return {
        status: "ok",
        accountEmail: account.accountEmail,
        ...planFields(account),
        accountKey: account.accountKey,
        windows: usageWindows(account),
      };
    case "expired":
      return { status: "expired" };
    case "unauthenticated":
    case "not_configured":
      return { status: "unauthenticated" };
    case "rate_limited":
    case "error":
      return {
        status: "error",
        message: account.message ?? TLH_USAGE_ACCOUNT_ERROR_MESSAGE,
        accountEmail: account.accountEmail,
        planLabel: account.plan?.label ?? null,
      };
  }
}

function orderAccounts(accounts: TlhUsageAccount[]): TlhUsageAccount[] {
  return accounts
    .map((account, index) => ({ account, index }))
    .sort(
      (left, right) =>
        TLH_USAGE_PROVIDERS.indexOf(left.account.provider) -
          TLH_USAGE_PROVIDERS.indexOf(right.account.provider) ||
        left.index - right.index,
    )
    .map((entry) => entry.account);
}

function projectReport(accounts: TlhUsageAccount[]): ProviderUsage {
  const primary =
    accounts.find((account) => account.status === "ok") ?? accounts[0];
  return primary === undefined
    ? { status: "unauthenticated" }
    : projectAccount(primary);
}

function projectUsage(accounts: TlhUsageAccount[]): PiUsageWithAccounts {
  const projected: ProviderUsage = projectReport(accounts);
  return {
    ...projected,
    accounts: accounts.map((account) => ({
      issuer: account.provider,
      accountKey: account.accountKey,
      observedAt: account.observedAt,
      usage: projectAccount(account),
    })),
  };
}

function errorUsage(message: string): PiUsageResult {
  return {
    supported: true,
    usage: { status: "error", message, accountEmail: null, planLabel: null },
  };
}

export async function getPiProviderUsage(
  options: PiBridgeOptions = DEFAULT_PI_BRIDGE_OPTIONS,
): Promise<PiUsageResult> {
  if (options.maintenance !== "tlh") return { supported: false };
  try {
    const launch = resolvePiLaunch(process.env, options);
    if ((await resolveExecutablePath(launch.command)) === null) {
      return { supported: true, usage: { status: "not_installed" } };
    }
    if (!(await probeTlhUsageCapability(options))) {
      return errorUsage(TLH_USAGE_UPDATE_MESSAGE);
    }
    const report = await readTlhUsageReport(options);
    if (report === null) return errorUsage(TLH_USAGE_UNREADABLE_MESSAGE);
    const accounts = orderAccounts(report.accounts);
    return { supported: true, usage: projectUsage(accounts) };
  } catch {
    return errorUsage(TLH_USAGE_UNREADABLE_MESSAGE);
  }
}
