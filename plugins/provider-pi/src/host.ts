import { homedir } from "node:os";
import { experimental_defineHostEntry } from "@get-bb/plugin-sdk/host";
import { experimental_resolveExecutablePath as resolveExecutablePath } from "@get-bb/plugin-sdk/provider-bridge";
import {
  PI_BRIDGE_OPTIONS_BY_FLAVOR,
  PI_FLAVORS,
  type PiFlavor,
} from "./bridge-options.js";
import {
  TLH_USAGE_UNREADABLE_MESSAGE,
  TLH_USAGE_UPDATE_MESSAGE,
} from "./bridge/provider-usage.js";
import { resolvePiLaunch } from "./bridge/rpc-child.js";
import {
  probeTlhUsageCapability,
  readTlhUsageReport,
} from "./bridge/tlh-usage.js";
import {
  piHostContract,
  type TlhUsageAccount,
  type TlhUsageFlavor,
  type TlhUsageIssuer,
} from "./host-contract.js";
import { resolvePiNativeRoots } from "./native-roots.js";

export { experimental_providerBridge } from "./bridge/bridge.js";

function flavorForProviderId(providerId: string): PiFlavor {
  const flavor = PI_FLAVORS.find((candidate) => candidate === providerId);
  if (flavor === undefined) {
    throw new Error(
      `provider-pi cannot resolve native roots for "${providerId}"`,
    );
  }
  return flavor;
}

function emptyAccount(
  issuer: TlhUsageIssuer,
  status: "not_configured" | "error",
  message: string | null,
): TlhUsageAccount {
  return {
    provider: issuer,
    status,
    accountKey: null,
    accountEmail: null,
    plan: null,
    windows: [],
    observedAt: null,
    retryAfterSeconds: null,
    message,
  };
}

async function readTlhUsageAccount(args: {
  providerId: TlhUsageFlavor;
  issuer: TlhUsageIssuer;
}): Promise<TlhUsageAccount> {
  const options = PI_BRIDGE_OPTIONS_BY_FLAVOR[args.providerId];
  const launch = resolvePiLaunch(process.env, options);
  if ((await resolveExecutablePath(launch.command)) === null) {
    return emptyAccount(args.issuer, "not_configured", null);
  }
  if (!(await probeTlhUsageCapability(options))) {
    return emptyAccount(args.issuer, "error", TLH_USAGE_UPDATE_MESSAGE);
  }
  const report = await readTlhUsageReport(options, args.issuer);
  if (report === null) {
    return emptyAccount(args.issuer, "error", TLH_USAGE_UNREADABLE_MESSAGE);
  }
  return (
    report.accounts.find((account) => account.provider === args.issuer) ??
    emptyAccount(args.issuer, "error", TLH_USAGE_UNREADABLE_MESSAGE)
  );
}

export default experimental_defineHostEntry({
  contract: piHostContract,
  handlers: {
    resolveNativeRoots: ({ providerId }) =>
      resolvePiNativeRoots({
        homeDir: homedir(),
        env: process.env,
        flavor: flavorForProviderId(providerId),
      }),
    getTlhUsage: (input) => readTlhUsageAccount(input),
  },
});
