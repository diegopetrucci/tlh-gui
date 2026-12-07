export const DICTATION_SETUP_TITLE = "Set up dictation";
export const VOICE_SETUP_TITLE = "Voice input isn't ready";
export const DICTATION_READY_TOAST = "Dictation is ready";

const BYTES_PER_KILOBYTE = 1_000;
const BYTES_PER_MEGABYTE = 1_000_000;

export function formatDownloadSize(bytes: number): string {
  const megabytes = bytes / BYTES_PER_MEGABYTE;
  if (megabytes >= 10) return `${Math.round(megabytes)} MB`;
  if (megabytes >= 1) return `${megabytes.toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / BYTES_PER_KILOBYTE))} KB`;
}

export function dictationSetupText(totalBytes: number): string {
  return `Dictation runs on this Mac. It needs a one-time download of about ${formatDownloadSize(totalBytes)}, and your audio never leaves the Mac.`;
}
