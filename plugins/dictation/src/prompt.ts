import { DEFAULT_VOCABULARY } from "./vocabulary.js";

export const PROMPT_DEFAULT_VOCABULARY_MAX_CHARS = 220;
export const PROMPT_EXTRA_VOCABULARY_MAX_CHARS = 130;
export const PROMPT_HINT_MAX_CHARS = 120;
export const PROMPT_MAX_CHARS = 480;

export interface WhisperPromptInput {
  readonly vocabulary: readonly string[];
  readonly hint: string | null;
}

interface SplitVocabulary {
  readonly defaults: string[];
  readonly extras: string[];
}

function normalizeText(value: string): string {
  return value.replace(/\s+/gu, " ").trim();
}

function fitTerms(terms: readonly string[], maxChars: number): string[] {
  const fitted: string[] = [];
  let used = 0;
  for (const term of terms) {
    const width = fitted.length === 0 ? term.length : used + 2 + term.length;
    if (width > maxChars) break;
    fitted.push(term);
    used = width;
  }
  return fitted;
}

function fitOldestTail(text: string, maxChars: number): string {
  if (maxChars <= 0) return "";
  if (text.length <= maxChars) return text;
  const tail = text.slice(text.length - maxChars);
  const firstWordBoundary = tail.indexOf(" ");
  return (
    firstWordBoundary === -1 ? tail : tail.slice(firstWordBoundary + 1)
  ).trim();
}

function splitVocabulary(vocabulary: readonly string[]): SplitVocabulary {
  const known = new Set(DEFAULT_VOCABULARY.map((word) => word.toLowerCase()));
  const seen = new Set<string>();
  const defaults: string[] = [];
  const extras: string[] = [];
  for (const entry of vocabulary) {
    const term = normalizeText(entry);
    if (term === "") continue;
    const key = term.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    if (known.has(key)) defaults.push(term);
    else extras.push(term);
  }
  return { defaults, extras };
}

function vocabularyText(vocabulary: readonly string[]): string {
  const { defaults, extras } = splitVocabulary(vocabulary);
  const terms = [
    ...fitTerms(defaults, PROMPT_DEFAULT_VOCABULARY_MAX_CHARS),
    ...fitTerms(extras, PROMPT_EXTRA_VOCABULARY_MAX_CHARS),
  ];
  const fitted = fitTerms(terms, PROMPT_MAX_CHARS - 1);
  return fitted.length === 0 ? "" : `${fitted.join(", ")}.`;
}

export function buildWhisperPrompt(input: WhisperPromptInput): string | null {
  const vocabulary = vocabularyText(input.vocabulary);
  const hintRoom =
    vocabulary === ""
      ? PROMPT_MAX_CHARS
      : PROMPT_MAX_CHARS - vocabulary.length - 1;
  const hint = fitOldestTail(
    normalizeText(input.hint ?? ""),
    Math.min(PROMPT_HINT_MAX_CHARS, hintRoom),
  );
  if (vocabulary === "") return hint === "" ? null : hint;
  return hint === "" ? vocabulary : `${vocabulary} ${hint}`;
}
