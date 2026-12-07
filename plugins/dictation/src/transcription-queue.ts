export interface TranscriptionQueue {
  run<T>(work: () => Promise<T>, signal: AbortSignal): Promise<T>;
}

function rejectOnAbort<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    const settle = (): void => signal.removeEventListener("abort", onAbort);
    work.then(
      (value) => {
        settle();
        resolve(value);
      },
      (error: unknown) => {
        settle();
        reject(error);
      },
    );
  });
}

export function createTranscriptionQueue(): TranscriptionQueue {
  let tail: Promise<unknown> = Promise.resolve();
  return {
    run<T>(work: () => Promise<T>, signal: AbortSignal): Promise<T> {
      if (signal.aborted) return Promise.reject(signal.reason);
      const queued = tail.then(() => {
        signal.throwIfAborted();
        return work();
      });
      tail = queued.then(
        () => undefined,
        () => undefined,
      );
      return rejectOnAbort(queued, signal);
    },
  };
}
