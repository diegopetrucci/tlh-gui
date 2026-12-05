import { describe, expect, it } from "vitest";
import {
  buildDesktopAboutDetails,
  createDesktopAboutPanelOptions,
  type DesktopAboutFacts,
} from "../src/desktop-about-panel.js";

const facts: DesktopAboutFacts = {
  applicationName: "tlh",
  bbAppVersion: "0.50.1",
  buildDate: "2026-12-05T00:00:00.000Z",
  channel: "latest",
  commit: "abc1234",
  electronVersion: "41.0.0",
  osArch: "arm64",
  osRelease: "25.0.0",
  osType: "Darwin",
  platform: "darwin",
  pluginSdkVersion: "1.0.0",
  version: "0.1.0",
};

describe("desktop about panel", () => {
  it("reports the tlh version with its bb base", () => {
    expect(buildDesktopAboutDetails(facts, null)).toContain(
      "Version: tlh 0.1.0 (based on bb 0.50.1)",
    );
  });

  it("uses the same label as the application version", () => {
    expect(createDesktopAboutPanelOptions(facts).applicationVersion).toBe(
      "tlh 0.1.0 (based on bb 0.50.1)",
    );
    expect(
      createDesktopAboutPanelOptions({ ...facts, platform: "linux" })
        .applicationVersion,
    ).toContain("tlh 0.1.0 (based on bb 0.50.1)");
  });
});
