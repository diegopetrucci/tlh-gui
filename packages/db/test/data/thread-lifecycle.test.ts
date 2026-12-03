import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  LOCAL_AGENT_TASK_TYPE,
  LOCAL_BASH_TASK_TYPE,
  LOCAL_SUBAGENT_TASK_TYPE,
  LOCAL_WORKFLOW_TASK_TYPE,
  threadScope,
  turnScope,
} from "@bb/domain";
import { insertEvents } from "../../src/data/events.js";
import { eq } from "drizzle-orm";
import type { DbTransaction } from "../../src/connection.js";
import { noopNotifier } from "../../src/notifier.js";
import { threadRunStates, threads } from "../../src/schema.js";
import { createThread, getThread } from "../../src/data/threads.js";
import {
  listThreadIdsAwaitingTurnRequestAnswers,
  readThreadRunState,
  writeThreadLifecycleStateInTransaction,
  type StoredThreadRunState,
} from "../../src/data/thread-run-state.js";
import { createProject } from "../../src/data/projects.js";
import { upsertHost } from "../../src/data/hosts.js";
import { withWriteAfterFirstRead } from "../helpers/interleave.js";
import { createMigratedConnection } from "../../src/testing.js";

function setup() {
  const db = createMigratedConnection();
  const host = upsertHost(db, noopNotifier, { name: "test-host" });
  const { project } = createProject(db, noopNotifier, {
    name: "test-project",
    source: { type: "local_path", hostId: host.id, path: "/tmp/test" },
  });
  return { db, host, project };
}

const EMPTY: StoredThreadRunState = {
  heldCompletion: null,
  requests: [],
  stop: null,
};

describe("writeThreadLifecycleStateInTransaction", () => {
  it("persists status, requests, a held completion and an owed stop, and clears them", () => {
    const { db, host, project } = setup();
    const thread = createThread(db, noopNotifier, {
      projectId: project.id,
      providerId: "codex",
      status: "idle",
    });
    const sent: StoredThreadRunState = {
      heldCompletion: { status: "completed", turnId: "turn-1" },
      requests: [
        {
          hostId: host.id,
          kind: "new-turn",
          phase: "sent",
          requestId: "req-1",
          sentAt: 10,
          syncTitle: false,
        },
      ],
      stop: { ackedAt: null, reason: "manual-stop", requestedAt: 5, sentAt: null },
    };
    db.transaction((tx: DbTransaction) =>
      writeThreadLifecycleStateInTransaction(tx, {
        expectedStatus: "idle",
        next: { ...sent, status: "active" },
        previous: EMPTY,
        threadId: thread.id,
      }),
    );
    expect(getThread(db, thread.id)?.status).toBe("active");
    expect(readThreadRunState(db, thread.id)).toEqual(sent);
    expect(listThreadIdsAwaitingTurnRequestAnswers(db)).toEqual([thread.id]);

    db.transaction((tx: DbTransaction) =>
      writeThreadLifecycleStateInTransaction(tx, {
        expectedStatus: "active",
        next: { ...EMPTY, status: "idle" },
        previous: sent,
        threadId: thread.id,
      }),
    );
    expect(readThreadRunState(db, thread.id)).toEqual(EMPTY);
    expect(
      db
        .select()
        .from(threadRunStates)
        .where(eq(threadRunStates.threadId, thread.id))
        .all(),
    ).toEqual([]);
    expect(listThreadIdsAwaitingTurnRequestAnswers(db)).toEqual([]);
  });

  it("reports a conflict and writes nothing when the status moved under it", () => {
    const { db, project } = setup();
    const thread = createThread(db, noopNotifier, {
      projectId: project.id,
      providerId: "codex",
      status: "starting",
    });

    const result = db.transaction((tx: DbTransaction) => {
      const interleaved = withWriteAfterFirstRead(tx, () => {
        tx.update(threads)
          .set({ status: "idle" })
          .where(eq(threads.id, thread.id))
          .run();
      });
      return writeThreadLifecycleStateInTransaction(interleaved, {
        expectedStatus: "starting",
        next: { ...EMPTY, status: "active" },
        previous: EMPTY,
        threadId: thread.id,
      });
    });

    expect(result).toEqual({ kind: "conflict" });
    expect(getThread(db, thread.id)?.status).toBe("idle");
  });

  it("sets latestAttentionAt only on attention-worthy status changes", () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(1_000);
      const { db, project } = setup();
      const cases = [
        { attention: true, parent: false, from: "active", to: "idle" },
        { attention: false, parent: true, from: "active", to: "idle" },
        { attention: false, parent: false, from: "starting", to: "active" },
        { attention: true, parent: false, from: "starting", to: "error" },
      ] as const;
      let now = 1_000;
      for (const testCase of cases) {
        const parentThreadId = testCase.parent
          ? createThread(db, noopNotifier, {
              projectId: project.id,
              providerId: "codex",
            }).id
          : null;
        const thread = createThread(db, noopNotifier, {
          parentThreadId,
          projectId: project.id,
          providerId: "codex",
          status: testCase.from,
        });
        now += 1_000;
        vi.setSystemTime(now);
        const result = db.transaction((tx: DbTransaction) =>
          writeThreadLifecycleStateInTransaction(tx, {
            expectedStatus: testCase.from,
            next: { ...EMPTY, status: testCase.to },
            previous: EMPTY,
            threadId: thread.id,
          }),
        );
        expect(result.kind).toBe("written");
        if (result.kind !== "written") continue;
        expect(result.statusChanged).toBe(true);
        expect(result.thread.status).toBe(testCase.to);
        expect(result.thread.latestAttentionAt).toBe(
          testCase.attention ? now : thread.latestAttentionAt,
        );
      }
    } finally {
      vi.useRealTimers();
    }
  });

  describe("background agents hold the unread bump on active->idle", () => {
    beforeEach(() => {
      vi.useFakeTimers();
      vi.setSystemTime(1_000);
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    type Task = {
      completed?: boolean;
      taskType: string;
    };

    function runTransition(args: {
      from: "active" | "starting";
      parent?: boolean;
      tasks: Task[];
      to: "idle" | "error";
    }) {
      const { db, project } = setup();
      const parentThreadId = args.parent
        ? createThread(db, noopNotifier, {
            projectId: project.id,
            providerId: "codex",
          }).id
        : null;
      const thread = createThread(db, noopNotifier, {
        parentThreadId,
        projectId: project.id,
        providerId: "codex",
        status: args.from,
      });
      let sequence = 0;
      const item = (id: string, taskType: string, done: boolean) =>
        JSON.stringify({
          item: {
            id,
            type: "backgroundTask",
            taskType,
            description: "fixture task",
            status: done ? "completed" : "pending",
            taskStatus: done ? "completed" : "running",
            skipTranscript: false,
            foreground: false,
          },
        });
      args.tasks.forEach((task, index) => {
        const id = `task:${index}`;
        insertEvents(db, noopNotifier, [
          {
            threadId: thread.id,
            sequence: ++sequence,
            scope: turnScope("turn-1"),
            type: "item/started",
            itemId: id,
            itemKind: "backgroundTask",
            parentToolCallId: null,
            data: item(id, task.taskType, false),
          },
        ]);
        if (task.completed) {
          insertEvents(db, noopNotifier, [
            {
              threadId: thread.id,
              sequence: ++sequence,
              scope: threadScope(),
              type: "item/backgroundTask/completed",
              itemId: id,
              itemKind: "backgroundTask",
              parentToolCallId: null,
              data: item(id, task.taskType, true),
            },
          ]);
        }
      });
      vi.setSystemTime(Date.now() + 5_000);
      const result = db.transaction((tx: DbTransaction) =>
        writeThreadLifecycleStateInTransaction(tx, {
          expectedStatus: args.from,
          next: { ...EMPTY, status: args.to },
          previous: EMPTY,
          threadId: thread.id,
        }),
      );
      expect(result.kind).toBe("written");
      return { before: thread.latestAttentionAt, result };
    }

    it.each([
      [LOCAL_SUBAGENT_TASK_TYPE],
      [LOCAL_AGENT_TASK_TYPE],
    ])("leaves latestAttentionAt unchanged with a pending %s", (taskType) => {
      const { before, result } = runTransition({
        from: "active",
        tasks: [{ taskType }],
        to: "idle",
      });
      if (result.kind !== "written") return;
      expect(result.thread.status).toBe("idle");
      expect(result.thread.latestAttentionAt).toBe(before);
    });

    it.each([
      ["no tasks", []],
      ["only completed agents", [{ taskType: LOCAL_SUBAGENT_TASK_TYPE, completed: true }]],
      ["only a background command", [{ taskType: LOCAL_BASH_TASK_TYPE }]],
      ["only a workflow", [{ taskType: LOCAL_WORKFLOW_TASK_TYPE }]],
    ] as [string, Task[]][])("still bumps with %s", (_name, tasks) => {
      const { before, result } = runTransition({
        from: "active",
        tasks,
        to: "idle",
      });
      if (result.kind !== "written") return;
      expect(result.thread.latestAttentionAt).not.toBe(before);
      expect(result.thread.latestAttentionAt).not.toBeNull();
    });

    it("still bumps on error with agents running", () => {
      const { before, result } = runTransition({
        from: "active",
        tasks: [{ taskType: LOCAL_SUBAGENT_TASK_TYPE }],
        to: "error",
      });
      if (result.kind !== "written") return;
      expect(result.thread.latestAttentionAt).not.toBe(before);
    });

    it("leaves child threads without a bump regardless of agents", () => {
      const { before, result } = runTransition({
        from: "active",
        parent: true,
        tasks: [],
        to: "idle",
      });
      if (result.kind !== "written") return;
      expect(result.thread.latestAttentionAt).toBe(before);
    });
  });
});
