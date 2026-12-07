import { describe, expect, it } from "vitest";
import {
  WHISPER_OUTPUT_INVALID_MESSAGE,
  WhisperOutputError,
  transcriptFromWhisperOutput,
} from "./whisper-output.js";

function outputFor(texts: readonly string[]): string {
  return JSON.stringify({
    systeminfo: "WHISPER : MTL : EMBED_LIBRARY = 1",
    model: { type: "large", multilingual: true, vocab: 51866 },
    params: { model: "/models/whisper.bin", language: "en", translate: false },
    result: { language: "en" },
    transcription: texts.map((text) => ({
      timestamps: { from: "00:00:00,000", to: "00:00:01,000" },
      offsets: { from: 0, to: 1000 },
      text,
    })),
  });
}

describe("whisper output", () => {
  it("joins the segments of a transcript into one sentence run", () => {
    const raw = outputFor([
      " please refactor the renewal service so that canceled subscriptions are not",
      " renewed. Also check the dose titration logic.",
    ]);
    expect(transcriptFromWhisperOutput(raw)).toBe(
      "please refactor the renewal service so that canceled subscriptions are not renewed. Also check the dose titration logic.",
    );
  });

  it("reads a silent recording as an empty transcript", () => {
    expect(transcriptFromWhisperOutput(outputFor([]))).toBe("");
  });

  it("drops segments that carry no words", () => {
    expect(transcriptFromWhisperOutput(outputFor(["", "   ", "."]))).toBe("");
  });

  it("keeps punctuation the decoder produced and never adds any", () => {
    expect(
      transcriptFromWhisperOutput(outputFor([" (Hello) ", "world."])),
    ).toBe("(Hello) world.");
  });

  it("rejects output that is not JSON", () => {
    expect(() => transcriptFromWhisperOutput("[00:00:00.000] hello")).toThrow(
      WhisperOutputError,
    );
  });

  it("rejects JSON without a transcription array", () => {
    expect(() => transcriptFromWhisperOutput('{"result":{}}')).toThrow(
      WhisperOutputError,
    );
    expect(() =>
      transcriptFromWhisperOutput('{"transcription":[{"timestamps":{}}]}'),
    ).toThrow(WhisperOutputError);
  });

  it("does not echo the audio or its transcript in the failure", () => {
    expect(() =>
      transcriptFromWhisperOutput('{"transcription":"secret words"}'),
    ).toThrow(WHISPER_OUTPUT_INVALID_MESSAGE);
  });
});
