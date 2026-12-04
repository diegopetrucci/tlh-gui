import { describe, expect, it } from "vitest";
import {
  defaultUiPreferences,
  getUiPreferenceDefault,
  parseUiPreferenceValue,
} from "../src/ui-preferences.js";

describe("sidebar.organizationMode", () => {
  it("groups threads by project when nothing is stored", () => {
    expect(getUiPreferenceDefault("sidebar.organizationMode")).toBe("project");
    expect(defaultUiPreferences["sidebar.organizationMode"]).toBe("project");
  });

  it("keeps every stored organization mode valid", () => {
    for (const mode of ["project", "chronological", "machine"]) {
      expect(parseUiPreferenceValue("sidebar.organizationMode", mode)).toEqual({
        success: true,
        value: mode,
      });
    }
  });
});
