import { describe, expect, it } from "vitest";
import {
  DEFAULT_VOCABULARY,
  DEFAULT_VOCABULARY_SETTING,
  parseVocabulary,
} from "./vocabulary.js";

describe("dictation vocabulary", () => {
  it("keeps the shipped word list in its order", () => {
    expect([...DEFAULT_VOCABULARY]).toEqual(["TLH"]);
    expect(DEFAULT_VOCABULARY_SETTING).toBe(DEFAULT_VOCABULARY.join(", "));
  });

  it("reads a comma-separated value without blanks or repeats", () => {
    expect(parseVocabulary(" chezmoi , ,TLH,chezmoi, ,Tailscale ")).toEqual([
      "chezmoi",
      "TLH",
      "Tailscale",
    ]);
  });

  it("reads an empty value as no words", () => {
    expect(parseVocabulary("")).toEqual([]);
    expect(parseVocabulary(" , ")).toEqual([]);
  });
});
