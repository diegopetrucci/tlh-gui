import { hashKey, QueryClient, QueryObserver } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { createRealtimeCacheEffects } from "./realtime-cache-effects";
import {
  sidebarNavigationQueryKey,
  threadListQueryKey,
  threadQueryKey,
} from "./queries/query-keys";

afterEach(() => {
  vi.useRealTimers();
});

it.each([
  "thread-created",
  "thread-deleted",
  "history-rewritten",
  "title-changed",
  "queue-changed",
  "archived-changed",
  "pin-state-changed",
  "parent-changed",
  "environment-changed",
  "read-state-changed",
  "events-appended",
] as const)(
  "coalesces %s list reads with a trailing refresh",
  async (change) => {
    vi.useFakeTimers();
    const queryClient = new QueryClient({
      defaultOptions: { queries: { gcTime: Infinity, retry: false } },
    });
    const effects = createRealtimeCacheEffects({ queryClient });
    let revision = 0;
    const keys = [
      sidebarNavigationQueryKey(),
      threadListQueryKey({ archived: false }),
      threadListQueryKey({ archived: false, projectId: "project-1" }),
      threadListQueryKey({
        archived: false,
        projectId: "project-1",
        sourceThreadId: "thr_parent",
        originKind: "fork",
      }),
    ];
    const reads = keys.map(() => vi.fn(async () => revision));
    const observers = keys.map(
      (queryKey, index) =>
        new QueryObserver(queryClient, {
          queryKey,
          queryFn: reads[index],
          staleTime: Infinity,
        }),
    );
    const stops = observers.map((observer) => observer.subscribe(() => {}));
    const inactiveKey = threadListQueryKey({
      archived: false,
      projectId: "project-1",
      sourceThreadId: "thr_inactive",
    });
    queryClient.setQueryData(inactiveKey, 0);
    try {
      await vi.advanceTimersByTimeAsync(0);
      for (const read of reads) {
        read.mockClear();
      }
      for (revision = 1; revision <= 4; revision += 1) {
        effects.handleChanged({
          type: "changed",
          entity: "thread",
          id: "thr_child",
          changes: [change],
          metadata: { projectId: "project-1", backgroundActivityChanged: true },
        });
        await vi.advanceTimersByTimeAsync(200);
      }
      for (const read of reads) {
        expect(read).toHaveBeenCalledTimes(1);
      }
      expect(queryClient.getQueryState(inactiveKey)?.isInvalidated).toBe(true);
      await vi.advanceTimersByTimeAsync(300);
      for (const read of reads) {
        expect(read).toHaveBeenCalledTimes(2);
      }
      for (const observer of observers) {
        expect(observer.getCurrentResult().data).toBe(revision);
      }
      revision += 1;
      effects.handleChanged({
        type: "changed",
        entity: "thread",
        id: "thr_child",
        changes: [change],
        metadata: { projectId: "project-1", backgroundActivityChanged: true },
      });
      await vi.advanceTimersByTimeAsync(200);
      effects.dispose();
      await vi.advanceTimersByTimeAsync(2_000);
      for (const read of reads) {
        expect(read).toHaveBeenCalledTimes(2);
      }
    } finally {
      for (const stop of stops) {
        stop();
      }
      effects.dispose();
      queryClient.clear();
    }
  },
);

it("keeps list key serialization independent of unrelated cached queries", () => {
  vi.useFakeTimers();
  const queryClient = new QueryClient();
  const effects = createRealtimeCacheEffects({ queryClient });
  const serialize = vi.fn(() => ({ archived: false }));
  const filters = { archived: false, toJSON: serialize };
  const key = threadListQueryKey(filters);
  const invalidate = () => {
    queryClient.setQueryData(key, []);
    serialize.mockClear();
    effects.handleChanged({
      type: "changed",
      entity: "thread",
      id: "thr_child",
      changes: ["title-changed"],
    });
    vi.advanceTimersByTime(1_100);
    const count = serialize.mock.calls.length;
    expect(queryClient.getQueryState(key)?.isInvalidated).toBe(true);
    return count;
  };
  try {
    const initial = invalidate();
    expect(initial).toBeGreaterThan(0);
    for (let i = 0; i < 100; i++) {
      queryClient.setQueryData(threadQueryKey(`thr_${i}`), {});
    }
    expect(invalidate()).toBe(initial);
  } finally {
    effects.dispose();
    queryClient.clear();
  }
});

it("retries a pending custom-hashed list after failure without refreshing another project", async () => {
  vi.useFakeTimers();
  const queryClient = new QueryClient({
    defaultOptions: { queries: { gcTime: Infinity, retry: false } },
  });
  const effects = createRealtimeCacheEffects({ queryClient });
  const global = threadListQueryKey({ archived: false });
  const other = threadListQueryKey({ archived: false, projectId: "other" });
  queryClient.setQueryData(global, []);
  queryClient.setQueryData(other, []);
  const aborted = vi.fn();
  const read = vi.fn(async ({ signal }: { signal: AbortSignal }) => {
    signal.addEventListener("abort", aborted);
    if (read.mock.calls.length === 1) {
      await new Promise((resolve) => setTimeout(resolve, 200));
      throw new Error("Connection lost");
    }
    return ["fresh"];
  });
  const observer = new QueryObserver(queryClient, {
    queryKey: threadListQueryKey({ archived: false, projectId: "project-1" }),
    queryKeyHashFn: (key) => `custom-${hashKey(key)}`,
    queryFn: read,
    initialData: ["cached"],
    staleTime: Infinity,
  });
  const stop = observer.subscribe(() => {});
  try {
    void observer.refetch();
    effects.handleChanged({
      type: "changed",
      entity: "thread",
      id: "thr_child",
      changes: ["events-appended"],
      metadata: { projectId: "project-1", backgroundActivityChanged: true },
    });
    await vi.advanceTimersByTimeAsync(100);
    expect(observer.getCurrentQuery().state.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(global)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(other)?.isInvalidated).toBe(false);
    expect(read).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(aborted).not.toHaveBeenCalled();
    expect(read).toHaveBeenCalledTimes(2);
    expect(observer.getCurrentResult().data).toEqual(["fresh"]);
  } finally {
    stop();
    effects.dispose();
    queryClient.clear();
  }
});
