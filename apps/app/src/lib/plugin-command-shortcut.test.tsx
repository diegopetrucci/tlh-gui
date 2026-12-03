// @vitest-environment jsdom

import { cleanup, renderHook } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  defaultAppSettings,
  pluginCommandId,
  type AppKeybinding,
} from "@bb/domain";
import { AppCommandProvider } from "@/components/commands/AppCommandProvider";
import { usePluginCommandShortcut } from "./plugin-command-shortcut";

const testState = vi.hoisted(() => ({
  keybindings: [] as AppKeybinding[],
}));

vi.mock("@/hooks/queries/system-queries", () => ({
  useSystemConfig: () => ({
    data: { generalSettings: defaultAppSettings, keybindings: [] },
  }),
}));

vi.mock("@/hooks/usePluginCommandBindings", () => ({
  usePluginCommandBindings: () => ({
    keybindings: testState.keybindings,
    defaults: testState.keybindings,
  }),
}));

vi.mock("@/lib/bb-desktop", () => ({
  getBbDesktopInfo: () => null,
}));

function binding(key: string): AppKeybinding {
  return {
    command: pluginCommandId("bb--inbox", "open"),
    desktopOnly: false,
    shortcut: {
      key,
      mod: true,
      meta: false,
      control: false,
      alt: false,
      shift: true,
    },
    when: { all: ["mainSurface"], none: [] },
  };
}

function wrapper({ children }: { children: ReactNode }) {
  return (
    <MemoryRouter>
      <AppCommandProvider>{children}</AppCommandProvider>
    </MemoryRouter>
  );
}

afterEach(() => {
  cleanup();
  testState.keybindings = [];
});

describe("usePluginCommandShortcut", () => {
  it("reports the default binding of a plugin command", () => {
    testState.keybindings = [binding("i")];
    const { result } = renderHook(
      () => usePluginCommandShortcut("bb--inbox", "open"),
      { wrapper },
    );
    expect(result.current?.label).toContain("I");
    expect(result.current?.ariaKeyshortcuts).toContain("I");
  });

  it("reports the user override instead of the default", () => {
    testState.keybindings = [binding("i"), binding("u")];
    const { result } = renderHook(
      () => usePluginCommandShortcut("bb--inbox", "open"),
      { wrapper },
    );
    expect(result.current?.label).toContain("U");
    expect(result.current?.label).not.toContain("I");
  });

  it("returns null when unbound or unknown", () => {
    testState.keybindings = [binding("i")];
    const unknown = renderHook(
      () => usePluginCommandShortcut("bb--inbox", "missing"),
      { wrapper },
    );
    expect(unknown.result.current).toBeNull();
    testState.keybindings = [];
    const unbound = renderHook(
      () => usePluginCommandShortcut("bb--inbox", "open"),
      { wrapper },
    );
    expect(unbound.result.current).toBeNull();
  });
});
