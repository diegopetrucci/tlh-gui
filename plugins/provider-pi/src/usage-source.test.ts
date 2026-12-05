import {
  createFakePluginHost,
  makeHostResponse,
} from "@get-bb/plugin-sdk/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PI_BRIDGE_OPTIONS_BY_FLAVOR, PI_FLAVORS } from "./bridge-options.js";
import {
  TLH_USAGE_FLAVORS,
  piHostContract,
  tlhUsageAccountSchema,
  type TlhUsageAccount,
  type TlhUsageIssuer,
} from "./host-contract.js";
import {
  usageFetchMethod,
  usageListMethod,
  usageMeasurementSchema,
  usageResourceListSchema,
} from "./usage-contract.js";
import { registerUsageSource } from "./usage-source.js";

interface ProviderListEntry {
  id: string;
  displayName: string;
  pluginId: string;
}

interface HostCall {
  hostId: string;
  providerId: string;
  issuer: TlhUsageIssuer;
}

const DEFAULT_PROVIDERS: ProviderListEntry[] = [
  { id: "tlh", displayName: "TLH", pluginId: "provider-pi" },
  { id: "tlh-main", displayName: "TLH main", pluginId: "provider-pi" },
  { id: "pi", displayName: "Pi", pluginId: "provider-pi" },
  { id: "foreign", displayName: "Foreign", pluginId: "unrelated" },
];

function account(
  issuer: TlhUsageIssuer,
  overrides: Partial<TlhUsageAccount> = {},
): TlhUsageAccount {
  return tlhUsageAccountSchema.parse({
    provider: issuer,
    status: "ok",
    accountKey: null,
    accountEmail: null,
    plan: null,
    windows: [],
    observedAt: 1,
    retryAfterSeconds: null,
    message: null,
    ...overrides,
  });
}

function locator(
  hostId: string,
  providerId: string,
  issuer: TlhUsageIssuer,
): string {
  return JSON.stringify([hostId, providerId, issuer]);
}

function createHost(
  options: {
    hosts?: ReturnType<typeof makeHostResponse>[];
    providers?: ProviderListEntry[];
    read?: (call: HostCall) => TlhUsageAccount | Promise<TlhUsageAccount>;
  } = {},
) {
  const hosts = options.hosts ?? [
    makeHostResponse({ id: "host", name: "Host", status: "connected" }),
  ];
  let providers = options.providers ?? DEFAULT_PROVIDERS;
  const hostCalls: HostCall[] = [];
  const { bb, harness } = createFakePluginHost({
    pluginId: "provider-pi",
    sdk: {
      hosts: {
        list: async () => hosts,
        get: async ({ hostId }) => {
          const found = hosts.find((host) => host.id === hostId);
          if (found === undefined) {
            throw Object.assign(new Error("Host not found"), { status: 404 });
          }
          return found;
        },
      },
      providers: {
        list: async () => providers,
      },
    },
    experimental_callHostRpc: async (call) => {
      if (call.method !== "getTlhUsage") {
        throw new Error(`unexpected host method ${call.method}`);
      }
      const input = piHostContract.getTlhUsage.input.parse(call.input);
      const hostCall = { hostId: call.hostId, ...input };
      hostCalls.push(hostCall);
      if (options.read === undefined) {
        throw new Error("no host read stub");
      }
      return options.read(hostCall);
    },
  });
  registerUsageSource(bb);
  return {
    harness,
    hostCalls,
    setProviders(next: ProviderListEntry[]) {
      providers = next;
    },
    async fetch(
      hostId: string,
      providerId: string,
      issuer: TlhUsageIssuer,
      refresh = false,
    ) {
      return usageMeasurementSchema.parse(
        await harness.behavior.callRpc(usageFetchMethod, {
          resourceId: locator(hostId, providerId, issuer),
          refresh,
        }),
      );
    },
    async list() {
      return usageResourceListSchema.parse(
        await harness.behavior.callRpc(usageListMethod, {}),
      );
    },
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("the TLH usage source inventory", () => {
  it("publishes two fixed rows per TLH flavor without calling a host entry", async () => {
    const plugin = createHost({
      hosts: [
        makeHostResponse({ id: "online", name: "Online", status: "connected" }),
        makeHostResponse({
          id: "offline",
          name: "Offline",
          status: "disconnected",
        }),
      ],
    });
    try {
      const inventory = await plugin.list();
      expect(inventory.resources.map((resource) => resource.id)).toEqual([
        locator("online", "tlh", "anthropic"),
        locator("online", "tlh", "openai-codex"),
        locator("online", "tlh-main", "anthropic"),
        locator("online", "tlh-main", "openai-codex"),
        locator("offline", "tlh", "anthropic"),
        locator("offline", "tlh", "openai-codex"),
        locator("offline", "tlh-main", "anthropic"),
        locator("offline", "tlh-main", "openai-codex"),
      ]);
      expect(inventory.resources.map((resource) => resource.label)).toEqual([
        "Claude",
        "ChatGPT",
        "Claude",
        "ChatGPT",
        "Claude",
        "ChatGPT",
        "Claude",
        "ChatGPT",
      ]);
      expect(
        inventory.resources.map((resource) => resource.providerId),
      ).toEqual([
        "tlh",
        "tlh",
        "tlh-main",
        "tlh-main",
        "tlh",
        "tlh",
        "tlh-main",
        "tlh-main",
      ]);
      expect(inventory.resources[0]?.scope).toEqual({
        kind: "host",
        hostId: "online",
        hostName: "Online",
      });
      expect(plugin.hostCalls).toEqual([]);
      expect(plugin.harness.inspection.sdk.callsTo("providers.list")).toEqual([
        [{ hostId: "online", capability: "usage" }],
        [{ hostId: "offline", capability: "usage" }],
      ]);
      expect(TLH_USAGE_FLAVORS).toEqual(
        PI_FLAVORS.filter(
          (flavor) => PI_BRIDGE_OPTIONS_BY_FLAVOR[flavor].maintenance === "tlh",
        ),
      );
    } finally {
      await plugin.harness.lifecycle.dispose();
    }
  });
});

describe("the TLH usage source measurements", () => {
  it("collects only the requested issuer and reports both accounts of one flavor separately", async () => {
    const plugin = createHost({
      read: ({ issuer }) =>
        issuer === "anthropic"
          ? account("anthropic", {
              accountKey: "anthropic:account:1",
              accountEmail: "dev@example.com",
            })
          : account("openai-codex", { accountKey: "openai-codex:account:2" }),
    });
    try {
      expect(await plugin.fetch("host", "tlh", "anthropic")).toMatchObject({
        accountKey: "anthropic:account:1",
        usage: { status: "ok", accountEmail: "dev@example.com" },
      });
      expect(plugin.hostCalls).toEqual([
        { hostId: "host", providerId: "tlh", issuer: "anthropic" },
      ]);
      expect(await plugin.fetch("host", "tlh", "openai-codex")).toMatchObject({
        accountKey: "openai-codex:account:2",
        usage: { status: "ok", accountEmail: null },
      });
      expect(plugin.hostCalls).toEqual([
        { hostId: "host", providerId: "tlh", issuer: "anthropic" },
        { hostId: "host", providerId: "tlh", issuer: "openai-codex" },
      ]);
      const inventory = await plugin.list();
      expect(
        inventory.resources.map((resource) => [
          resource.id,
          resource.accountKey,
        ]),
      ).toEqual([
        [locator("host", "tlh", "anthropic"), "anthropic:account:1"],
        [locator("host", "tlh", "openai-codex"), "openai-codex:account:2"],
        [locator("host", "tlh-main", "anthropic"), null],
        [locator("host", "tlh-main", "openai-codex"), null],
      ]);
    } finally {
      await plugin.harness.lifecycle.dispose();
    }
  });

  it("maps every TLH account state onto the usage contract", async () => {
    const accounts = new Map<string, TlhUsageAccount>([
      [
        locator("host", "tlh", "anthropic"),
        account("anthropic", {
          plan: { id: "max", label: "Max" },
          accountEmail: "dev@example.com",
          windows: [
            {
              kind: "weekly",
              label: "Weekly limit",
              usedPercent: 120,
              resetsAt: "2026-12-05T15:00:00.000Z",
            },
          ],
        }),
      ],
      [
        locator("host", "tlh", "openai-codex"),
        account("openai-codex", {
          plan: { id: "claude-team-5x", label: "Claude Team" },
          status: "not_configured",
        }),
      ],
      [
        locator("host", "tlh-main", "anthropic"),
        account("anthropic", { status: "expired" }),
      ],
      [
        locator("host", "tlh-main", "openai-codex"),
        account("openai-codex", { status: "unauthenticated" }),
      ],
      [
        locator("other", "tlh", "anthropic"),
        account("anthropic", { status: "rate_limited" }),
      ],
      [
        locator("other", "tlh", "openai-codex"),
        account("openai-codex", { accountKey: "openai-codex:account:2" }),
      ],
      [
        locator("other", "tlh-main", "openai-codex"),
        account("openai-codex", {
          status: "error",
          message: "Quota service is down.",
        }),
      ],
    ]);
    const plugin = createHost({
      hosts: [
        makeHostResponse({ id: "host", name: "Host", status: "connected" }),
        makeHostResponse({ id: "other", name: "Other", status: "connected" }),
      ],
      read: ({ hostId, providerId, issuer }) => {
        const found = accounts.get(locator(hostId, providerId, issuer));
        if (found === undefined) throw new Error("unexpected host read");
        return found;
      },
    });
    try {
      expect(await plugin.fetch("host", "tlh", "anthropic")).toMatchObject({
        usage: {
          status: "ok",
          accountEmail: "dev@example.com",
          plan: { id: "max", multiplier: null },
          planLabel: "Max",
          windows: [
            {
              kind: "weekly",
              id: "0:Weekly limit",
              label: "Weekly limit",
              usedPercent: 120,
              resetsAt: "2026-12-05T15:00:00.000Z",
              model: null,
              cost: null,
            },
          ],
        },
      });
      expect(await plugin.fetch("host", "tlh", "openai-codex")).toMatchObject({
        usage: {
          status: "not_installed",
          plan: null,
          planLabel: "Claude Team",
        },
      });
      expect(await plugin.fetch("host", "tlh-main", "anthropic")).toMatchObject(
        { usage: { status: "expired" } },
      );
      expect(
        await plugin.fetch("host", "tlh-main", "openai-codex"),
      ).toMatchObject({ usage: { status: "unauthenticated" } });
      expect(await plugin.fetch("other", "tlh", "anthropic")).toMatchObject({
        usage: {
          status: "error",
          message: "TLH reported a usage problem for this account.",
        },
      });
      expect(await plugin.fetch("other", "tlh", "openai-codex")).toMatchObject({
        usage: { status: "ok" },
      });
      expect(
        await plugin.fetch("other", "tlh-main", "openai-codex"),
      ).toMatchObject({
        usage: { status: "error", message: "Quota service is down." },
      });
    } finally {
      await plugin.harness.lifecycle.dispose();
    }
  });

  it("reports a disconnected machine, removed hosts, and removed providers", async () => {
    const hosts = [
      makeHostResponse({ id: "host", name: "Host", status: "connected" }),
      makeHostResponse({
        id: "offline",
        name: "Offline",
        status: "disconnected",
      }),
    ];
    const plugin = createHost({
      hosts,
      read: ({ issuer }) =>
        account(issuer, { accountEmail: "dev@example.com" }),
    });
    try {
      const measured = await plugin.fetch("host", "tlh", "anthropic");
      expect(measured.observedAt).not.toBeNull();
      expect(await plugin.fetch("offline", "tlh", "anthropic")).toMatchObject({
        accountKey: null,
        observedAt: null,
        usage: { status: "error", message: "Machine is disconnected." },
      });
      expect(plugin.hostCalls).toHaveLength(1);
      hosts[0] = makeHostResponse({
        id: "host",
        name: "Host",
        status: "disconnected",
      });
      expect(await plugin.fetch("host", "tlh", "anthropic")).toMatchObject({
        observedAt: measured.observedAt,
        usage: { status: "error", message: "Machine is disconnected." },
      });
      hosts[0] = makeHostResponse({
        id: "host",
        name: "Host",
        status: "connected",
      });
      await expect(plugin.fetch("missing", "tlh", "anthropic")).rejects.toThrow(
        "Usage resource no longer exists.",
      );
      plugin.setProviders([]);
      expect((await plugin.list()).resources).toEqual([]);
      await expect(plugin.fetch("host", "tlh", "anthropic")).rejects.toThrow(
        "Usage resource no longer exists.",
      );
      expect(plugin.hostCalls).toHaveLength(1);
    } finally {
      await plugin.harness.lifecycle.dispose();
    }
  });

  it("reports an unreadable host answer as a collection failure", async () => {
    const plugin = createHost({
      read: () => {
        throw new Error("host worker exited");
      },
    });
    try {
      expect(await plugin.fetch("host", "tlh", "anthropic")).toMatchObject({
        accountKey: null,
        observedAt: null,
        usage: {
          status: "error",
          message: "Usage could not be collected from this machine.",
        },
      });
    } finally {
      await plugin.harness.lifecycle.dispose();
    }
  });
});

describe("the TLH usage source cache", () => {
  it("serves a measured account for a minute unless refresh asks again", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(1_000_000);
    const reportedAt = 900_000;
    const plugin = createHost({
      read: ({ issuer }) => account(issuer, { observedAt: reportedAt }),
    });
    try {
      const first = await plugin.fetch("host", "tlh", "anthropic");
      expect(first.observedAt).toBe(reportedAt);
      expect(plugin.hostCalls).toHaveLength(1);
      expect(await plugin.fetch("host", "tlh", "anthropic")).toEqual(first);
      expect(plugin.hostCalls).toHaveLength(1);
      vi.setSystemTime(1_059_000);
      expect(await plugin.fetch("host", "tlh", "anthropic")).toEqual(first);
      expect(plugin.hostCalls).toHaveLength(1);
      vi.setSystemTime(1_061_000);
      expect(await plugin.fetch("host", "tlh", "anthropic")).toMatchObject({
        observedAt: reportedAt,
      });
      expect(plugin.hostCalls).toHaveLength(2);
      await plugin.fetch("host", "tlh", "anthropic", true);
      expect(plugin.hostCalls).toHaveLength(3);
    } finally {
      await plugin.harness.lifecycle.dispose();
    }
  });

  it("publishes TLH's observation time and falls back to the receipt time", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(5_000_000);
    const plugin = createHost({
      read: ({ issuer, providerId }) =>
        account(issuer, {
          observedAt: providerId === "tlh" ? 4_000_000 : null,
        }),
    });
    try {
      expect(await plugin.fetch("host", "tlh", "anthropic")).toMatchObject({
        observedAt: 4_000_000,
      });
      expect(await plugin.fetch("host", "tlh-main", "anthropic")).toMatchObject(
        { observedAt: 5_000_000 },
      );
      expect(plugin.hostCalls).toHaveLength(2);
      vi.setSystemTime(5_059_000);
      expect(await plugin.fetch("host", "tlh", "anthropic")).toMatchObject({
        observedAt: 4_000_000,
      });
      expect(plugin.hostCalls).toHaveLength(2);
    } finally {
      await plugin.harness.lifecycle.dispose();
    }
  });

  it("takes the reported account key on ok and keeps the previous one otherwise", async () => {
    let next = account("anthropic", { accountKey: "anthropic:account:1" });
    const plugin = createHost({ read: () => next });
    try {
      expect((await plugin.fetch("host", "tlh", "anthropic")).accountKey).toBe(
        "anthropic:account:1",
      );
      next = account("anthropic", { status: "expired", accountKey: null });
      expect(
        (await plugin.fetch("host", "tlh", "anthropic", true)).accountKey,
      ).toBe("anthropic:account:1");
      next = account("anthropic", { accountKey: null });
      expect(
        (await plugin.fetch("host", "tlh", "anthropic", true)).accountKey,
      ).toBeNull();
      expect((await plugin.list()).resources[0]?.accountKey).toBeNull();
    } finally {
      await plugin.harness.lifecycle.dispose();
    }
  });

  it("stops calling a rate-limited resource until its retry window ends, even when refreshed", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(2_000_000);
    let anthropicCalls = 0;
    let codexCalls = 0;
    const plugin = createHost({
      read: ({ issuer }) => {
        if (issuer === "anthropic") {
          anthropicCalls += 1;
          return anthropicCalls === 2
            ? account(issuer, { status: "rate_limited", retryAfterSeconds: 90 })
            : account(issuer, {
                accountKey: "anthropic:account:1",
                observedAt: Date.now(),
              });
        }
        codexCalls += 1;
        return codexCalls === 2
          ? account(issuer, { status: "rate_limited" })
          : account(issuer, {
              accountKey: "openai-codex:account:2",
              observedAt: Date.now(),
            });
      },
    });
    try {
      const measured = await plugin.fetch("host", "tlh", "anthropic");
      expect(measured.observedAt).toBe(2_000_000);
      const codexMeasured = await plugin.fetch("host", "tlh", "openai-codex");
      expect(codexMeasured.observedAt).toBe(2_000_000);
      vi.setSystemTime(2_061_000);
      expect(
        await plugin.fetch("host", "tlh", "anthropic", true),
      ).toMatchObject({
        accountKey: "anthropic:account:1",
        observedAt: 2_000_000,
        usage: { status: "error" },
      });
      expect(
        await plugin.fetch("host", "tlh", "openai-codex", true),
      ).toMatchObject({ observedAt: 2_000_000, usage: { status: "error" } });
      expect(anthropicCalls).toBe(2);
      expect(codexCalls).toBe(2);
      vi.setSystemTime(2_152_000);
      expect(
        await plugin.fetch("host", "tlh", "anthropic", true),
      ).toMatchObject({ observedAt: 2_152_000, usage: { status: "ok" } });
      expect(anthropicCalls).toBe(3);
      expect(
        await plugin.fetch("host", "tlh", "openai-codex", true),
      ).toMatchObject({ observedAt: 2_000_000, usage: { status: "error" } });
      expect(codexCalls).toBe(2);
      vi.setSystemTime(2_362_000);
      expect(
        await plugin.fetch("host", "tlh", "openai-codex", true),
      ).toMatchObject({ observedAt: 2_362_000, usage: { status: "ok" } });
      expect(codexCalls).toBe(3);
    } finally {
      await plugin.harness.lifecycle.dispose();
    }
  });

  it("coalesces concurrent reads and makes a forced refresh wait for a fresh collection", async () => {
    let finish: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      finish = resolve;
    });
    let measured = 0;
    const plugin = createHost({
      read: async ({ issuer }) => {
        measured += 1;
        await gate;
        return account(issuer);
      },
    });
    try {
      const first = plugin.fetch("host", "tlh", "anthropic");
      const second = plugin.fetch("host", "tlh", "anthropic");
      const refreshed = plugin.fetch("host", "tlh", "anthropic", true);
      await vi.waitFor(() => expect(plugin.hostCalls).toHaveLength(1));
      expect(measured).toBe(1);
      finish?.();
      await expect(first).resolves.toMatchObject({ usage: { status: "ok" } });
      await expect(second).resolves.toMatchObject({ usage: { status: "ok" } });
      await expect(refreshed).resolves.toMatchObject({
        usage: { status: "ok" },
      });
      expect(plugin.hostCalls).toHaveLength(2);
      expect(measured).toBe(2);
    } finally {
      await plugin.harness.lifecycle.dispose();
    }
  });
});
