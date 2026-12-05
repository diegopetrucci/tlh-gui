import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PI_BRIDGE_OPTIONS_BY_FLAVOR } from "../bridge-options.js";
import {
  probeTlhUsageCapability,
  readTlhUsageReport,
  resetTlhUsageMemoForTests,
} from "./tlh-usage.js";
import {
  installFakeTlh,
  type FakeTlhExecutables,
} from "./tlh-usage.test-support.js";

const TLH = PI_BRIDGE_OPTIONS_BY_FLAVOR.tlh;

function versionJson(capabilities?: unknown): string {
  return JSON.stringify({
    schemaVersion: 1,
    tlhVersion: "0.10.0",
    piVersion: "0.84.4",
    track: "latest-release",
    ref: "v0.10.0",
    repo: "diegopetrucci/the-last-harness",
    agentDir: "~/.the-last-harness/agent",
    ...(capabilities === undefined ? {} : { capabilities }),
  });
}

function usageJson(accounts: unknown[]): string {
  return JSON.stringify({ schemaVersion: 1, accounts });
}

function anthropicAccount(overrides: Record<string, unknown> = {}) {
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
    ],
    observedAt: 1764943200000,
    retryAfterSeconds: null,
    message: null,
    ...overrides,
  };
}

let fake: FakeTlhExecutables;

beforeEach(() => {
  resetTlhUsageMemoForTests();
  fake = installFakeTlh();
});

afterEach(() => {
  fake.uninstall();
  resetTlhUsageMemoForTests();
  vi.unstubAllEnvs();
});

describe.skipIf(process.platform === "win32")("probeTlhUsageCapability", () => {
  it("reports the usage-json capability from version --json", async () => {
    vi.stubEnv("FAKE_TLH_VERSION_JSON", versionJson(["usage-json"]));
    expect(await probeTlhUsageCapability(TLH)).toBe(true);
    expect(fake.calls()).toEqual([["version", "--json"]]);
  });

  it("reports no capability when version --json omits capabilities", async () => {
    vi.stubEnv("FAKE_TLH_VERSION_JSON", versionJson());
    expect(await probeTlhUsageCapability(TLH)).toBe(false);
  });

  it("reports no capability when version --json is unsupported", async () => {
    expect(await probeTlhUsageCapability(TLH)).toBe(false);
    expect(fake.calls()).toEqual([["version", "--json"]]);
  });

  it("memoizes the probe and re-probes after a reset", async () => {
    vi.stubEnv("FAKE_TLH_VERSION_JSON", versionJson(["usage-json"]));
    await probeTlhUsageCapability(TLH);
    await probeTlhUsageCapability(TLH);
    expect(fake.calls()).toEqual([["version", "--json"]]);
    resetTlhUsageMemoForTests();
    await probeTlhUsageCapability(TLH);
    expect(fake.calls()).toEqual([
      ["version", "--json"],
      ["version", "--json"],
    ]);
  });
});

describe.skipIf(process.platform === "win32")("readTlhUsageReport", () => {
  it("runs usage --json for every configured issuer", async () => {
    vi.stubEnv("FAKE_TLH_USAGE_JSON", usageJson([anthropicAccount()]));
    await readTlhUsageReport(TLH);
    expect(fake.calls()).toEqual([["usage", "--json"]]);
  });

  it("scopes the command to one issuer", async () => {
    vi.stubEnv("FAKE_TLH_USAGE_JSON", usageJson([]));
    await readTlhUsageReport(TLH, "openai-codex");
    expect(fake.calls()).toEqual([
      ["usage", "--provider", "openai-codex", "--json"],
    ]);
  });

  it("parses a report that matches the TLH contract", async () => {
    vi.stubEnv("FAKE_TLH_USAGE_JSON", usageJson([anthropicAccount()]));
    expect(await readTlhUsageReport(TLH)).toEqual({
      accounts: [
        {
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
          ],
          observedAt: 1764943200000,
          retryAfterSeconds: null,
          message: null,
        },
      ],
    });
  });

  it("parses a verbatim TLH usage report", async () => {
    vi.stubEnv(
      "FAKE_TLH_USAGE_JSON",
      `{
  "schemaVersion": 1,
  "accounts": [
    {
      "provider": "anthropic",
      "status": "ok",
      "accountKey": "anthropic:account:0f3c",
      "accountEmail": "dev@example.com",
      "plan": { "id": "max", "label": "Max" },
      "windows": [
        {
          "kind": "five-hour",
          "label": "Current session",
          "usedPercent": 37,
          "resetsAt": "2026-12-05T15:00:00.000Z"
        },
        {
          "kind": "weekly",
          "label": "Weekly limit",
          "usedPercent": 64,
          "resetsAt": "2026-12-12T00:00:00.000Z"
        }
      ],
      "observedAt": 1764943200000,
      "retryAfterSeconds": null,
      "message": null
    },
    {
      "provider": "openai-codex",
      "status": "rate_limited",
      "accountKey": "openai:chatgpt:acct_123",
      "accountEmail": "dev@example.com",
      "plan": { "id": "pro", "label": "Pro" },
      "windows": [
        {
          "kind": "daily",
          "label": "Daily limit",
          "usedPercent": 100,
          "resetsAt": null
        }
      ],
      "observedAt": 1764943215000,
      "retryAfterSeconds": 900,
      "message": "Codex is rate limited until the daily window resets."
    }
  ]
}`,
    );
    expect(await readTlhUsageReport(TLH)).toEqual({
      accounts: [
        {
          provider: "anthropic",
          status: "ok",
          accountKey: "anthropic:account:0f3c",
          accountEmail: "dev@example.com",
          plan: { id: "max", label: "Max" },
          windows: [
            {
              kind: "five-hour",
              label: "Current session",
              usedPercent: 37,
              resetsAt: "2026-12-05T15:00:00.000Z",
            },
            {
              kind: "weekly",
              label: "Weekly limit",
              usedPercent: 64,
              resetsAt: "2026-12-12T00:00:00.000Z",
            },
          ],
          observedAt: 1764943200000,
          retryAfterSeconds: null,
          message: null,
        },
        {
          provider: "openai-codex",
          status: "rate_limited",
          accountKey: "openai:chatgpt:acct_123",
          accountEmail: "dev@example.com",
          plan: { id: "pro", label: "Pro" },
          windows: [
            {
              kind: "daily",
              label: "Daily limit",
              usedPercent: 100,
              resetsAt: null,
            },
          ],
          observedAt: 1764943215000,
          retryAfterSeconds: 900,
          message: "Codex is rate limited until the daily window resets.",
        },
      ],
    });
  });

  it("sanitizes emails, percentages, timestamps and blank strings", async () => {
    vi.stubEnv(
      "FAKE_TLH_USAGE_JSON",
      usageJson([
        anthropicAccount({
          accountKey: "   ",
          accountEmail: "not-an-email",
          plan: { id: "", label: "  Max  " },
          observedAt: null,
          retryAfterSeconds: -4,
          message: "",
          windows: [
            {
              kind: "five-hour",
              label: "  Current session  ",
              usedPercent: 137.6,
              resetsAt: "not a timestamp",
            },
            {
              kind: "nonsense",
              label: "Weekly limit",
              usedPercent: -12,
              resetsAt: "2026-12-12T00:00:00.000Z",
            },
          ],
        }),
      ]),
    );
    const report = await readTlhUsageReport(TLH);
    expect(report).toEqual({
      accounts: [
        {
          provider: "anthropic",
          status: "ok",
          accountKey: null,
          accountEmail: null,
          plan: { id: null, label: "Max" },
          windows: [
            {
              kind: "five-hour",
              label: "Current session",
              usedPercent: 100,
              resetsAt: null,
            },
            {
              kind: "custom",
              label: "Weekly limit",
              usedPercent: 0,
              resetsAt: "2026-12-12T00:00:00.000Z",
            },
          ],
          observedAt: null,
          retryAfterSeconds: 0,
          message: null,
        },
      ],
    });
  });

  it("drops windows without a label or a used percentage", async () => {
    vi.stubEnv(
      "FAKE_TLH_USAGE_JSON",
      usageJson([
        anthropicAccount({
          windows: [
            { kind: "daily", label: "   ", usedPercent: 10, resetsAt: null },
            {
              kind: "daily",
              label: "Daily limit",
              usedPercent: null,
              resetsAt: null,
            },
          ],
        }),
      ]),
    );
    const report = await readTlhUsageReport(TLH);
    expect(report?.accounts[0]?.windows).toEqual([]);
  });

  it("returns null when usage is not JSON", async () => {
    vi.stubEnv("FAKE_TLH_USAGE_JSON", "not json {");
    expect(await readTlhUsageReport(TLH)).toBeNull();
  });

  it("returns null when the report breaks the bounded schema", async () => {
    vi.stubEnv(
      "FAKE_TLH_USAGE_JSON",
      JSON.stringify({ schemaVersion: 2, accounts: [] }),
    );
    expect(await readTlhUsageReport(TLH)).toBeNull();

    resetTlhUsageMemoForTests();
    vi.stubEnv(
      "FAKE_TLH_USAGE_JSON",
      usageJson(Array.from({ length: 5 }, () => anthropicAccount())),
    );
    expect(await readTlhUsageReport(TLH)).toBeNull();
  });

  it("drops an unreadable account without losing its valid sibling", async () => {
    vi.stubEnv(
      "FAKE_TLH_USAGE_JSON",
      usageJson([
        anthropicAccount(),
        {
          provider: "openai-codex",
          status: "unknown",
          accountKey: "openai:chatgpt:acct_123",
          accountEmail: "dev@example.com",
          plan: null,
          windows: [],
          observedAt: 1764943215000,
          retryAfterSeconds: null,
          message: null,
        },
      ]),
    );
    const report = await readTlhUsageReport(TLH);
    expect(report?.accounts.map((account) => account.provider)).toEqual([
      "anthropic",
    ]);
    expect(report?.accounts[0]?.accountKey).toBe("anthropic:account:abc");
  });

  it("drops only the accounts that break the entry schema", async () => {
    vi.stubEnv(
      "FAKE_TLH_USAGE_JSON",
      usageJson([
        anthropicAccount({ observedAt: "2026-12-05T14:00:00.000Z" }),
        {
          provider: "openai-codex",
          status: "ok",
          accountKey: "openai-codex:account:def",
          accountEmail: null,
          plan: null,
          windows: Array.from({ length: 9 }, () => ({
            kind: "daily",
            label: "Daily limit",
            usedPercent: 1,
            resetsAt: null,
          })),
          observedAt: null,
          retryAfterSeconds: null,
          message: null,
        },
        anthropicAccount({ accountEmail: "dev@example.com" }),
      ]),
    );
    const report = await readTlhUsageReport(TLH);
    expect(report?.accounts.map((account) => account.accountEmail)).toEqual([
      "dev@example.com",
    ]);
  });

  it("rejects an email with a control character or over 254 characters", async () => {
    vi.stubEnv(
      "FAKE_TLH_USAGE_JSON",
      usageJson([anthropicAccount({ accountEmail: "dev\u0000@example.com" })]),
    );
    expect(
      (await readTlhUsageReport(TLH))?.accounts[0]?.accountEmail,
    ).toBeNull();

    resetTlhUsageMemoForTests();
    vi.stubEnv(
      "FAKE_TLH_USAGE_JSON",
      usageJson([
        anthropicAccount({
          accountEmail: `${"a".repeat(250)}@example.com`,
        }),
      ]),
    );
    expect(
      (await readTlhUsageReport(TLH))?.accounts[0]?.accountEmail,
    ).toBeNull();
  });

  it("returns null when the command fails", async () => {
    vi.stubEnv("FAKE_TLH_USAGE_JSON", usageJson([anthropicAccount()]));
    vi.stubEnv("FAKE_TLH_USAGE_EXIT_CODE", "1");
    expect(await readTlhUsageReport(TLH)).toBeNull();
  });

  it("single-flights concurrent reads for the same command", async () => {
    vi.stubEnv("FAKE_TLH_USAGE_JSON", usageJson([anthropicAccount()]));
    vi.stubEnv("FAKE_TLH_USAGE_DELAY_MS", "150");
    const [first, second] = await Promise.all([
      readTlhUsageReport(TLH),
      readTlhUsageReport(TLH),
    ]);
    expect(fake.calls()).toEqual([["usage", "--json"]]);
    expect(second).toBe(first);
  });
});
