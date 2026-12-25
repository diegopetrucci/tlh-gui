import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { threadDeltaNotificationParamsSchema } from "@get-bb/plugin-sdk/provider-bridge";
import {
  experimental_createDeltaAssembler as createDeltaAssembler,
  type BridgeJsonRpcObject,
} from "@get-bb/plugin-sdk/provider-bridge/testing";
import {
  FULL_PERMISSION_OPTIONS,
  type FakePiBridgeHarness,
  startFakePiBridge,
} from "./test-support.js";

const TEST_TIMEOUT_MS = 60_000;
const OPTIONS = {
  ...FULL_PERMISSION_OPTIONS,
  model: "fake-provider/fake-mini",
};
const OTHER_MODEL_OPTIONS = {
  ...FULL_PERMISSION_OPTIONS,
  model: "fake-provider/fake-model",
};
const STATE_KIND = "bb/provider-commands";

let harness: FakePiBridgeHarness;
let commandsFile: string;
let commandLog: string;
let nextId = 10;

beforeEach(async () => {
  harness = await startFakePiBridge({
    prefix: "bb-pi-live-commands-",
    initialize: true,
  });
  commandsFile = join(harness.workspaceDir, "live-commands.json");
  commandLog = join(harness.workspaceDir, "commands.log");
  vi.stubEnv("FAKE_PI_COMMANDS_FILE", commandsFile);
  vi.stubEnv("FAKE_PI_COMMAND_LOG", commandLog);
  offer("alpha");
  nextId = 10;
}, 30_000);

afterEach(async () => {
  await harness.teardown();
}, 30_000);

function offer(...names: string[]): void {
  writeFileSync(
    commandsFile,
    JSON.stringify(names.map((name) => ({ name, source: "extension" }))),
  );
}

function logged(entry: string): number {
  if (!existsSync(commandLog)) return 0;
  return readFileSync(commandLog, "utf8")
    .split("\n")
    .filter((line) => line === entry).length;
}

function published(threadId: string): string[][] {
  return harness
    .deltasOf(threadId)
    .filter(
      (delta) =>
        delta.kind === "extension.state" && delta.extensionKind === STATE_KIND,
    )
    .map((delta) =>
      (delta.payload as { commands: { name: string }[] }).commands.map(
        (command) => command.name,
      ),
    );
}

async function waitForPublished(
  threadId: string,
  count: number,
): Promise<void> {
  await harness.waitFor(
    () => published(threadId).length >= count,
    `${count} published command lists`,
  );
}

function providerThreadIdFor(threadId: string): string {
  const identity = [...harness.messages]
    .reverse()
    .find(
      (message) =>
        message.method === "thread/identity" &&
        (message.params as { threadId?: unknown }).threadId === threadId,
    );
  const providerThreadId = (identity?.params as { providerThreadId?: unknown })
    .providerThreadId;
  if (typeof providerThreadId !== "string") {
    throw new Error("missing provider thread identity");
  }
  return providerThreadId;
}

async function request(method: string, params: BridgeJsonRpcObject) {
  nextId += 1;
  const response = await harness.request(nextId, method, params);
  expect(response.error).toBeUndefined();
  return response;
}

async function turnStart(
  threadId: string,
  text: string,
  options: BridgeJsonRpcObject = OPTIONS,
): Promise<void> {
  await request("turn/start", {
    threadId,
    providerThreadId: providerThreadIdFor(threadId),
    clientRequestId: `creq_abcdefghi${"23456789"[nextId % 8] ?? "2"}`,
    input: [{ type: "text", text, mentions: [] }],
    options,
  });
}

async function runTurn(
  threadId: string,
  text: string,
  options: BridgeJsonRpcObject = OPTIONS,
): Promise<void> {
  const since = harness.deltasOf(threadId).length;
  await turnStart(threadId, text, options);
  await harness.waitForTurnBoundary(threadId, since);
}

async function holdTurn(threadId: string): Promise<number> {
  const since = harness.deltasOf(threadId).length;
  await turnStart(threadId, "/hold");
  await harness.waitForDelta(
    threadId,
    (delta) => delta.kind === "turn.open",
    since,
  );
  return since;
}

async function steer(threadId: string, text: string): Promise<void> {
  await request("turn/steer", {
    threadId,
    providerThreadId: providerThreadIdFor(threadId),
    clientRequestId: `creq_abcdefghi${"23456789"[nextId % 8] ?? "2"}`,
    expectedTurnId: "turn_1",
    input: [{ type: "text", text, mentions: [] }],
    options: OPTIONS,
  });
}

async function stop(threadId: string): Promise<void> {
  await request("thread/stop", {
    threadId,
    providerThreadId: providerThreadIdFor(threadId),
    activeTurnId: null,
    intent: "release",
  });
}

function constructionParams(threadId: string): BridgeJsonRpcObject {
  return {
    threadId,
    cwd: harness.workspaceDir,
    instructionMode: "append",
    options: OPTIONS,
  };
}

function timeline(threadId: string): string[] {
  const assembler = createDeltaAssembler({
    providerId: "pi",
    entropyPrefix: "live-commands",
    textDeltaFlushMs: 0,
  });
  const entries: string[] = [];
  for (const message of harness.messages) {
    if (message.method === "thread/identity") entries.push("identity");
    if (message.method === "session/replaced") {
      entries.push("session/replaced");
    }
    if (message.method !== "thread/delta") continue;
    const params = threadDeltaNotificationParamsSchema.parse(message.params);
    if (params.threadId !== threadId) continue;
    for (const delta of params.deltas) {
      if (delta.kind === "session.reset") entries.push("reset");
    }
    for (const event of assembler.assemble({
      threadId,
      deltas: params.deltas,
    })) {
      if (event.type === "turn/started") entries.push("started");
      else if (event.type === "turn/input/accepted") entries.push("accepted");
      else if (event.type === "turn/completed") entries.push("completed");
      else if (event.type === "thread/extensionState/updated") {
        if (event.kind === STATE_KIND) entries.push("commands");
      }
    }
  }
  return entries;
}

it(
  "publishes the filtered list after start, resume and fork",
  async () => {
    const threadId = "thr_live_start";
    await harness.startThread(threadId, { options: OPTIONS });
    await waitForPublished(threadId, 1);
    expect(published(threadId)).toEqual([["reload", "alpha"]]);
    expect(timeline(threadId)).toEqual(["identity", "reset", "commands"]);

    await runTurn(threadId, "first");
    const providerThreadId = providerThreadIdFor(threadId);
    await stop(threadId);
    await request("thread/resume", {
      ...constructionParams(threadId),
      providerThreadId,
    });
    await waitForPublished(threadId, 2);

    const forkId = "thr_live_fork";
    await request("thread/fork", {
      ...constructionParams(forkId),
      sourceProviderThreadId: providerThreadId,
    });
    await waitForPublished(forkId, 1);
    expect(published(forkId)).toEqual([["reload", "alpha"]]);
  },
  TEST_TIMEOUT_MS,
);

it(
  "publishes a changed list after an options rebuild and after /reload, and not an unchanged one",
  async () => {
    const threadId = "thr_live_rebuild";
    await harness.startThread(threadId, { options: OPTIONS });
    await waitForPublished(threadId, 1);

    offer("beta");
    await runTurn(threadId, "rebuild", OTHER_MODEL_OPTIONS);
    await waitForPublished(threadId, 2);

    await runTurn(threadId, "/reload", OTHER_MODEL_OPTIONS);
    await runTurn(threadId, "unchanged", OTHER_MODEL_OPTIONS);
    expect(logged("get_commands")).toBe(3);
    expect(published(threadId)).toHaveLength(2);

    offer("gamma");
    const since = timeline(threadId).length;
    await runTurn(threadId, "/reload", OTHER_MODEL_OPTIONS);
    await waitForPublished(threadId, 3);
    expect(published(threadId)).toEqual([
      ["reload", "alpha"],
      ["reload", "beta"],
      ["reload", "gamma"],
    ]);
    expect(timeline(threadId).slice(since)).toEqual([
      "identity",
      "reset",
      "started",
      "accepted",
      "completed",
      "session/replaced",
      "commands",
    ]);
  },
  TEST_TIMEOUT_MS,
);

it(
  "publishes after a handled command reloads the extension",
  async () => {
    const threadId = "thr_live_handled";
    await harness.startThread(threadId, { options: OPTIONS });
    await waitForPublished(threadId, 1);
    offer("alpha", "enabled");
    await runTurn(threadId, "/reload-extension");
    await waitForPublished(threadId, 2);
    expect(published(threadId)[1]).toEqual(["reload", "alpha", "enabled"]);
  },
  TEST_TIMEOUT_MS,
);

it.each([
  ["reports it handled", undefined],
  ["sends no disposition and queues nothing", "1"],
])(
  "publishes after a steered command when Pi %s",
  async (_label, noDisposition) => {
    vi.stubEnv("FAKE_PI_NO_DISPOSITION", noDisposition);
    const threadId = "thr_live_steer_handled";
    await harness.startThread(threadId, { options: OPTIONS });
    await waitForPublished(threadId, 1);
    const since = await holdTurn(threadId);
    offer("alpha", "enabled");
    await steer(threadId, "/toggle-command");
    await waitForPublished(threadId, 2);
    expect(published(threadId)[1]).toEqual(["reload", "alpha", "enabled"]);
    await steer(threadId, "finish");
    await harness.waitForTurnBoundary(threadId, since);
  },
  TEST_TIMEOUT_MS,
);

it(
  "does not ask for commands after an ordinary steer",
  async () => {
    const threadId = "thr_live_steer_ordinary";
    await harness.startThread(threadId, { options: OPTIONS });
    await waitForPublished(threadId, 1);
    const since = await holdTurn(threadId);
    offer("beta");
    await steer(threadId, "keep going");
    await harness.waitForTurnBoundary(threadId, since);
    await runTurn(threadId, "after");
    expect(logged("get_commands")).toBe(1);
    expect(published(threadId)).toEqual([["reload", "alpha"]]);
  },
  TEST_TIMEOUT_MS,
);

it(
  "keeps the last list when get_commands is rejected or malformed",
  async () => {
    const threadId = "thr_live_failures";
    await harness.startThread(threadId, { options: OPTIONS });
    await waitForPublished(threadId, 1);

    vi.stubEnv("FAKE_PI_GET_COMMANDS_FAILURE", "reject");
    offer("beta");
    await runTurn(threadId, "/reload");
    await runTurn(threadId, "rejected");

    vi.stubEnv("FAKE_PI_GET_COMMANDS_FAILURE", undefined);
    writeFileSync(commandsFile, JSON.stringify("not-an-array"));
    await runTurn(threadId, "/reload");
    await runTurn(threadId, "malformed");

    offer("alpha");
    await runTurn(threadId, "/reload");
    await runTurn(threadId, "recovered");
    expect(logged("get_commands")).toBe(4);
    expect(published(threadId)).toEqual([["reload", "alpha"]]);
  },
  TEST_TIMEOUT_MS,
);

it(
  "does not wait for a get_commands that never answers",
  async () => {
    vi.stubEnv("FAKE_PI_GET_COMMANDS_FAILURE", "hang");
    const threadId = "thr_live_hang";
    await harness.startThread(threadId, { options: OPTIONS });
    await runTurn(threadId, "first");
    await runTurn(threadId, "/reload");
    await runTurn(threadId, "after");
    await stop(threadId);
    expect(logged("get_commands")).toBe(2);
    expect(published(threadId)).toEqual([]);
  },
  TEST_TIMEOUT_MS,
);

it(
  "drops a late reply from a replaced session",
  async () => {
    vi.stubEnv("FAKE_PI_GET_COMMANDS_HOLD", "until-abort");
    const threadId = "thr_live_replaced";
    await harness.startThread(threadId, { options: OPTIONS });
    await harness.waitFor(
      () => logged("get_commands") === 1,
      "the held get_commands",
    );
    vi.stubEnv("FAKE_PI_GET_COMMANDS_HOLD", undefined);
    offer("beta");
    await runTurn(threadId, "/reload");
    await harness.waitFor(
      () => logged("released_get_commands") === 1,
      "the replaced session to answer",
    );
    await waitForPublished(threadId, 1);
    await stop(threadId);
    expect(published(threadId)).toEqual([["reload", "beta"]]);
  },
  TEST_TIMEOUT_MS,
);

it(
  "drops a reply that a newer refresh has overtaken",
  async () => {
    vi.stubEnv("FAKE_PI_GET_COMMANDS_HOLD", "until-next");
    const threadId = "thr_live_overtaken";
    await harness.startThread(threadId, { options: OPTIONS });
    await harness.waitFor(
      () => logged("get_commands") === 1,
      "the held get_commands",
    );
    offer("beta");
    await runTurn(threadId, "/reload-extension");
    await waitForPublished(threadId, 1);
    await runTurn(threadId, "after");
    expect(logged("released_get_commands")).toBe(1);
    expect(published(threadId)).toEqual([["reload", "beta"]]);
  },
  TEST_TIMEOUT_MS,
);

it(
  "publishes nothing new for a failed or stopped reload",
  async () => {
    const threadId = "thr_live_no_reload";
    await harness.startThread(threadId, { options: OPTIONS });
    await waitForPublished(threadId, 1);
    offer("beta");

    const failFile = join(harness.workspaceDir, "fail-next-start");
    writeFileSync(failFile, "");
    vi.stubEnv("FAKE_PI_FAIL_NEXT_START_FILE", failFile);
    await runTurn(threadId, "/reload");
    await runTurn(threadId, "still alive");

    vi.stubEnv("FAKE_PI_STARTUP_DELAY_MS", "1500");
    await turnStart(threadId, "/reload");
    await stop(threadId);
    expect(logged("get_commands")).toBe(1);
    expect(published(threadId)).toEqual([["reload", "alpha"]]);
  },
  TEST_TIMEOUT_MS,
);
