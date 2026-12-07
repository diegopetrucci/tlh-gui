import { describe, expect, it } from "vitest";
import {
  PROMPT_EXTRA_VOCABULARY_MAX_CHARS,
  PROMPT_HINT_MAX_CHARS,
  PROMPT_MAX_CHARS,
  buildWhisperPrompt,
} from "./prompt.js";
import { DEFAULT_VOCABULARY } from "./vocabulary.js";

function repeated(prefix: string, count: number): string[] {
  return Array.from(
    { length: count },
    (_, index) => `${prefix}${String(index).padStart(2, "0")}`,
  );
}

describe("whisper prompt", () => {
  it("puts the default vocabulary first, then extra terms, then the hint", () => {
    expect(
      buildWhisperPrompt({
        vocabulary: ["Zephyrine", "TLH", "Quuxly", "Randox"],
        hint: "also check the deploy pipeline",
      }),
    ).toBe("TLH, Zephyrine, Quuxly, Randox. also check the deploy pipeline");
  });

  it("includes the whole shipped default vocabulary", () => {
    const prompt = buildWhisperPrompt({
      vocabulary: [...DEFAULT_VOCABULARY],
      hint: null,
    });
    expect(prompt).toBe(`${DEFAULT_VOCABULARY.join(", ")}.`);
  });

  it("deduplicates terms regardless of case and keeps them in order", () => {
    expect(
      buildWhisperPrompt({
        vocabulary: ["Kubernetes", "Chezmoi", "chezmoi", " Kubernetes ", "TLH"],
        hint: null,
      }),
    ).toBe("TLH, Kubernetes, Chezmoi.");
  });

  it("skips blank terms and flattens whitespace inside a term", () => {
    expect(
      buildWhisperPrompt({
        vocabulary: [" ", "Multi\nline\tTerm", "", "TLH"],
        hint: null,
      }),
    ).toBe("TLH, Multi line Term.");
  });

  it("returns only the hint when the vocabulary is empty", () => {
    expect(buildWhisperPrompt({ vocabulary: [], hint: "carry on" })).toBe(
      "carry on",
    );
  });

  it("returns no prompt when there is nothing to bias the decoder with", () => {
    expect(buildWhisperPrompt({ vocabulary: [], hint: null })).toBeNull();
    expect(buildWhisperPrompt({ vocabulary: [], hint: "   " })).toBeNull();
    expect(buildWhisperPrompt({ vocabulary: ["  "], hint: "" })).toBeNull();
  });

  it("caps the extra vocabulary terms at their own budget", () => {
    const extras = repeated("Term", 20);
    const prompt = buildWhisperPrompt({ vocabulary: extras, hint: null });
    const terms = (prompt ?? "").replace(/\.$/u, "").split(", ");
    expect(terms).toHaveLength(16);
    expect(terms.at(0)).toBe("Term00");
    expect(terms.at(-1)).toBe("Term15");
    expect(terms.join(", ").length).toBeLessThanOrEqual(
      PROMPT_EXTRA_VOCABULARY_MAX_CHARS,
    );
    expect(prompt).not.toContain("Term16");
  });

  it("keeps the newest hint text and drops the oldest words first", () => {
    const words = Array.from({ length: 60 }, (_, index) => `w${index}`);
    const hint = `${words.join(" ")} the newest sentence`;
    const prompt = buildWhisperPrompt({ vocabulary: [], hint });
    if (prompt === null) throw new Error("expected a prompt");
    expect(prompt.length).toBeLessThanOrEqual(PROMPT_HINT_MAX_CHARS);
    expect(prompt.endsWith("w59 the newest sentence")).toBe(true);
    expect(prompt).not.toContain("w0 ");
    expect(prompt.trim()).toBe(prompt);
  });

  it("never starts a trimmed hint in the middle of a word", () => {
    const hint = `abcdefghij ${"word ".repeat(40)}final words`;
    const prompt = buildWhisperPrompt({ vocabulary: [], hint });
    if (prompt === null) throw new Error("expected a prompt");
    expect(prompt.length).toBeLessThanOrEqual(PROMPT_HINT_MAX_CHARS);
    expect(prompt.endsWith("final words")).toBe(true);
    expect(
      prompt
        .split(" ")
        .every(
          (word) => word === "word" || word === "final" || word === "words",
        ),
    ).toBe(true);
  });

  it("keeps a fully loaded prompt inside the overall character budget", () => {
    const hint =
      "spoken words that were just typed before the microphone opened";
    const prompt = buildWhisperPrompt({
      vocabulary: [...DEFAULT_VOCABULARY, ...repeated("Term", 20)],
      hint: `${hint} `.repeat(6),
    });
    if (prompt === null) throw new Error("expected a prompt");
    expect(prompt.length).toBeLessThanOrEqual(PROMPT_MAX_CHARS);
    for (const term of DEFAULT_VOCABULARY) expect(prompt).toContain(term);
    expect(prompt).toContain("Term15");
    expect(prompt.endsWith("before the microphone opened")).toBe(true);
  });
});
