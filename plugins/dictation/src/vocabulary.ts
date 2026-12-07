export const DEFAULT_VOCABULARY = ["TLH"] as const;

export const DEFAULT_VOCABULARY_SETTING = DEFAULT_VOCABULARY.join(", ");

export function parseVocabulary(value: string): string[] {
  const seen = new Set<string>();
  const words: string[] = [];
  for (const entry of value.split(",")) {
    const word = entry.trim();
    if (word.length === 0 || seen.has(word)) continue;
    seen.add(word);
    words.push(word);
  }
  return words;
}
