import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { experimental_createHostEntryHarness } from "@get-bb/plugin-sdk/testing/host";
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

import hostEntry from "./host.js";
import { piHostContract } from "./host-contract.js";
import { resetTlhUsageMemoForTests } from "./bridge/tlh-usage.js";
import {
  installFakeTlh,
  type FakeTlhExecutables,
} from "./bridge/tlh-usage.test-support.js";

const USAGE_JSON = JSON.stringify({
  schemaVersion: 1,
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
    {
      provider: "openai-codex",
      status: "rate_limited",
      accountKey: "openai-codex:account:def",
      accountEmail: null,
      plan: null,
      windows: [],
      observedAt: null,
      retryAfterSeconds: 120,
      message: null,
    },
  ],
});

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

let fake: FakeTlhExecutables;
let homeDir: string;

beforeEach(() => {
  resetTlhUsageMemoForTests();
  mockState.missingCommands.clear();
  fake = installFakeTlh();
  homeDir = mkdtempSync(join(tmpdir(), "bb-pi-host-entry-"));
  vi.stubEnv("HOME", homeDir);
});

afterEach(() => {
  fake.uninstall();
  rmSync(homeDir, { recursive: true, force: true });
  resetTlhUsageMemoForTests();
  vi.unstubAllEnvs();
});

describe.skipIf(process.platform === "win32")(
  "the pi host entry's TLH usage method",
  () => {
    it("collects the requested issuer through the TLH usage command", async () => {
      vi.stubEnv("FAKE_TLH_VERSION_JSON", versionJson(["usage-json"]));
      vi.stubEnv("FAKE_TLH_USAGE_JSON", USAGE_JSON);
      const harness = experimental_createHostEntryHarness(hostEntry);
      try {
        await expect(
          harness.experimental_call("getTlhUsage", {
            providerId: "tlh",
            issuer: "anthropic",
          }),
        ).resolves.toMatchObject({
          provider: "anthropic",
          status: "ok",
          accountKey: "anthropic:account:abc",
          accountEmail: "dev@example.com",
          plan: { id: "max", label: "Max" },
          windows: [{ kind: "five-hour", usedPercent: 42 }],
        });
        expect(fake.calls()).toEqual([
          ["version", "--json"],
          ["usage", "--provider", "anthropic", "--json"],
        ]);
        await expect(
          harness.experimental_call("getTlhUsage", {
            providerId: "tlh-main",
            issuer: "openai-codex",
          }),
        ).resolves.toMatchObject({
          provider: "openai-codex",
          status: "rate_limited",
          retryAfterSeconds: 120,
        });
        expect(fake.calls()).toEqual([
          ["version", "--json"],
          ["usage", "--provider", "anthropic", "--json"],
          ["version", "--json"],
          ["usage", "--provider", "openai-codex", "--json"],
        ]);
      } finally {
        await harness.experimental_dispose();
      }
    });

    it("refuses to collect usage when TLH does not advertise the capability", async () => {
      vi.stubEnv("FAKE_TLH_VERSION_JSON", versionJson());
      vi.stubEnv("FAKE_TLH_USAGE_JSON", USAGE_JSON);
      const harness = experimental_createHostEntryHarness(hostEntry);
      try {
        await expect(
          harness.experimental_call("getTlhUsage", {
            providerId: "tlh",
            issuer: "anthropic",
          }),
        ).resolves.toMatchObject({
          status: "error",
          message: "Update TLH to see usage.",
        });
        expect(fake.calls()).toEqual([["version", "--json"]]);
      } finally {
        await harness.experimental_dispose();
      }
    });

    it("reports no TLH install as not configured so the card hides the row", async () => {
      mockState.missingCommands.add("tlh");
      const harness = experimental_createHostEntryHarness(hostEntry);
      try {
        await expect(
          harness.experimental_call("getTlhUsage", {
            providerId: "tlh",
            issuer: "anthropic",
          }),
        ).resolves.toMatchObject({
          provider: "anthropic",
          status: "not_configured",
          message: null,
        });
        expect(fake.calls()).toEqual([]);
      } finally {
        await harness.experimental_dispose();
      }
    });

    it("reports an unreadable usage answer as an error account", async () => {
      vi.stubEnv("FAKE_TLH_VERSION_JSON", versionJson(["usage-json"]));
      vi.stubEnv("FAKE_TLH_USAGE_JSON", "{not json");
      const harness = experimental_createHostEntryHarness(hostEntry);
      try {
        await expect(
          harness.experimental_call("getTlhUsage", {
            providerId: "tlh",
            issuer: "anthropic",
          }),
        ).resolves.toMatchObject({
          status: "error",
          message: "TLH usage could not be read.",
        });
      } finally {
        await harness.experimental_dispose();
      }
    });

    it("reports a report without the requested issuer as unreadable", async () => {
      vi.stubEnv("FAKE_TLH_VERSION_JSON", versionJson(["usage-json"]));
      vi.stubEnv(
        "FAKE_TLH_USAGE_JSON",
        JSON.stringify({
          schemaVersion: 1,
          accounts: [JSON.parse(USAGE_JSON).accounts[0]],
        }),
      );
      const harness = experimental_createHostEntryHarness(hostEntry);
      try {
        await expect(
          harness.experimental_call("getTlhUsage", {
            providerId: "tlh",
            issuer: "openai-codex",
          }),
        ).resolves.toMatchObject({
          provider: "openai-codex",
          status: "error",
          message: "TLH usage could not be read.",
        });
      } finally {
        await harness.experimental_dispose();
      }
    });

    it("reports a dropped requested issuer as unreadable", async () => {
      vi.stubEnv("FAKE_TLH_VERSION_JSON", versionJson(["usage-json"]));
      vi.stubEnv(
        "FAKE_TLH_USAGE_JSON",
        JSON.stringify({
          schemaVersion: 1,
          accounts: [
            { ...JSON.parse(USAGE_JSON).accounts[0], status: "something-new" },
          ],
        }),
      );
      const harness = experimental_createHostEntryHarness(hostEntry);
      try {
        await expect(
          harness.experimental_call("getTlhUsage", {
            providerId: "tlh",
            issuer: "anthropic",
          }),
        ).resolves.toMatchObject({
          provider: "anthropic",
          status: "error",
          message: "TLH usage could not be read.",
        });
      } finally {
        await harness.experimental_dispose();
      }
    });

    it("accepts only the TLH flavors and the two known issuers", () => {
      const input = piHostContract.getTlhUsage.input;
      expect(
        input.safeParse({ providerId: "tlh-main", issuer: "openai-codex" })
          .success,
      ).toBe(true);
      expect(
        input.safeParse({ providerId: "pi", issuer: "anthropic" }).success,
      ).toBe(false);
      expect(
        input.safeParse({ providerId: "tlh", issuer: "gemini" }).success,
      ).toBe(false);
      expect(fake.calls()).toEqual([]);
    });
  },
);

describe("the pi host entry's native roots method", () => {
  it("still resolves the flavor's skill roots beside the TLH usage method", async () => {
    mkdirSync(join(homeDir, ".the-last-harness", "agent"), {
      recursive: true,
    });
    writeFileSync(
      join(homeDir, ".the-last-harness", "agent", "settings.json"),
      JSON.stringify({ skills: ["/opt/team-skills"] }),
    );
    const harness = experimental_createHostEntryHarness(hostEntry);
    try {
      expect(Object.keys(hostEntry.contract).sort()).toEqual([
        "getTlhUsage",
        "resolveNativeRoots",
      ]);
      await expect(
        harness.experimental_call("resolveNativeRoots", {
          providerId: "tlh",
          cwd: null,
        }),
      ).resolves.toEqual({
        skills: [
          {
            path: "/opt/team-skills",
            origin: "user",
            recursive: true,
            shape: "skills",
            ancestors: false,
            namePrefix: "",
          },
        ],
        commands: [],
      });
      await expect(
        harness.experimental_call("resolveNativeRoots", {
          providerId: "unknown",
          cwd: null,
        }),
      ).rejects.toThrow(
        'provider-pi cannot resolve native roots for "unknown"',
      );
    } finally {
      await harness.experimental_dispose();
    }
  });
});
