import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { z } from "zod";
import { closeAllPiCatalogs } from "./catalog.js";
import { threadDeltaNotificationParamsSchema } from "@get-bb/plugin-sdk/provider-bridge";
import {
  experimental_createDeltaAssembler as createDeltaAssembler,
  type BridgeJsonRpcObject,
  type BridgeJsonRpcOutputMessage,
  type ThreadEvent,
} from "@get-bb/plugin-sdk/provider-bridge/testing";
import {
  FULL_PERMISSION_OPTIONS,
  type FakePiBridgeHarness,
  startFakePiBridge,
} from "./test-support.js";

const TEST_TIMEOUT_MS = 60_000;
const MINI_OPTIONS = {
  ...FULL_PERMISSION_OPTIONS,
  model: "fake-provider/fake-mini",
  reasoningLevel: "low",
};

const sessionReplacedSchema = z.object({
  threadId: z.string(),
  providerThreadId: z.string().nullable(),
  reason: z.string(),
  contextLost: z.boolean(),
  showRuntimeNote: z.boolean().optional(),
});

let harness: FakePiBridgeHarness;
let nextId = 10;
let lastClientRequestId = "";
let commandLog: string;
let argvLog: string;

beforeEach(async () => {
  harness = await startFakePiBridge({
    prefix: "bb-pi-reload-",
    initialize: true,
    processLog: true,
  });
  commandLog = join(harness.workspaceDir, "commands.log");
  argvLog = join(harness.workspaceDir, "argv.log");
  vi.stubEnv("FAKE_PI_COMMAND_LOG", commandLog);
  vi.stubEnv("FAKE_PI_ARGV_LOG", argvLog);
  nextId = 10;
}, 30_000);

afterEach(async () => {
  await harness.teardown();
}, 30_000);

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

function turnStart(
  threadId: string,
  text: string,
  options: BridgeJsonRpcObject = MINI_OPTIONS,
): Promise<BridgeJsonRpcOutputMessage> {
  nextId += 1;
  lastClientRequestId = `creq_abcdefghi${"23456789"[nextId % 8] ?? "2"}`;
  return harness.request(nextId, "turn/start", {
    threadId,
    providerThreadId: providerThreadIdFor(threadId),
    clientRequestId: lastClientRequestId,
    input: [{ type: "text", text, mentions: [] }],
    options,
  });
}

function steer(
  threadId: string,
  text: string,
): Promise<BridgeJsonRpcOutputMessage> {
  nextId += 1;
  return harness.request(nextId, "turn/steer", {
    threadId,
    providerThreadId: providerThreadIdFor(threadId),
    clientRequestId: `creq_abcdefghi${"23456789"[nextId % 8] ?? "2"}`,
    expectedTurnId: "turn_1",
    options: MINI_OPTIONS,
    input: [{ type: "text", text, mentions: [] }],
  });
}

async function runTurn(
  threadId: string,
  text: string,
  options: BridgeJsonRpcObject = MINI_OPTIONS,
): Promise<void> {
  const since = harness.deltasOf(threadId).length;
  expect((await turnStart(threadId, text, options)).error).toBeUndefined();
  await harness.waitForTurnBoundary(threadId, since);
}

function replacements(threadId: string) {
  return harness.messages
    .filter((message) => message.method === "session/replaced")
    .map((message) => sessionReplacedSchema.parse(message.params))
    .filter((params) => params.threadId === threadId);
}

async function warmCatalog(): Promise<void> {
  nextId += 1;
  const listed = await harness.request(nextId, "model/list", {
    cwd: harness.workspaceDir,
  });
  expect(listed.error).toBeUndefined();
}

function promptCount(): number {
  if (!existsSync(commandLog)) return 0;
  return readFileSync(commandLog, "utf8")
    .split("\n")
    .filter((line) => line === "prompt").length;
}

const spawnRecordSchema = z.object({
  pid: z.number(),
  args: z.array(z.string()),
});

function threadSpawns(): { pid: number; args: string[] }[] {
  if (!existsSync(argvLog)) return [];
  return readFileSync(argvLog, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => spawnRecordSchema.parse(JSON.parse(line)))
    .filter((record) => record.args.includes("--session"));
}

function spawnArgs(): string[][] {
  return threadSpawns().map((record) => record.args);
}

function liveThreadChildCount(): number {
  return harness
    .runningChildSpawnArgs()
    .filter((args) => args.includes("--session")).length;
}

function flagValues(args: string[], name: string): string[] {
  return args.flatMap((arg, index) =>
    arg === name && args[index + 1] !== undefined
      ? [args[index + 1] ?? ""]
      : [],
  );
}

function settledBoundaries(threadId: string, since: number) {
  return harness
    .deltasOf(threadId)
    .slice(since)
    .filter((delta) => delta.kind === "turn.boundary");
}

async function configureSkills(paths: string[]): Promise<void> {
  nextId += 1;
  const response = await harness.request(nextId, "skills/configure", {
    roots: paths.map((path, index) => ({
      id: `root_${index}`,
      path,
      skills: [],
    })),
  });
  expect(response.error).toBeUndefined();
}

it(
  "restarts pi from its session file on /reload and keeps the thread usable",
  async () => {
    const threadId = "thr_reload_basic";
    await configureSkills(["/skills/one"]);
    await harness.startThread(threadId, { options: MINI_OPTIONS });
    const providerThreadId = providerThreadIdFor(threadId);
    await runTurn(threadId, "first");
    await runTurn(threadId, "second");
    const prompts = promptCount();

    await configureSkills(["/skills/two"]);
    await runTurn(threadId, " /reload \n");

    expect(promptCount()).toBe(prompts);
    expect(threadSpawns()).toHaveLength(2);
    expect(providerThreadIdFor(threadId)).toBe(providerThreadId);
    expect(replacements(threadId)).toEqual([
      {
        threadId,
        providerThreadId,
        reason: "Pi reloaded.",
        contextLost: false,
        showRuntimeNote: true,
      },
    ]);
    const [before, after] = spawnArgs();
    expect(flagValues(before ?? [], "--skill")).toEqual(["/skills/one"]);
    expect(flagValues(after ?? [], "--skill")).toEqual(["/skills/two"]);
    expect(flagValues(after ?? [], "--model")).toEqual(
      flagValues(before ?? [], "--model"),
    );
    expect(flagValues(after ?? [], "--thinking")).toEqual(["low"]);
    expect(flagValues(after ?? [], "--session")).toEqual(
      flagValues(before ?? [], "--session"),
    );

    await runTurn(threadId, "after reload");
    expect(promptCount()).toBe(prompts + 1);
    expect(replacements(threadId)).toHaveLength(1);
  },
  TEST_TIMEOUT_MS,
);

it(
  "applies model changes sent with /reload in a single rebuild",
  async () => {
    const threadId = "thr_reload_options";
    await harness.startThread(threadId, { options: MINI_OPTIONS });
    await runTurn(threadId, "first");
    await runTurn(threadId, "/reload", {
      ...MINI_OPTIONS,
      model: "fake-provider/fake-model",
      reasoningLevel: "high",
    });
    expect(threadSpawns()).toHaveLength(2);
    expect(replacements(threadId)).toHaveLength(1);
    const after = spawnArgs()[1] ?? [];
    expect(flagValues(after, "--model")).toEqual(["fake-model"]);
    expect(flagValues(after, "--thinking")).toEqual(["high"]);
  },
  TEST_TIMEOUT_MS,
);

it(
  "reloads before any turn without warning about lost context",
  async () => {
    const threadId = "thr_reload_fresh";
    await harness.startThread(threadId, { options: MINI_OPTIONS });
    const providerThreadId = providerThreadIdFor(threadId);
    rmSync(join(harness.sessionDir, `${providerThreadId}.jsonl`), {
      force: true,
    });
    await runTurn(threadId, "/reload");
    expect(replacements(threadId)).toEqual([
      expect.objectContaining({ contextLost: false, showRuntimeNote: true }),
    ]);
    expect(providerThreadIdFor(threadId)).toBe(providerThreadId);
    await runTurn(threadId, "hello");
  },
  TEST_TIMEOUT_MS,
);

it(
  "warns about lost context when the session file of a used thread is gone",
  async () => {
    const threadId = "thr_reload_missing_file";
    await harness.startThread(threadId, { options: MINI_OPTIONS });
    await runTurn(threadId, "first");
    const sessionFile = readFileSync(argvLog, "utf8").match(
      /"--session","([^"]+)"/u,
    )?.[1];
    expect(sessionFile).toBeDefined();
    rmSync(sessionFile ?? "", { force: true });
    await runTurn(threadId, "/reload");
    expect(replacements(threadId)).toEqual([
      expect.objectContaining({ contextLost: true }),
    ]);
  },
  TEST_TIMEOUT_MS,
);

it(
  "rejects /reload steers without reaching pi",
  async () => {
    const threadId = "thr_reload_steer";
    await harness.startThread(threadId, { options: MINI_OPTIONS });
    const since = harness.deltasOf(threadId).length;
    expect((await turnStart(threadId, "/hold")).error).toBeUndefined();
    await harness.waitFor(() => promptCount() === 1, "the held prompt");
    const rejected = await steer(threadId, "/reload");
    expect(rejected.error?.message).toBe(
      "Wait for the current response to finish before reloading.",
    );
    expect(promptCount()).toBe(1);
    expect(threadSpawns()).toHaveLength(1);
    expect((await steer(threadId, "keep going")).error).toBeUndefined();
    await harness.waitForTurnBoundary(threadId, since);
  },
  TEST_TIMEOUT_MS,
);

it(
  "refuses to reload while a background agent is running",
  async () => {
    const threadId = "thr_reload_background";
    await harness.startThread(threadId, { options: MINI_OPTIONS });
    await runTurn(threadId, "/detached-start run-1");
    await harness.waitForDelta(
      threadId,
      (delta) =>
        delta.kind === "item.open" &&
        (delta.item as { familyId?: unknown }).familyId === "pi:detached:run-1",
    );
    const rejected = await turnStart(threadId, "/reload");
    expect(rejected.error?.message).toMatch(/background agents/iu);
    expect(threadSpawns()).toHaveLength(1);
    expect(replacements(threadId)).toEqual([]);
    await runTurn(threadId, "/detached-complete run-1");
    await runTurn(threadId, "/reload");
    expect(threadSpawns()).toHaveLength(2);
  },
  TEST_TIMEOUT_MS,
);

it(
  "rejects steers and a second reload while rebuilding, and a stop wins",
  async () => {
    const threadId = "thr_reload_stop";
    await harness.startThread(threadId, { options: MINI_OPTIONS });
    await runTurn(threadId, "first");
    vi.stubEnv("FAKE_PI_STARTUP_DELAY_MS", "1500");
    const since = harness.deltasOf(threadId).length;
    expect((await turnStart(threadId, "/reload")).error).toBeUndefined();

    expect((await steer(threadId, "hurry")).error?.message).toMatch(
      /reload to finish/u,
    );
    expect((await turnStart(threadId, "/reload")).error?.message).toMatch(
      /reload to finish/u,
    );
    expect((await turnStart(threadId, "ordinary")).error?.message).toMatch(
      /reload to finish/u,
    );
    expect(promptCount()).toBe(1);

    nextId += 1;
    const stopped = await harness.request(nextId, "thread/stop", {
      threadId,
      providerThreadId: providerThreadIdFor(threadId),
      activeTurnId: "turn_1",
      intent: "interrupt",
    });
    expect(stopped.error).toBeUndefined();
    await harness.waitFor(
      () => liveThreadChildCount() === 0,
      "thread pi children to exit",
    );
    await new Promise((resolve) => setTimeout(resolve, 2000));
    expect(liveThreadChildCount()).toBe(0);
    expect(replacements(threadId)).toEqual([]);
    expect(
      settledBoundaries(threadId, since).map((d) => d.status),
    ).not.toContain("completed");
    expect((await turnStart(threadId, "hello")).error?.message).toBe(
      "No active pi session",
    );
  },
  TEST_TIMEOUT_MS,
);

it(
  "keeps the previous session usable when the rebuild fails",
  async () => {
    const threadId = "thr_reload_fail";
    await harness.startThread(threadId, { options: MINI_OPTIONS });
    await runTurn(threadId, "first");
    await warmCatalog();
    const failFile = join(harness.workspaceDir, "fail-next-start");
    writeFileSync(failFile, "");
    vi.stubEnv("FAKE_PI_FAIL_NEXT_START_FILE", failFile);
    const since = harness.deltasOf(threadId).length;
    expect((await turnStart(threadId, "/reload")).error).toBeUndefined();
    await harness.waitForDelta(
      threadId,
      (delta) => delta.kind === "turn.boundary" && delta.status === "failed",
      since,
    );
    expect(replacements(threadId)).toEqual([]);
    expect(liveThreadChildCount()).toBe(1);

    await runTurn(threadId, "still alive");
    expect(threadSpawns()).toHaveLength(2);
    expect(replacements(threadId)).toEqual([]);
  },
  TEST_TIMEOUT_MS,
);

it(
  "sends /reload with arguments and text containing /reload to pi",
  async () => {
    const threadId = "thr_reload_passthrough";
    await harness.startThread(threadId, { options: MINI_OPTIONS });
    await runTurn(threadId, "/reload foo");
    await runTurn(threadId, "please /reload now");
    expect(promptCount()).toBe(2);
    expect(threadSpawns()).toHaveLength(1);
    expect(replacements(threadId)).toEqual([]);
  },
  TEST_TIMEOUT_MS,
);

it(
  "lets a resumed thread run normally right after a stop cancelled a reload",
  async () => {
    const threadId = "thr_reload_stop_resume";
    await harness.startThread(threadId, { options: MINI_OPTIONS });
    await runTurn(threadId, "first");
    const providerThreadId = providerThreadIdFor(threadId);
    vi.stubEnv("FAKE_PI_STARTUP_DELAY_MS", "1000");
    const since = harness.deltasOf(threadId).length;
    expect((await turnStart(threadId, "/reload")).error).toBeUndefined();

    nextId += 1;
    const stopped = await harness.request(nextId, "thread/stop", {
      threadId,
      providerThreadId,
      activeTurnId: "turn_1",
      intent: "interrupt",
    });
    expect(stopped.error).toBeUndefined();
    expect(stopped.result).toMatchObject({ ok: true });
    vi.stubEnv("FAKE_PI_STARTUP_DELAY_MS", undefined);

    nextId += 1;
    const resumed = await harness.request(nextId, "thread/resume", {
      threadId,
      providerThreadId,
      cwd: harness.workspaceDir,
      instructionMode: "append",
      options: MINI_OPTIONS,
    });
    expect(resumed.error).toBeUndefined();
    await runTurn(threadId, "after resume");
    await new Promise((resolve) => setTimeout(resolve, 1500));

    expect(liveThreadChildCount()).toBe(1);
    expect(replacements(threadId)).toEqual([]);
    expect(
      settledBoundaries(threadId, since).filter((d) => d.status === "failed"),
    ).toEqual([]);
  },
  TEST_TIMEOUT_MS,
);

it(
  "does not let a background run that is not eligible block /reload",
  async () => {
    const threadId = "thr_reload_ineligible";
    await harness.startThread(threadId, { options: MINI_OPTIONS });
    await runTurn(threadId, "/detached-start-silent run-quiet");
    await runTurn(threadId, "/reload");
    expect(threadSpawns()).toHaveLength(2);
    expect(replacements(threadId)).toHaveLength(1);
  },
  TEST_TIMEOUT_MS,
);

function assembleThread(threadId: string): {
  events: ThreadEvent[];
  openTurnId: string | undefined;
} {
  const assembler = createDeltaAssembler({
    providerId: "pi",
    entropyPrefix: "reload-test",
    textDeltaFlushMs: 0,
  });
  const events: ThreadEvent[] = [];
  for (const message of harness.messages) {
    if (message.method !== "thread/delta") continue;
    const params = threadDeltaNotificationParamsSchema.parse(message.params);
    if (params.threadId !== threadId) continue;
    events.push(...assembler.assemble({ threadId, deltas: params.deltas }));
  }
  return { events, openTurnId: assembler.getOpenTurnId(threadId) };
}

function turnLifecycle(threadId: string): string[] {
  return assembleThread(threadId).events.flatMap((event) => {
    if (event.type === "turn/started") return ["started"];
    if (event.type === "turn/input/accepted") {
      return [`accepted:${event.clientRequestId}`];
    }
    if (event.type === "turn/completed") return [`completed:${event.status}`];
    return [];
  });
}

async function waitForCompletedTurns(
  threadId: string,
  count: number,
): Promise<void> {
  await harness.waitFor(
    () =>
      turnLifecycle(threadId).filter((entry) => entry.startsWith("completed"))
        .length >= count,
    `${count} completed turns`,
  );
}

it(
  "assembles one started, accepted and completed turn per reload, and for the next turn",
  async () => {
    const threadId = "thr_reload_assembled";
    await harness.startThread(threadId, { options: MINI_OPTIONS });
    expect((await turnStart(threadId, "first")).error).toBeUndefined();
    const first = lastClientRequestId;
    await waitForCompletedTurns(threadId, 1);
    expect((await turnStart(threadId, "/reload")).error).toBeUndefined();
    const reload = lastClientRequestId;
    await waitForCompletedTurns(threadId, 2);
    expect((await turnStart(threadId, "after")).error).toBeUndefined();
    const after = lastClientRequestId;
    await waitForCompletedTurns(threadId, 3);

    expect(turnLifecycle(threadId)).toEqual([
      "started",
      `accepted:${first}`,
      "completed:completed",
      "started",
      `accepted:${reload}`,
      "completed:completed",
      "started",
      `accepted:${after}`,
      "completed:completed",
    ]);
    expect(assembleThread(threadId).openTurnId).toBeUndefined();
    expect(replacements(threadId)).toEqual([
      expect.objectContaining({ showRuntimeNote: true }),
    ]);
  },
  TEST_TIMEOUT_MS,
);

it(
  "assembles a failed turn when the rebuild fails",
  async () => {
    const threadId = "thr_reload_assembled_fail";
    await harness.startThread(threadId, { options: MINI_OPTIONS });
    expect((await turnStart(threadId, "first")).error).toBeUndefined();
    await waitForCompletedTurns(threadId, 1);
    await warmCatalog();
    const failFile = join(harness.workspaceDir, "fail-next-start");
    writeFileSync(failFile, "");
    vi.stubEnv("FAKE_PI_FAIL_NEXT_START_FILE", failFile);
    expect((await turnStart(threadId, "/reload")).error).toBeUndefined();
    const reload = lastClientRequestId;
    await waitForCompletedTurns(threadId, 2);

    expect(turnLifecycle(threadId).slice(3)).toEqual([
      "started",
      `accepted:${reload}`,
      "completed:failed",
    ]);
    const errors = assembleThread(threadId).events.filter(
      (event) => event.type === "provider/error",
    );
    expect(errors).toEqual([
      expect.objectContaining({
        detail: expect.stringContaining("pi failed to start"),
      }),
    ]);
    expect(assembleThread(threadId).openTurnId).toBeUndefined();
  },
  TEST_TIMEOUT_MS,
);

it(
  "assembles an interrupted turn when a stop cancels the model lookup of a reload",
  async () => {
    const threadId = "thr_reload_assembled_stop_early";
    await harness.startThread(threadId, { options: MINI_OPTIONS });
    expect((await turnStart(threadId, "first")).error).toBeUndefined();
    await waitForCompletedTurns(threadId, 1);
    const response = await turnStart(threadId, "/reload", {
      ...MINI_OPTIONS,
      model: "fake-provider/fake-model",
    });
    expect(response.error).toBeUndefined();
    const reload = lastClientRequestId;
    const spawnsBefore = threadSpawns().length;
    nextId += 1;
    const stopped = await harness.request(nextId, "thread/stop", {
      threadId,
      providerThreadId: providerThreadIdFor(threadId),
      activeTurnId: "turn_1",
      intent: "interrupt",
    });
    expect(stopped.error).toBeUndefined();

    expect(turnLifecycle(threadId).slice(3)).toEqual([
      "started",
      `accepted:${reload}`,
      "completed:interrupted",
    ]);
    expect(assembleThread(threadId).openTurnId).toBeUndefined();
    expect(threadSpawns().length - spawnsBefore).toBeLessThanOrEqual(1);
  },
  TEST_TIMEOUT_MS,
);

it(
  "assembles an interrupted turn when a stop lands after the replacement started",
  async () => {
    const threadId = "thr_reload_assembled_stop_late";
    await harness.startThread(threadId, { options: MINI_OPTIONS });
    expect((await turnStart(threadId, "first")).error).toBeUndefined();
    await waitForCompletedTurns(threadId, 1);
    vi.stubEnv("FAKE_PI_STARTUP_DELAY_MS", "1500");
    expect((await turnStart(threadId, "/reload")).error).toBeUndefined();
    const reload = lastClientRequestId;
    await harness.waitFor(
      () => threadSpawns().length === 2,
      "the replacement to spawn",
    );
    nextId += 1;
    const stopped = await harness.request(nextId, "thread/stop", {
      threadId,
      providerThreadId: providerThreadIdFor(threadId),
      activeTurnId: "turn_1",
      intent: "interrupt",
    });
    expect(stopped.error).toBeUndefined();

    expect(turnLifecycle(threadId).slice(3)).toEqual([
      "started",
      `accepted:${reload}`,
      "completed:interrupted",
    ]);
    expect(assembleThread(threadId).openTurnId).toBeUndefined();
  },
  TEST_TIMEOUT_MS,
);

function timeline(threadId: string): string[] {
  const assembler = createDeltaAssembler({
    providerId: "pi",
    entropyPrefix: "reload-timeline",
    textDeltaFlushMs: 0,
  });
  const entries: string[] = [];
  for (const message of harness.messages) {
    if (message.method === "session/replaced") {
      const params = sessionReplacedSchema.parse(message.params);
      if (params.threadId === threadId) entries.push("session/replaced");
      continue;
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
      else if (event.type === "turn/input/accepted") {
        entries.push(`accepted:${event.clientRequestId}`);
      } else if (event.type === "turn/completed") {
        entries.push(`completed:${event.status}`);
      } else if (event.type === "provider/error") entries.push("error");
    }
  }
  return entries;
}

it(
  "opens the reload turn before the runtime note and the failure error",
  async () => {
    const threadId = "thr_reload_order";
    await harness.startThread(threadId, { options: MINI_OPTIONS });
    expect((await turnStart(threadId, "first")).error).toBeUndefined();
    await waitForCompletedTurns(threadId, 1);
    const firstLength = timeline(threadId).length;
    expect((await turnStart(threadId, "/reload")).error).toBeUndefined();
    const reload = lastClientRequestId;
    await waitForCompletedTurns(threadId, 2);
    expect(timeline(threadId).slice(firstLength)).toEqual([
      "reset",
      "started",
      `accepted:${reload}`,
      "completed:completed",
      "session/replaced",
    ]);

    const failFile = join(harness.workspaceDir, "fail-next-start");
    writeFileSync(failFile, "");
    vi.stubEnv("FAKE_PI_FAIL_NEXT_START_FILE", failFile);
    const beforeFailure = timeline(threadId).length;
    expect((await turnStart(threadId, "/reload")).error).toBeUndefined();
    const failed = lastClientRequestId;
    await waitForCompletedTurns(threadId, 3);
    const failure = timeline(threadId).slice(beforeFailure);
    expect(failure.slice(0, 2)).toEqual(["started", `accepted:${failed}`]);
    expect(failure.at(-1)).toBe("completed:failed");
    expect(failure.filter((entry) => entry.startsWith("started"))).toHaveLength(
      1,
    );
    expect(failure.indexOf("error")).toBeGreaterThan(0);
  },
  TEST_TIMEOUT_MS,
);

it(
  "keeps ordinary rebuilds from opening a turn early",
  async () => {
    const threadId = "thr_reload_order_ordinary";
    await harness.startThread(threadId, { options: MINI_OPTIONS });
    expect((await turnStart(threadId, "first")).error).toBeUndefined();
    await waitForCompletedTurns(threadId, 1);
    const firstLength = timeline(threadId).length;
    expect(
      (
        await turnStart(threadId, "second", {
          ...MINI_OPTIONS,
          model: "fake-provider/fake-model",
        })
      ).error,
    ).toBeUndefined();
    const second = lastClientRequestId;
    await waitForCompletedTurns(threadId, 2);
    expect(timeline(threadId).slice(firstLength)).toEqual([
      "reset",
      "session/replaced",
      "started",
      `accepted:${second}`,
      "completed:completed",
    ]);
  },
  TEST_TIMEOUT_MS,
);

it(
  "ignores a repeated stop while the first one waits for the reload",
  async () => {
    const threadId = "thr_reload_double_stop";
    await harness.startThread(threadId, { options: MINI_OPTIONS });
    expect((await turnStart(threadId, "first")).error).toBeUndefined();
    await waitForCompletedTurns(threadId, 1);
    vi.stubEnv("FAKE_PI_STARTUP_DELAY_MS", "1500");
    expect((await turnStart(threadId, "/reload")).error).toBeUndefined();
    const reload = lastClientRequestId;
    await harness.waitFor(
      () => threadSpawns().length === 2,
      "the replacement to spawn",
    );
    const stopParams = {
      threadId,
      providerThreadId: providerThreadIdFor(threadId),
      activeTurnId: "turn_1",
      intent: "interrupt",
    };
    const [first, second] = await Promise.all([
      harness.request((nextId += 1), "thread/stop", stopParams),
      harness.request((nextId += 1), "thread/stop", stopParams),
    ]);
    expect(first.error).toBeUndefined();
    expect(second.error).toBeUndefined();
    expect(turnLifecycle(threadId).slice(3)).toEqual([
      "started",
      `accepted:${reload}`,
      "completed:interrupted",
    ]);
    expect(
      harness
        .deltasOf(threadId)
        .filter((delta) => delta.kind === "session.ended"),
    ).toHaveLength(1);
  },
  TEST_TIMEOUT_MS,
);

async function startReloadWithDyingPrevious(threadId: string): Promise<string> {
  await harness.startThread(threadId, { options: MINI_OPTIONS });
  expect((await turnStart(threadId, "/exit-soon 400")).error).toBeUndefined();
  await waitForCompletedTurns(threadId, 1);
  await closeAllPiCatalogs();
  vi.stubEnv("FAKE_PI_STARTUP_DELAY_MS", "1500");
  const exitedBefore = harness.readProcessLog().exited.length;
  expect((await turnStart(threadId, "/reload")).error).toBeUndefined();
  const reload = lastClientRequestId;
  await harness.waitFor(
    () => harness.readProcessLog().exited.length > exitedBefore,
    "the previous pi to exit during the reload",
  );
  return reload;
}

it(
  "ignores the previous child exiting during a reload that then succeeds",
  async () => {
    const threadId = "thr_reload_prev_dies";
    const reload = await startReloadWithDyingPrevious(threadId);
    await waitForCompletedTurns(threadId, 2);
    await harness.waitFor(
      () => replacements(threadId).length === 1,
      "the runtime note",
    );
    expect(turnLifecycle(threadId).slice(3)).toEqual([
      "started",
      `accepted:${reload}`,
      "completed:completed",
    ]);
    expect(
      assembleThread(threadId).events.filter(
        (event) => event.type === "provider/error",
      ),
    ).toEqual([]);
    expect(timeline(threadId).slice(-2)).toEqual([
      "completed:completed",
      "session/replaced",
    ]);
  },
  TEST_TIMEOUT_MS,
);

it(
  "fails the reload once and recovers when the previous child died and the rebuild fails",
  async () => {
    const threadId = "thr_reload_prev_dies_fail";
    const reload = await startReloadWithDyingPrevious(threadId);
    const failFile = join(harness.workspaceDir, "fail-next-start");
    writeFileSync(failFile, "");
    vi.stubEnv("FAKE_PI_FAIL_NEXT_START_FILE", failFile);
    await waitForCompletedTurns(threadId, 2);
    expect(turnLifecycle(threadId).slice(3)).toEqual([
      "started",
      `accepted:${reload}`,
      "completed:failed",
    ]);
    expect(
      assembleThread(threadId).events.filter(
        (event) => event.type === "provider/error",
      ),
    ).toHaveLength(1);
    expect(replacements(threadId)).toEqual([]);

    vi.stubEnv("FAKE_PI_STARTUP_DELAY_MS", undefined);
    expect((await turnStart(threadId, "next")).error).toBeUndefined();
    await waitForCompletedTurns(threadId, 3);
    expect(turnLifecycle(threadId).at(-1)).toBe("completed:completed");
  },
  TEST_TIMEOUT_MS,
);

it(
  "does not warn about lost context when only a handled command ran",
  async () => {
    const threadId = "thr_reload_handled_command";
    await harness.startThread(threadId, { options: MINI_OPTIONS });
    expect(
      (await turnStart(threadId, "/reload-extension")).error,
    ).toBeUndefined();
    await waitForCompletedTurns(threadId, 1);
    rmSync(join(harness.sessionDir, `${providerThreadIdFor(threadId)}.jsonl`), {
      force: true,
    });
    await runTurn(threadId, "/reload");
    expect(replacements(threadId)).toEqual([
      expect.objectContaining({ contextLost: false, showRuntimeNote: true }),
    ]);
  },
  TEST_TIMEOUT_MS,
);

it(
  "releases a thread during a reload without opening a turn or leaving a child",
  async () => {
    const threadId = "thr_reload_release";
    await harness.startThread(threadId, { options: MINI_OPTIONS });
    await runTurn(threadId, "first");
    const providerThreadId = providerThreadIdFor(threadId);
    vi.stubEnv("FAKE_PI_STARTUP_DELAY_MS", "1500");
    expect((await turnStart(threadId, "/reload")).error).toBeUndefined();
    await harness.waitFor(
      () => threadSpawns().length === 2,
      "the replacement to spawn",
    );
    nextId += 1;
    const released = await harness.request(nextId, "thread/stop", {
      threadId,
      providerThreadId,
      activeTurnId: null,
      intent: "release",
    });
    expect(released.error).toBeUndefined();
    await harness.waitFor(
      () => liveThreadChildCount() === 0,
      "thread pi children to exit",
    );
    expect(turnLifecycle(threadId)).toHaveLength(3);
    expect(replacements(threadId)).toEqual([]);

    vi.stubEnv("FAKE_PI_STARTUP_DELAY_MS", undefined);
    nextId += 1;
    const resumed = await harness.request(nextId, "thread/resume", {
      threadId,
      providerThreadId,
      cwd: harness.workspaceDir,
      instructionMode: "append",
      options: MINI_OPTIONS,
    });
    expect(resumed.error).toBeUndefined();
    await runTurn(threadId, "after resume");
    expect(liveThreadChildCount()).toBe(1);
  },
  TEST_TIMEOUT_MS,
);
