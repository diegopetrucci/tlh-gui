export const MAX_RECORDING_BYTES = 25 * 1024 * 1024;
export const MAX_RECORDING_DURATION_MS = 10 * 60 * 1000;
export const RECORDING_TOO_LONG_MESSAGE =
  "Recording is longer than the 10 minute limit.";

export class RecordingDecodeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RecordingDecodeError";
  }
}

export function assertRecordingSize(byteLength: number): void {
  if (byteLength <= 0) {
    throw new RecordingDecodeError("Recording is empty.");
  }
  if (byteLength > MAX_RECORDING_BYTES) {
    throw new RecordingDecodeError("Recording is larger than the 25 MB limit.");
  }
}

export function assertRecordingDuration(durationMs: number): void {
  if (!Number.isFinite(durationMs) || durationMs <= 0) {
    throw new RecordingDecodeError("Recording is empty.");
  }
  if (durationMs > MAX_RECORDING_DURATION_MS) {
    throw new RecordingDecodeError(RECORDING_TOO_LONG_MESSAGE);
  }
}
