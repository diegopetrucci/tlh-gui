import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mockState = vi.hoisted(() => ({ missingCommands: new Set<string>() }));

vi.mock("@get-bb/plugin-sdk/provider-bridge", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("@get-bb/plugin-sdk/provider-bridge")>();
  return {
    ...original,
    experimental_resolveExecutablePath: vi.fn(async (command: string) =>
      mockState.missingCommands.has(command)
        ? null
        : original.experimental_resolveExecutablePath(command),
    ),
  };
});

import { providerUsageResultSchema } from "@get-bb/plugin-sdk/provider-bridge";
import { PI_BRIDGE_OPTIONS_BY_FLAVOR } from "../bridge-options.js";
import {
  getPiProviderUsage,
  TLH_USAGE_UNREADABLE_MESSAGE,
  TLH_USAGE_UPDATE_MESSAGE,
  type PiUsageResult,
} from "./provider-usage.js";
import { resetTlhUsageMemoForTests } from "./tlh-usage.js";
import {
  installFakeTlh,
  type FakeTlhExecutables,
} from "./tlh-usage.test-support.js";

const TLH = PI_BRIDGE_OPTIONS_BY_FLAVOR.tlh;
const TLH_MAIN = PI_BRIDGE_OPTIONS_BY_FLAVOR["tlh-main"];

const VERSION_WITH_USAGE = JSON.stringify({
  schemaVersion: 1,
  tlhVersion: "0.10.0",
  piVersion: "0.84.4",
  track: "latest-release",
  ref: "v0.10.0",
  repo: "diegopetrucci/the-last-harness",
  agentDir: "~/.the-last-harness/agent",
  capabilities: ["usage-json"],
});

const VERSION_WITHOUT_USAGE = JSON.stringify({
  schemaVersion: 1,
  tlhVersion: "0.9.0",
  piVersion: "0.84.4",
  track: "latest-release",
  ref: "v0.9.0",
  repo: "diegopetrucci/the-last-harness",
  agentDir: "~/.the-last-harness/agent",
});

function usageJson(accounts: unknown[]): string {
  return JSON.stringify({ schemaVersion: 1, accounts });
}

function anthropicOk(overrides: Record<string, unknown> = {}) {
  return {
    provider: "anthropic",
    status: "ok",
    accountKey: "anthropic:account:abc",
    accountEmail: "dev@example.com",
    plan: { id: "max", label: "Max" },
    windows: [
      {
        kind: "five-hour",
        label: "Current session",
        usedPercent: 42,
        resetsAt: "2026-12-05T15:00:00.000Z",
      },
      {
        kind: "weekly",
        label: "Weekly limit",
        usedPercent: 71,
        resetsAt: "2026-12-12T00:00:00.000Z",
      },
    ],
    observedAt: 1764943200000,
    retryAfterSeconds: null,
    message: null,
    ...overrides,
  };
}

function codexOk(overrides: Record<string, unknown> = {}) {
  return {
    provider: "openai-codex",
    status: "ok",
    accountKey: "codex:account:xyz",
    accountEmail: "codex@example.com",
    plan: { id: "pro", label: "Pro" },
    windows: [
      {
        kind: "daily",
        label: "Daily limit",
        usedPercent: 12,
        resetsAt: "2026-12-06T00:00:00.000Z",
      },
    ],
    observedAt: 1764943200000,
    retryAfterSeconds: null,
    message: null,
    ...overrides,
  };
}

function codexError(overrides: Record<string, unknown> = {}) {
  return {
    provider: "openai-codex",
    status: "error",
    accountKey: null,
    accountEmail: null,
    plan: null,
    windows: [],
    observedAt: 1764943200000,
    retryAfterSeconds: null,
    message: "Codex credentials are unreadable.",
    ...overrides,
  };
}

let fake: FakeTlhExecutables;

function supported(result: PiUsageResult) {
  if (!result.supported) throw new Error("expected supported usage");
  return result;
}

function stubCapable(payload: string): void {
  vi.stubEnv("FAKE_TLH_VERSION_JSON", VERSION_WITH_USAGE);
  vi.stubEnv("FAKE_TLH_USAGE_JSON", payload);
}

beforeEach(() => {
  resetTlhUsageMemoForTests();
  mockState.missingCommands.clear();
  fake = installFakeTlh();
});

afterEach(() => {
  fake.uninstall();
  resetTlhUsageMemoForTests();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("plain pi", () => {
  it("reports no usage support and never spawns the launcher", async () => {
    expect(await getPiProviderUsage(PI_BRIDGE_OPTIONS_BY_FLAVOR.pi)).toEqual({
      supported: false,
    });
    expect(fake.calls()).toEqual([]);
  });
});

describe.skipIf(process.platform === "win32")("tlh command gating", () => {
  it("reports not_installed without spawning when the command is missing", async () => {
    mockState.missingCommands.add("tlh");
    expect(await getPiProviderUsage(TLH)).toEqual({
      supported: true,
      usage: { status: "not_installed" },
    });
    expect(fake.calls()).toEqual([]);
  });

  it("asks for an update and never runs usage without the capability", async () => {
    vi.stubEnv("FAKE_TLH_VERSION_JSON", VERSION_WITHOUT_USAGE);
    vi.stubEnv("FAKE_TLH_USAGE_JSON", usageJson([anthropicOk()]));
    expect(await getPiProviderUsage(TLH)).toMatchObject({
      supported: true,
      usage: { status: "error", message: TLH_USAGE_UPDATE_MESSAGE },
    });
    expect(fake.calls()).toEqual([["version", "--json"]]);
  });

  it("reports an error when usage cannot be read", async () => {
    stubCapable(usageJson([anthropicOk()]));
    vi.stubEnv("FAKE_TLH_USAGE_EXIT_CODE", "1");
    expect(await getPiProviderUsage(TLH)).toMatchObject({
      supported: true,
      usage: { status: "error", message: TLH_USAGE_UNREADABLE_MESSAGE },
    });
  });

  it("reads usage for the tlh-main flavor too", async () => {
    stubCapable(usageJson([anthropicOk()]));
    expect(await getPiProviderUsage(TLH_MAIN)).toMatchObject({
      supported: true,
      usage: { status: "ok", planLabel: "Max" },
    });
    expect(fake.calls()).toEqual([
      ["version", "--json"],
      ["usage", "--json"],
    ]);
  });
});

describe.skipIf(process.platform === "win32")("usage projection", () => {
  it("projects an ok account with plan, account key and windows", async () => {
    stubCapable(usageJson([anthropicOk()]));
    expect(await getPiProviderUsage(TLH)).toEqual({
      supported: true,
      usage: {
        status: "ok",
        accountEmail: "dev@example.com",
        planLabel: "Max",
        plan: { id: "max", multiplier: null },
        accountKey: "anthropic:account:abc",
        windows: [
          {
            label: "Current session",
            kind: "five-hour",
            usedPercent: 42,
            resetsAt: "2026-12-05T15:00:00.000Z",
          },
          {
            label: "Weekly limit",
            kind: "weekly",
            usedPercent: 71,
            resetsAt: "2026-12-12T00:00:00.000Z",
          },
        ],
        accounts: [
          {
            issuer: "anthropic",
            accountKey: "anthropic:account:abc",
            observedAt: 1764943200000,
            usage: {
              status: "ok",
              accountEmail: "dev@example.com",
              planLabel: "Max",
              plan: { id: "max", multiplier: null },
              accountKey: "anthropic:account:abc",
              windows: [
                {
                  label: "Current session",
                  kind: "five-hour",
                  usedPercent: 42,
                  resetsAt: "2026-12-05T15:00:00.000Z",
                },
                {
                  label: "Weekly limit",
                  kind: "weekly",
                  usedPercent: 71,
                  resetsAt: "2026-12-12T00:00:00.000Z",
                },
              ],
            },
          },
        ],
      },
    });
  });

  it("orders accounts by issuer and picks the first ok account", async () => {
    stubCapable(usageJson([codexOk(), anthropicOk()]));
    const result = supported(await getPiProviderUsage(TLH));
    expect(result.usage.accounts?.map((entry) => entry.issuer)).toEqual([
      "anthropic",
      "openai-codex",
    ]);
    expect(result.usage).toMatchObject({
      status: "ok",
      planLabel: "Max",
      accountKey: "anthropic:account:abc",
    });
  });

  it("keeps an ok account on top when another issuer errors", async () => {
    stubCapable(usageJson([codexError(), anthropicOk()]));
    const result = supported(await getPiProviderUsage(TLH));
    expect(result.usage).toMatchObject({ status: "ok", planLabel: "Max" });
    expect(result.usage.accounts).toEqual([
      {
        issuer: "anthropic",
        accountKey: "anthropic:account:abc",
        observedAt: 1764943200000,
        usage: expect.objectContaining({ status: "ok" }),
      },
      {
        issuer: "openai-codex",
        accountKey: null,
        observedAt: 1764943200000,
        usage: {
          status: "error",
          message: "Codex credentials are unreadable.",
          accountEmail: null,
          planLabel: null,
        },
      },
    ]);
  });

  it("reports an error when every issuer fails", async () => {
    stubCapable(
      usageJson([
        anthropicOk({
          status: "error",
          windows: [],
          message: "Anthropic is down.",
        }),
        codexError(),
      ]),
    );
    const result = supported(await getPiProviderUsage(TLH));
    expect(result.usage).toMatchObject({
      status: "error",
      message: "Anthropic is down.",
    });
    expect(result.usage.accounts).toHaveLength(2);
  });

  it("falls back to a generic message when an error carries none", async () => {
    stubCapable(usageJson([codexError({ message: "  " })]));
    expect(await getPiProviderUsage(TLH)).toMatchObject({
      supported: true,
      usage: {
        status: "error",
        message: "TLH reported a usage problem for this account.",
      },
    });
  });

  it("reports unauthenticated when no issuer is configured", async () => {
    stubCapable(usageJson([]));
    expect(await getPiProviderUsage(TLH)).toEqual({
      supported: true,
      usage: { status: "unauthenticated", accounts: [] },
    });
  });

  it("maps statuses onto the provider usage contract", async () => {
    const cases = [
      { status: "not_configured", expected: { status: "unauthenticated" } },
      { status: "unauthenticated", expected: { status: "unauthenticated" } },
      { status: "expired", expected: { status: "expired" } },
      {
        status: "rate_limited",
        expected: { status: "error", message: "Slow down." },
      },
    ];
    for (const { status, expected } of cases) {
      resetTlhUsageMemoForTests();
      stubCapable(
        usageJson([
          anthropicOk({ status, message: "Slow down.", windows: [] }),
        ]),
      );
      const result = supported(await getPiProviderUsage(TLH));
      expect(result.usage).toMatchObject(expected);
    }
  });

  it("keeps accounts intact through the provider usage result schema", async () => {
    stubCapable(usageJson([codexError(), anthropicOk()]));
    const result = supported(await getPiProviderUsage(TLH));
    const parsed = providerUsageResultSchema.parse(result);
    if (!parsed.supported) throw new Error("expected supported usage");
    expect(parsed.usage.accounts).toEqual(result.usage.accounts);
  });

  it("keeps a bad email and out-of-range percentage inside the contract", async () => {
    stubCapable(
      usageJson([
        anthropicOk({
          accountEmail: "nope",
          windows: [
            {
              kind: "daily",
              label: "Daily limit",
              usedPercent: 250,
              resetsAt: null,
            },
          ],
        }),
      ]),
    );
    const parsed = providerUsageResultSchema.parse(
      await getPiProviderUsage(TLH),
    );
    expect(parsed).toMatchObject({
      supported: true,
      usage: {
        status: "ok",
        accountEmail: null,
        windows: [{ label: "Daily limit", usedPercent: 100 }],
      },
    });
  });

  it("parses every empty and unsupported result", async () => {
    stubCapable(usageJson([]));
    expect(
      providerUsageResultSchema.parse(await getPiProviderUsage(TLH)),
    ).toEqual({
      supported: true,
      usage: { status: "unauthenticated", accounts: [] },
    });

    resetTlhUsageMemoForTests();
    mockState.missingCommands.add("tlh");
    expect(
      providerUsageResultSchema.parse(await getPiProviderUsage(TLH)),
    ).toEqual({
      supported: true,
      usage: { status: "not_installed" },
    });

    expect(
      providerUsageResultSchema.parse(
        await getPiProviderUsage(PI_BRIDGE_OPTIONS_BY_FLAVOR.pi),
      ),
    ).toEqual({ supported: false });
  });
});
