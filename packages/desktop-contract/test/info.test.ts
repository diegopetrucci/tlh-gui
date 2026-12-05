import { describe, expect, it } from "vitest";
import {
  bbDesktopInfoSchema,
  formatBbDesktopVersionLabel,
} from "../src/info.js";

const baseInfo = {
  bbAppVersion: "0.50.1",
  lastCheckedAt: null,
  latestVersion: "0.0.32",
  pendingVersion: null,
  platform: "macos",
  updateAvailable: true,
  updateDownloaded: false,
  version: "0.0.31",
} as const;

describe("bbDesktopInfoSchema", () => {
  it("accepts both explicit download state and legacy shell payloads", () => {
    expect(
      bbDesktopInfoSchema.safeParse({
        ...baseInfo,
        downloadState: "downloading",
      }).success,
    ).toBe(true);
    expect(bbDesktopInfoSchema.safeParse(baseInfo).success).toBe(true);
    expect(
      bbDesktopInfoSchema.safeParse({
        ...baseInfo,
        lastCheckedAt: "2026-05-21T00:00:00.000Z",
      }).success,
    ).toBe(true);
  });

  it("tolerates an older shell that omits the bundled bb-app version", () => {
    const { bbAppVersion: _bbAppVersion, ...withoutBbAppVersion } = baseInfo;
    const parsed = bbDesktopInfoSchema.safeParse(withoutBbAppVersion);
    expect(parsed.success).toBe(true);
    expect(parsed.data?.bbAppVersion).toBeUndefined();
  });

  it("rejects an empty bb-app version", () => {
    expect(
      bbDesktopInfoSchema.safeParse({ ...baseInfo, bbAppVersion: "" }).success,
    ).toBe(false);
  });

  it("formats the short label when the bb-app version is absent", () => {
    expect(formatBbDesktopVersionLabel({ version: "0.1.0" })).toBe("tlh 0.1.0");
  });

  it("formats the tlh desktop version with its bb base", () => {
    expect(
      formatBbDesktopVersionLabel({ bbAppVersion: "0.50.1", version: "0.1.0" }),
    ).toBe("tlh 0.1.0 (based on bb 0.50.1)");
  });

  it("rejects an unknown download state", () => {
    expect(
      bbDesktopInfoSchema.safeParse({
        ...baseInfo,
        downloadState: "available",
      }).success,
    ).toBe(false);
  });

  it("accepts linux", () => {
    expect(
      bbDesktopInfoSchema.safeParse({
        ...baseInfo,
        platform: "linux",
      }).success,
    ).toBe(true);
  });

  it("rejects win32", () => {
    expect(
      bbDesktopInfoSchema.safeParse({
        ...baseInfo,
        platform: "win32",
      }).success,
    ).toBe(false);
  });
});
