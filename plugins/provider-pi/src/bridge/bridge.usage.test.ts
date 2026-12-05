import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { resetTlhUsageMemoForTests } from "./tlh-usage.js";
import {
  installFakeTlh,
  type FakeTlhExecutables,
} from "./tlh-usage.test-support.js";
import { type FakePiBridgeHarness, startFakePiBridge } from "./test-support.js";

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

let harness: FakePiBridgeHarness;
let fake: FakeTlhExecutables;

beforeEach(async () => {
  resetTlhUsageMemoForTests();
  fake = installFakeTlh();
  harness = await startFakePiBridge({
    prefix: "bb-pi-usage-",
    initialize: true,
  });
});

afterEach(async () => {
  await harness.teardown();
  fake.uninstall();
  resetTlhUsageMemoForTests();
  vi.unstubAllEnvs();
});

it("reports no usage support for plain pi", async () => {
  const response = await harness.request(1, "provider/usage", {
    providerId: "pi",
    cwd: harness.workspaceDir,
  });
  expect(response.result).toEqual({ supported: false });
  expect(fake.calls()).toEqual([]);
}, 30_000);

it.skipIf(process.platform === "win32")(
  "reports TLH subscription usage for the tlh flavor",
  async () => {
    vi.stubEnv("FAKE_TLH_VERSION_JSON", VERSION_WITH_USAGE);
    vi.stubEnv(
      "FAKE_TLH_USAGE_JSON",
      JSON.stringify({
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
        ],
      }),
    );
    const response = await harness.request(2, "provider/usage", {
      providerId: "tlh",
      cwd: harness.workspaceDir,
    });
    expect(response.result).toMatchObject({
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
        ],
        accounts: [
          {
            issuer: "anthropic",
            accountKey: "anthropic:account:abc",
            observedAt: 1764943200000,
            usage: { status: "ok", planLabel: "Max" },
          },
        ],
      },
    });
    expect(fake.calls()).toEqual([
      ["version", "--json"],
      ["usage", "--json"],
    ]);
  },
  30_000,
);
