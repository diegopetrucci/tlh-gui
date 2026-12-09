import { describe, expect, it } from "vitest";
import { turnScope, type ThreadEvent } from "@bb/domain";
import type { EventMeta } from "../src/event-decode.js";
import { parseToolCallLifecycleEvent } from "../src/exec-lifecycle.js";

const meta: EventMeta = { id: "event-1", seq: 1, createdAt: 1 };

function progressEvent(replace?: boolean): ThreadEvent {
  return {
    type: "item/toolCall/progress",
    threadId: "thread-1",
    providerThreadId: "provider-thread-1",
    scope: turnScope("turn-1"),
    itemId: "call-1",
    message: "thinking",
    ...(replace === undefined ? {} : { replace }),
  };
}

describe("parseToolCallLifecycleEvent progress", () => {
  it("returns replaceOutput for a toolCall progress event with replace", () => {
    expect(
      parseToolCallLifecycleEvent(progressEvent(true), meta),
    ).toMatchObject({
      kind: "output",
      output: {
        callId: "call-1",
        output: "thinking",
        showPartialLine: true,
      },
      replaceOutput: true,
    });
  });

  it("omits replaceOutput when the flag is absent or false", () => {
    for (const replace of [undefined, false]) {
      const parsed = parseToolCallLifecycleEvent(progressEvent(replace), meta);
      expect(parsed?.kind).toBe("output");
      expect(parsed).not.toHaveProperty("replaceOutput");
    }
  });
});
