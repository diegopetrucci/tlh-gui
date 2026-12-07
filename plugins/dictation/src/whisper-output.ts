import { z } from "zod";

export const WHISPER_OUTPUT_INVALID_MESSAGE =
  "On-device dictation could not read the transcript it produced.";

const whisperSegmentSchema = z.looseObject({ text: z.string() });

const whisperOutputSchema = z.looseObject({
  transcription: z.array(whisperSegmentSchema),
});

export class WhisperOutputError extends Error {
  constructor() {
    super(WHISPER_OUTPUT_INVALID_MESSAGE);
    this.name = "WhisperOutputError";
  }
}

function joinSegments(segments: readonly { text: string }[]): string {
  return segments
    .map((segment) => segment.text.trim())
    .filter((text) => text.length > 0)
    .join(" ")
    .trim();
}

export function transcriptFromWhisperOutput(raw: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new WhisperOutputError();
  }
  const output = whisperOutputSchema.safeParse(parsed);
  if (!output.success) throw new WhisperOutputError();
  const transcript = joinSegments(output.data.transcription);
  return /[\p{L}\p{N}]/u.test(transcript) ? transcript : "";
}
