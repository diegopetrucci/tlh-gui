import { describe, expect, it } from "vitest";
import { dictationSetupText, formatDownloadSize } from "./voice-setup-copy";

describe("dictation download size", () => {
  it("uses decimal units like Finder", () => {
    expect(formatDownloadSize(574_926_293)).toBe("575 MB");
    expect(formatDownloadSize(1_000_000)).toBe("1.0 MB");
    expect(formatDownloadSize(1_500_000)).toBe("1.5 MB");
    expect(formatDownloadSize(24_000_000)).toBe("24 MB");
    expect(formatDownloadSize(885_098)).toBe("885 KB");
    expect(formatDownloadSize(900)).toBe("1 KB");
  });

  it("puts the size in the setup text", () => {
    expect(dictationSetupText(574_926_293)).toContain("about 575 MB");
  });
});
