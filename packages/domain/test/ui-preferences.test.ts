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

describe("sidebar.hiddenFooterItems", () => {
  it("moves Provider usage into More when nothing is stored", () => {
    expect(getUiPreferenceDefault("sidebar.hiddenFooterItems")).toEqual([
      "plugin:bb--provider-usage/usage",
    ]);
    expect(defaultUiPreferences["sidebar.hiddenFooterItems"]).toEqual([
      "plugin:bb--provider-usage/usage",
    ]);
  });

  it("accepts a saved empty list", () => {
    expect(parseUiPreferenceValue("sidebar.hiddenFooterItems", [])).toEqual({
      success: true,
      value: [],
    });
  });
});
