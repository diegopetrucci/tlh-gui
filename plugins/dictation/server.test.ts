import type { BbPluginApi } from "@get-bb/plugin-sdk";
import {
  createFakePluginHost,
  type FakePluginHost,
} from "@get-bb/plugin-sdk/testing";
import { describe, expect, it } from "vitest";
import plugin from "./server.js";
import { createDictationPlugin } from "./src/plugin.js";
import { WHISPER_DISPLAY_NAME, WHISPER_SERVICE_ID } from "./src/service.js";
import { NOT_DOWNLOADED_MESSAGE, UNSUPPORTED_MESSAGE } from "./src/status.js";
import { DEFAULT_VOCABULARY_SETTING } from "./src/vocabulary.js";

const PLUGIN_ID = "dictation";

type AiServicesView = Awaited<
  ReturnType<BbPluginApi["sdk"]["system"]["aiServices"]>
>;

function aiServicesView(): AiServicesView {
  return {
    selections: {
      "thread-title": { mode: "automatic" },
      "commit-message": { mode: "automatic" },
      voice: { mode: "automatic" },
    },
    services: [],
  };
}

function createHost(): FakePluginHost {
  return createFakePluginHost({
    pluginId: PLUGIN_ID,
    sdk: {
      system: {
        aiServices: async () => aiServicesView(),
        setAiServiceSelection: async () => aiServicesView(),
      },
    },
  });
}

function activateOnSupportedMac(host: FakePluginHost): void {
  createDictationPlugin({
    platform: "darwin",
    arch: "arm64",
    findHelper: async () => "/Applications/tlh desktop.app/whisper-cli",
  })(host.bb);
}

describe("builtin On-device dictation server entry", () => {
  it("registers a transcribe-only Whisper service that reports it is not ready", async () => {
    const host = createHost();
    try {
      activateOnSupportedMac(host);
      expect(host.harness.registrations.aiServiceRegistrations).toHaveLength(1);
      const [service] = host.harness.registrations.aiServiceRegistrations;
      if (service === undefined)
        throw new Error("expected a registered service");
      expect(service.id).toBe(WHISPER_SERVICE_ID);
      expect(service.displayName).toBe(WHISPER_DISPLAY_NAME);
      expect(service.complete).toBeUndefined();
      await expect(service.status?.()).resolves.toEqual({
        ready: false,
        message: NOT_DOWNLOADED_MESSAGE,
      });
      const transcribe = service.transcribe;
      if (transcribe === undefined) {
        throw new Error("expected a transcribe handler");
      }
      await expect(
        transcribe(new File(["audio"], "voice-input.webm"), {
          signal: new AbortController().signal,
          hint: null,
        }),
      ).rejects.toThrow(NOT_DOWNLOADED_MESSAGE);
    } finally {
      await host.harness.dispose();
    }
  });

  it("offers no voice service off an Apple Silicon Mac and keeps the status diagnostic", async () => {
    const host = createHost();
    try {
      createDictationPlugin({
        platform: "linux",
        arch: "x64",
        findHelper: async () => "/usr/local/bin/whisper-cli",
      })(host.bb);

      expect(host.harness.registrations.aiServiceRegistrations).toHaveLength(0);
      expect(
        host.harness.registrations.settingsDescriptors.vocabulary,
      ).toBeDefined();
      await expect(host.harness.callRpc("getStatus", null)).resolves.toEqual({
        state: "unsupported",
        message: UNSUPPORTED_MESSAGE,
      });
    } finally {
      await host.harness.dispose();
    }
  });

  it("declares the vocabulary setting with the default word list in order", async () => {
    const host = createHost();
    try {
      plugin(host.bb);
      expect(host.harness.registrations.settingsDescriptors.vocabulary).toEqual(
        {
          type: "string",
          label: "Vocabulary",
          description:
            "Words and names dictation should spell right, separated by commas.",
          default: "TLH",
        },
      );
      expect(DEFAULT_VOCABULARY_SETTING).toBe("TLH");
    } finally {
      await host.harness.dispose();
    }
  });
});

describe("voice service selection", () => {
  it("leaves the voice selection alone so Automatic can fall through to it", async () => {
    const host = createHost();
    try {
      plugin(host.bb);
      expect(host.harness.sdk.callsTo("system.setAiServiceSelection")).toEqual(
        [],
      );
    } finally {
      await host.harness.dispose();
    }
  });
});
