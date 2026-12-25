import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { z } from "zod";
import type {
  BridgeJsonRpcObject,
  BridgeJsonRpcOutputMessage,
} from "@get-bb/plugin-sdk/provider-bridge/testing";
import {
  FULL_PERMISSION_OPTIONS,
  type FakePiBridgeHarness,
  startFakePiBridge,
} from "./test-support.js";

const TEST_TIMEOUT_MS = 60_000;

const spawnRecordSchema = z.object({
  pid: z.number(),
  args: z.array(z.string()),
});

let harness: FakePiBridgeHarness;
let argvLog: string;
let commandLog: string;
let nextId = 10;

beforeEach(async () => {
  harness = await startFakePiBridge({
    prefix: "bb-pi-direct-start-",
    initialize: true,
    processLog: true,
  });
  argvLog = join(harness.workspaceDir, "argv.log");
  commandLog = join(harness.workspaceDir, "commands.log");
  vi.stubEnv("FAKE_PI_ARGV_LOG", argvLog);
  vi.stubEnv("FAKE_PI_COMMAND_LOG", commandLog);
}, 30_000);

afterEach(async () => {
  await harness.teardown();
}, 30_000);

function logLines(path: string): string[] {
  return existsSync(path)
    ? readFileSync(path, "utf8").split("\n").filter(Boolean)
    : [];
}

function spawns(): z.infer<typeof spawnRecordSchema>[] {
  return logLines(argvLog).map((line) =>
    spawnRecordSchema.parse(JSON.parse(line)),
  );
}

function optionsFor(model: string): BridgeJsonRpcObject {
  return { ...FULL_PERMISSION_OPTIONS, model };
}

function start(
  threadId: string,
  model: string,
): Promise<BridgeJsonRpcOutputMessage> {
  return harness.startThread(threadId, { options: optionsFor(model) });
}

function providerThreadIdOf(response: BridgeJsonRpcOutputMessage): string {
  return z.object({ providerThreadId: z.string() }).parse(response.result)
    .providerThreadId;
}

function errorsOf(threadId: string): unknown[] {
  return [
    ...harness.messages.filter((message) => message.method === "error"),
    ...harness
      .deltasOf(threadId)
      .filter((delta) => String(delta.kind).includes("error")),
  ];
}

function stopParams(threadId: string, providerThreadId: string) {
  return {
    threadId,
    providerThreadId,
    activeTurnId: "turn_1",
    intent: "release",
  };
}

function request(
  method: string,
  params: BridgeJsonRpcObject,
): Promise<BridgeJsonRpcOutputMessage> {
  nextId += 1;
  return harness.request(nextId, method, params);
}

it.each([
  "fake-provider/fake-model",
  "fake-gateway/vendor/slash-model",
  "fake-gateway/fake-provider/fake-model",
])(
  "starts exactly one process for a cold start with %s",
  async (model) => {
    const response = await start("thr_direct", model);
    expect(response.error, JSON.stringify(response)).toBeUndefined();
    expect(spawns()).toHaveLength(1);
    const [provider, ...id] = model.split("/");
    expect(spawns()[0]?.args).toEqual(
      expect.arrayContaining([
        "--session",
        "--provider",
        provider,
        "--model",
        id.join("/"),
      ]),
    );
  },
  TEST_TIMEOUT_MS,
);

it(
  "accepts a model that only the thread environment makes available",
  async () => {
    const modelsFile = join(harness.workspaceDir, "env-models.json");
    writeFileSync(
      modelsFile,
      JSON.stringify([{ provider: "env-provider", id: "env-model" }]),
    );
    const response = await harness.startThread("thr_direct_env", {
      options: {
        ...optionsFor("env-provider/env-model"),
        envVars: { FAKE_PI_MODELS_FILE: modelsFile },
      },
    });
    expect(response.error, JSON.stringify(response)).toBeUndefined();
    expect(spawns()).toHaveLength(1);
  },
  TEST_TIMEOUT_MS,
);

it(
  "falls back without an error for a cold slash-containing model id",
  async () => {
    const response = await start("thr_direct_slash", "vendor/slash-model");
    expect(response.error, JSON.stringify(response)).toBeUndefined();
    expect(errorsOf("thr_direct_slash")).toEqual([]);
    expect(spawns()).toHaveLength(3);
    expect(spawns()[2]?.args).toEqual(
      expect.arrayContaining(["fake-gateway", "vendor/slash-model"]),
    );
  },
  TEST_TIMEOUT_MS,
);

it(
  "falls back when the session reports a different live model",
  async () => {
    vi.stubEnv("FAKE_PI_MISMATCH_FIRST_SPAWN", "1");
    vi.stubEnv(
      "FAKE_PI_SPAWN_COUNTER_FILE",
      join(harness.workspaceDir, "spawn-count"),
    );
    const response = await start(
      "thr_direct_mismatch",
      "fake-provider/fake-mini",
    );
    expect(response.error, JSON.stringify(response)).toBeUndefined();
    expect(errorsOf("thr_direct_mismatch")).toEqual([]);
    expect(spawns()).toHaveLength(3);
  },
  TEST_TIMEOUT_MS,
);

for (const warm of [false, true]) {
  it.each(["fake-provider/missing", "unknown/missing"])(
    `fails %s with a ${warm ? "warm" : "cold"} catalog and reports nothing extra`,
    async (model) => {
      if (warm) {
        const listed = await request("model/list", {
          cwd: harness.workspaceDir,
        });
        expect(listed.error).toBeUndefined();
      }
      const response = await start("thr_direct_missing", model);
      expect(response.error).toMatchObject({
        message: expect.stringContaining("Failed to resolve Pi model"),
      });
      expect(errorsOf("thr_direct_missing")).toEqual([]);
      expect(
        spawns().filter((spawn) => spawn.args.includes("--session")),
      ).toHaveLength(warm ? 0 : 1);
    },
    TEST_TIMEOUT_MS,
  );
}

it(
  "gives two concurrent cold starts their own results",
  async () => {
    const [good, bad] = await Promise.all([
      start("thr_direct_good", "fake-provider/fake-mini"),
      start("thr_direct_bad", "fake-provider/missing"),
    ]);
    expect(good.error, JSON.stringify(good)).toBeUndefined();
    expect(bad.error).toMatchObject({
      message: expect.stringContaining("Failed to resolve Pi model"),
    });
    expect(errorsOf("thr_direct_good")).toEqual([]);
    expect(errorsOf("thr_direct_bad")).toEqual([]);
  },
  TEST_TIMEOUT_MS,
);

it(
  "reports a startup crash and starts no other process",
  async () => {
    const failFile = join(harness.workspaceDir, "fail-next-start");
    writeFileSync(failFile, "");
    vi.stubEnv("FAKE_PI_FAIL_NEXT_START_FILE", failFile);
    const response = await start(
      "thr_direct_crash",
      "fake-provider/fake-model",
    );
    expect(response.error).toMatchObject({
      message: expect.stringContaining(
        "pi exited (code 1, signal null): Error: pi failed to start",
      ),
    });
    expect(
      harness.messages.filter((message) => message.method === "error"),
    ).toHaveLength(1);
    expect(spawns()).toHaveLength(1);
  },
  TEST_TIMEOUT_MS,
);

it.each([
  [
    "FAKE_PI_NO_SESSION_START",
    "1",
    "pi extension did not report ready in time",
  ],
  ["FAKE_PI_AVAILABLE_MODELS_FAILURE", "reject", "model listing failed"],
  [
    "FAKE_PI_AVAILABLE_MODELS_FAILURE",
    "malformed",
    "pi returned a malformed model list",
  ],
])(
  "does not fall back when %s is %s",
  async (name, value, message) => {
    vi.stubEnv(name, value);
    vi.stubEnv("BB_PI_BRIDGE_READINESS_TIMEOUT_MS", "5000");
    const response = await start("thr_direct_fail", "fake-provider/fake-model");
    expect(response.error).toMatchObject({
      message: expect.stringContaining(message),
    });
    expect(spawns()).toHaveLength(1);
  },
  TEST_TIMEOUT_MS,
);

it(
  "starts the replacement of a rejected resume only after it has exited",
  async () => {
    const threadId = "thr_direct_resume";
    const started = await start(threadId, "fake-provider/fake-model");
    const providerThreadId = providerThreadIdOf(started);
    const stopped = await request(
      "thread/stop",
      stopParams(threadId, providerThreadId),
    );
    expect(stopped.error, JSON.stringify(stopped)).toBeUndefined();
    vi.stubEnv("FAKE_PI_MISMATCH_FIRST_SPAWN", "1");
    vi.stubEnv(
      "FAKE_PI_SPAWN_COUNTER_FILE",
      join(harness.workspaceDir, "spawn-count"),
    );
    vi.stubEnv("FAKE_PI_EXIT_DELAY_MS", "1000");
    const resumed = await request("thread/resume", {
      threadId,
      providerThreadId,
      cwd: harness.workspaceDir,
      instructionMode: "append",
      options: optionsFor("fake-provider/fake-mini"),
    });
    expect(resumed.error, JSON.stringify(resumed)).toBeUndefined();

    const [, rejected, , replacement] = spawns();
    expect(spawns()).toHaveLength(4);
    const steps = logLines(join(harness.workspaceDir, "process.log")).map(
      (line) => line.split(":").slice(0, 2).join(":"),
    );
    const rejectedExit = steps.indexOf(`exit:${rejected?.pid}`);
    expect(rejectedExit).toBeGreaterThan(-1);
    expect(rejectedExit).toBeLessThan(
      steps.indexOf(`spawn:${replacement?.pid}`),
    );
  },
  TEST_TIMEOUT_MS,
);

it.each(["thread/stop", "thread/discard"])(
  "starts no further session after %s during the rejection",
  async (method) => {
    const threadId = "thr_direct_stopped";
    vi.stubEnv("FAKE_PI_EXIT_DELAY_MS", "1000");
    const starting = start(threadId, "fake-provider/missing");
    await harness.waitFor(
      () => logLines(commandLog).includes("closing"),
      "the rejected process to be closing",
    );
    const stopped = await request(method, stopParams(threadId, "pi_unused"));
    expect(stopped.error, JSON.stringify(stopped)).toBeUndefined();
    expect((await starting).error).toMatchObject({
      message: "Thread stopped before the session started",
    });
    expect(spawns()).toHaveLength(1);
    expect(errorsOf(threadId)).toEqual([]);
  },
  TEST_TIMEOUT_MS,
);

it(
  "holds turns until the direct start is verified",
  async () => {
    const threadId = "thr_direct_unverified";
    const model = "fake-provider/fake-model";
    const turnParams = {
      threadId,
      providerThreadId: "pi_unused",
      clientRequestId: "creq_ab23456789",
      input: [{ type: "text", text: "hello", mentions: [] }],
      options: optionsFor(model),
    };
    vi.stubEnv("FAKE_PI_STARTUP_DELAY_MS", "1000");
    const starting = start(threadId, model);
    await harness.waitFor(
      () => spawns().length === 1,
      "the direct attempt to start",
    );
    const early = await Promise.all([
      request("turn/start", turnParams),
      request("turn/steer", { ...turnParams, expectedTurnId: "turn_1" }),
    ]);
    for (const response of early) {
      expect(response.error).toMatchObject({
        message: "No active pi session",
      });
    }
    const started = await starting;
    expect(started.error, JSON.stringify(started)).toBeUndefined();
    expect(logLines(commandLog)).not.toContain("prompt");
    expect(logLines(commandLog)).not.toContain("steer");
    const turn = await request("turn/start", {
      ...turnParams,
      providerThreadId: providerThreadIdOf(started),
    });
    expect(turn.error, JSON.stringify(turn)).toBeUndefined();
    expect(logLines(commandLog)).toContain("prompt");
    expect(spawns()).toHaveLength(1);
  },
  TEST_TIMEOUT_MS,
);

it(
  "reports a failed model list for a mismatched live model and starts no other process",
  async () => {
    vi.stubEnv("FAKE_PI_MISMATCH_FIRST_SPAWN", "1");
    vi.stubEnv(
      "FAKE_PI_SPAWN_COUNTER_FILE",
      join(harness.workspaceDir, "spawn-count"),
    );
    vi.stubEnv("FAKE_PI_AVAILABLE_MODELS_FAILURE", "reject");
    const response = await start(
      "thr_direct_mismatch_fail",
      "fake-provider/fake-mini",
    );
    expect(response.error).toMatchObject({
      message: expect.stringContaining("model listing failed"),
    });
    expect(spawns()).toHaveLength(1);
  },
  TEST_TIMEOUT_MS,
);

async function startUntilFallbackLookup(threadId: string) {
  vi.stubEnv("FAKE_PI_STARTUP_DELAY_MS", "1000");
  const starting = start(threadId, "vendor/slash-model");
  await harness.waitFor(
    () => spawns().length === 2,
    "the fallback model lookup to start",
  );
  expect(spawns()[1]?.args).toContain("--no-session");
  return { starting };
}

it(
  "rejects a turn sent during the fallback lookup and keeps one session process",
  async () => {
    const threadId = "thr_direct_early_turn";
    const { starting } = await startUntilFallbackLookup(threadId);
    const turn = await request("turn/start", {
      threadId,
      providerThreadId: "pi_unused",
      clientRequestId: "creq_ab23456789",
      input: [{ type: "text", text: "hello", mentions: [] }],
      options: optionsFor("vendor/slash-model"),
    });
    expect(turn.error).toMatchObject({ message: "No active pi session" });
    const started = await starting;
    expect(started.error, JSON.stringify(started)).toBeUndefined();
    expect(
      harness
        .runningChildSpawnArgs()
        .filter((args) => args.includes("--session")),
    ).toHaveLength(1);
  },
  TEST_TIMEOUT_MS,
);

it.each(["thread/stop", "thread/discard"])(
  "starts no further session after %s during the fallback lookup",
  async (method) => {
    const threadId = "thr_direct_stopped_lookup";
    const { starting } = await startUntilFallbackLookup(threadId);
    const stopped = await request(method, stopParams(threadId, "pi_unused"));
    expect(stopped.error, JSON.stringify(stopped)).toBeUndefined();
    expect((await starting).error).toMatchObject({
      message: "Thread stopped before the session started",
    });
    expect(spawns()).toHaveLength(2);
    expect(
      harness.messages.filter((message) => message.method === "error"),
    ).toEqual([]);
  },
  TEST_TIMEOUT_MS,
);

it(
  "cancels a dialog opened by a rejected direct attempt",
  async () => {
    const uiLog = join(harness.workspaceDir, "ui.log");
    vi.stubEnv("FAKE_PI_UI_LOG", uiLog);
    vi.stubEnv("FAKE_PI_STARTUP_DIALOG", "1");
    vi.stubEnv("FAKE_PI_EXIT_DELAY_MS", "1000");
    await start("thr_direct_dialog", "fake-provider/missing");
    expect(
      harness.messages.filter(
        (message) => message.method === "interaction/request",
      ),
    ).toHaveLength(1);
    expect(logLines(uiLog).map((line) => JSON.parse(line))).toEqual([
      {
        type: "extension_ui_response",
        id: "startup-dialog",
        cancelled: true,
      },
    ]);
  },
  TEST_TIMEOUT_MS,
);
