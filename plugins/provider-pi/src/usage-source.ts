import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import {
  TLH_USAGE_FLAVORS,
  piHostContract,
  tlhUsageFlavorSchema,
  tlhUsageIssuerSchema,
  type TlhUsageAccount,
  type TlhUsageIssuer,
} from "./host-contract.js";
import {
  usageFetchMethod,
  usageListMethod,
  usageMeasurementSchema,
  usageSourceRpcContract,
  type UsageMeasurement,
} from "./usage-contract.js";

const PROVIDER_PLUGIN_ID = "provider-pi";
const OK_CACHE_TTL_MS = 60_000;
const DEFAULT_RATE_LIMIT_BACKOFF_SECONDS = 300;
const GONE_MESSAGE = "Usage resource no longer exists.";
const DISCONNECTED_MESSAGE = "Machine is disconnected.";
const HOST_FAILURE_MESSAGE = "Usage could not be collected from this machine.";
const ACCOUNT_ERROR_MESSAGE = "TLH reported a usage problem for this account.";

const RESOURCE_LABELS = {
  anthropic: "Claude",
  "openai-codex": "ChatGPT",
} as const satisfies Record<TlhUsageIssuer, string>;

const KNOWN_PLAN_IDS = new Set([
  "free",
  "go",
  "plus",
  "pro",
  "max",
  "ultra",
  "team",
  "business",
  "enterprise",
  "education",
  "edu",
]);

const locatorSchema = z.tuple([
  z.string().min(1),
  tlhUsageFlavorSchema,
  tlhUsageIssuerSchema,
]);

interface CacheEntry {
  measurement: UsageMeasurement;
  receivedAt: number;
  retryAt: number | null;
}

function accountFields(account: TlhUsageAccount) {
  const planId = account.plan?.id ?? null;
  return {
    accountEmail: account.accountEmail,
    planLabel: account.plan?.label ?? null,
    plan:
      planId !== null && KNOWN_PLAN_IDS.has(planId)
        ? { id: planId, multiplier: null }
        : null,
  };
}

function usageFor(account: TlhUsageAccount) {
  switch (account.status) {
    case "ok":
      return {
        status: "ok" as const,
        ...accountFields(account),
        windows: account.windows.map((window, index) => ({
          kind: window.kind,
          id: `${index}:${window.label}`,
          label: window.label,
          usedPercent: window.usedPercent,
          resetsAt: window.resetsAt,
          model: null,
          cost: null,
        })),
      };
    case "not_configured":
      return { status: "not_installed" as const, ...accountFields(account) };
    case "expired":
      return { status: "expired" as const, ...accountFields(account) };
    case "unauthenticated":
      return { status: "unauthenticated" as const, ...accountFields(account) };
    case "rate_limited":
    case "error":
      return {
        status: "error" as const,
        ...accountFields(account),
        message: account.message ?? ACCOUNT_ERROR_MESSAGE,
      };
  }
}

export function registerUsageSource(bb: BbPluginApi): void {
  const host = bb.hosts.experimental_client({ contract: piHostContract });
  const cache = new Map<string, CacheEntry>();
  const pending = new Map<
    string,
    { refresh: boolean; promise: Promise<UsageMeasurement> }
  >();

  const load = async (
    resourceId: string,
    refresh: boolean,
  ): Promise<UsageMeasurement> => {
    const [hostId, providerId, issuer] = locatorSchema.parse(
      JSON.parse(resourceId),
    );
    const availableHost = await bb.sdk.hosts
      .get({ hostId })
      .catch((error: unknown) => {
        if (error instanceof Error && "status" in error && error.status === 404)
          throw new Error(GONE_MESSAGE);
        throw error;
      });
    const cached = cache.get(resourceId);
    const previous = cached?.measurement;
    const unavailable = (message: string) =>
      usageMeasurementSchema.parse({
        accountKey: previous?.accountKey ?? null,
        observedAt: previous?.observedAt ?? null,
        usage: {
          status: "error",
          accountEmail: null,
          planLabel: null,
          message,
        },
      });
    if (availableHost.status === "disconnected")
      return unavailable(DISCONNECTED_MESSAGE);
    const providers = await bb.sdk.providers.list({
      hostId,
      capability: "usage",
    });
    if (
      !providers.some(
        (provider) =>
          provider.id === providerId &&
          provider.pluginId === PROVIDER_PLUGIN_ID,
      )
    )
      throw new Error(GONE_MESSAGE);
    if (
      cached !== undefined &&
      cached.retryAt !== null &&
      cached.retryAt > Date.now()
    )
      return cached.measurement;
    if (
      !refresh &&
      cached !== undefined &&
      cached.measurement.usage.status === "ok" &&
      Date.now() - cached.receivedAt < OK_CACHE_TTL_MS
    )
      return cached.measurement;
    const promise = (async () => {
      try {
        const account = await host.call(
          "getTlhUsage",
          { providerId, issuer },
          { hostId },
        );
        const receivedAt = Date.now();
        const ok = account.status === "ok";
        const value = usageMeasurementSchema.parse({
          accountKey: ok
            ? account.accountKey
            : (account.accountKey ?? previous?.accountKey ?? null),
          observedAt: ok
            ? (account.observedAt ?? receivedAt)
            : (previous?.observedAt ?? null),
          usage: usageFor(account),
        });
        cache.set(resourceId, {
          measurement: value,
          receivedAt,
          retryAt:
            account.status === "rate_limited"
              ? receivedAt +
                (account.retryAfterSeconds ??
                  DEFAULT_RATE_LIMIT_BACKOFF_SECONDS) *
                  1000
              : null,
        });
        return value;
      } catch {
        return unavailable(HOST_FAILURE_MESSAGE);
      }
    })();
    return promise;
  };

  const collect = async (
    resourceId: string,
    refresh: boolean,
  ): Promise<UsageMeasurement> => {
    const running = pending.get(resourceId);
    if (running) {
      if (!refresh || running.refresh) return running.promise;
      await running.promise.catch(() => undefined);
      return collect(resourceId, refresh);
    }
    const promise = load(resourceId, refresh).finally(() =>
      pending.delete(resourceId),
    );
    pending.set(resourceId, { refresh, promise });
    return promise;
  };

  bb.rpc.register(
    usageSourceRpcContract,
    {
      async [usageListMethod]() {
        const availableHosts = await bb.sdk.hosts.list();
        const resources = (
          await Promise.all(
            availableHosts.map(async (availableHost) => {
              const providers = await bb.sdk.providers.list({
                hostId: availableHost.id,
                capability: "usage",
              });
              return providers
                .filter(
                  (provider) =>
                    TLH_USAGE_FLAVORS.some(
                      (flavor) => flavor === provider.id,
                    ) && provider.pluginId === PROVIDER_PLUGIN_ID,
                )
                .flatMap((provider) =>
                  tlhUsageIssuerSchema.options.map((issuer) => {
                    const id = JSON.stringify([
                      availableHost.id,
                      provider.id,
                      issuer,
                    ]);
                    return {
                      id,
                      accountKey: cache.get(id)?.measurement.accountKey ?? null,
                      providerId: provider.id,
                      label: RESOURCE_LABELS[issuer],
                      scope: {
                        kind: "host" as const,
                        hostId: availableHost.id,
                        hostName: availableHost.name,
                      },
                    };
                  }),
                );
            }),
          )
        ).flat();
        const ids = new Set(resources.map((resource) => resource.id));
        for (const id of cache.keys()) if (!ids.has(id)) cache.delete(id);
        return { resources };
      },
      [usageFetchMethod]: ({ resourceId, refresh }) =>
        collect(resourceId, refresh),
    },
    {
      experimental_discoverable: true,
      experimental_description:
        "Host-local TLH subscription usage owned by the TLH provider plugin. Inventory reads metadata only. Independent of display plugins.",
    },
  );
}
