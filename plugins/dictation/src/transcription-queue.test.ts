import { setTimeout as delay } from "node:timers/promises";
import { describe, expect, it } from "vitest";
import { createTranscriptionQueue } from "./transcription-queue.js";

interface Recorder {
  readonly order: string[];
  readonly peak: () => number;
  track(name: string, delayMs: number): Promise<void>;
}

function recorder(): Recorder {
  const order: string[] = [];
  let running = 0;
  let peak = 0;
  return {
    order,
    peak: () => peak,
    track(name: string, delayMs: number): Promise<void> {
      running += 1;
      peak = Math.max(peak, running);
      order.push(`${name}:start`);
      return delay(delayMs).then(() => {
        order.push(`${name}:end`);
        running -= 1;
      });
    },
  };
}

describe("transcription queue", () => {
  it("runs one transcription at a time, in arrival order", async () => {
    const queue = createTranscriptionQueue();
    const log = recorder();
    const signal = new AbortController().signal;

    const first = queue.run(() => log.track("first", 40), signal);
    const second = queue.run(() => log.track("second", 5), signal);
    await Promise.all([first, second]);

    expect(log.order).toEqual([
      "first:start",
      "first:end",
      "second:start",
      "second:end",
    ]);
    expect(log.peak()).toBe(1);
  });

  it("never starts a queued transcription that was cancelled while waiting", async () => {
    const queue = createTranscriptionQueue();
    const log = recorder();
    const signal = new AbortController().signal;
    const queued = new AbortController();
    const reason = new Error("cancelled while queued");

    const first = queue.run(() => log.track("first", 60), signal);
    const second = queue.run(() => log.track("second", 0), signal);
    const aborted = queue.run(() => log.track("aborted", 0), queued.signal);
    queued.abort(reason);

    await expect(aborted).rejects.toBe(reason);
    await Promise.all([first, second]);
    expect(log.order).not.toContain("aborted:start");
  });

  it("rejects an already cancelled request without touching the queue", async () => {
    const queue = createTranscriptionQueue();
    const log = recorder();
    const controller = new AbortController();
    const reason = new Error("cancelled");
    controller.abort(reason);

    await expect(
      queue.run(() => log.track("never", 0), controller.signal),
    ).rejects.toBe(reason);
    expect(log.order).toEqual([]);
    await expect(
      queue.run(async () => "done", new AbortController().signal),
    ).resolves.toBe("done");
  });

  it("releases the slot once a cancelled transcription has stopped", async () => {
    const queue = createTranscriptionQueue();
    const log = recorder();
    const controller = new AbortController();
    const nextSignal = new AbortController().signal;

    const cancelled = queue.run(
      () =>
        new Promise<void>((_resolve, reject) => {
          void log.track("cancelled", 200);
          controller.signal.addEventListener(
            "abort",
            () => reject(controller.signal.reason),
            { once: true },
          );
        }),
      controller.signal,
    );
    const next = queue.run(() => log.track("next", 5), nextSignal);

    await delay(20);
    controller.abort(new Error("cancelled"));

    await expect(cancelled).rejects.toThrow("cancelled");
    await expect(next).resolves.toBeUndefined();
    expect(log.order).toEqual(["cancelled:start", "next:start", "next:end"]);
  });
});
