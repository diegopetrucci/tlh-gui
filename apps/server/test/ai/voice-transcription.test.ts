import { Buffer } from "node:buffer";
import { setAiServiceSelection } from "@bb/db";
import { describe, expect, it, vi } from "vitest";
import {
  resolveVoiceTranscriptionEnabled,
  transcribeVoiceInput,
} from "../../src/services/ai/voice-transcription.js";
import { registerFakeAiService } from "../helpers/ai-services.js";
import { withTestHarness, type TestAppHarness } from "../helpers/test-app.js";

function voiceFile(size = 5): File {
  return new File([Buffer.alloc(size, 1)], "prompt.webm", {
    type: "audio/webm",
  });
}

function registerCodexVoice(
  harness: TestAppHarness,
  transcribe: (audio: File) => Promise<string>,
) {
  return registerFakeAiService(harness.deps.aiServices, {
    id: "codex",
    pluginId: "provider-codex",
    builtin: true,
    transcribe,
  });
}

function registerNotReadyVoice(
  harness: TestAppHarness,
  args: { pluginId: string; serviceId: string; displayName: string },
) {
  return registerFakeAiService(harness.deps.aiServices, {
    id: args.serviceId,
    pluginId: args.pluginId,
    displayName: args.displayName,
    status: async () => ({
      ready: false,
      message:
        "Download the models in Settings > Plugins > On-device dictation",
    }),
  });
}

async function postVoice(
  harness: TestAppHarness,
  file: File,
  prompt?: string,
): Promise<Response> {
  const form = new FormData();
  form.set("file", file);
  if (prompt !== undefined) form.set("prompt", prompt);
  return harness.app.request("/api/v1/system/voice-transcription", {
    body: form,
    method: "POST",
  });
}

describe("voice transcription", () => {
  it("rejects empty and oversized audio before calling a service", async () => {
    await withTestHarness({}, async (harness) => {
      const codex = registerCodexVoice(harness, async () => "unused");

      const empty = await postVoice(harness, voiceFile(0));
      expect(empty.status).toBe(400);
      await expect(empty.json()).resolves.toMatchObject({
        code: "invalid_request",
        message: "Audio file must not be empty",
      });
      const huge = await postVoice(harness, voiceFile(25 * 1024 * 1024 + 1));
      expect(huge.status).toBe(400);
      expect(codex.transcribeCalls).toHaveLength(0);
    });
  });

  it("passes the audio file and trimmed hint to the selected service", async () => {
    await withTestHarness({}, async (harness) => {
      const codex = registerCodexVoice(harness, async () => "  hello there \n");

      const response = await postVoice(harness, voiceFile(), "  bb, Codex  ");
      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual({ text: "hello there" });
      expect(codex.transcribeCalls).toHaveLength(1);
      expect(codex.transcribeCalls[0]?.audio.name).toBe("prompt.webm");
      expect(codex.transcribeCalls[0]?.options.hint).toBe("bb, Codex");
    });
  });

  it("maps outcomes to API errors", async () => {
    await withTestHarness({}, async (harness) => {
      await expect(
        transcribeVoiceInput(harness.deps, {
          file: voiceFile(),
          signal: new AbortController().signal,
        }),
      ).rejects.toMatchObject({
        status: 501,
        body: { code: "not_configured" },
      });

      registerCodexVoice(harness, async () => {
        throw new Error("Codex rejected the audio");
      });
      await expect(
        transcribeVoiceInput(harness.deps, {
          file: voiceFile(),
          signal: new AbortController().signal,
        }),
      ).rejects.toMatchObject({
        status: 502,
        body: { code: "provider_rpc_error" },
      });

      setAiServiceSelection(harness.deps.db, "voice", { mode: "off" });
      await expect(
        transcribeVoiceInput(harness.deps, {
          file: voiceFile(),
          signal: new AbortController().signal,
        }),
      ).rejects.toMatchObject({ status: 501 });
    });
  });

  it("names the plugin of a not-ready selected voice service", async () => {
    await withTestHarness({}, async (harness) => {
      registerNotReadyVoice(harness, {
        pluginId: "dictation",
        serviceId: "whisper",
        displayName: "On-device dictation",
      });
      setAiServiceSelection(harness.deps.db, "voice", {
        mode: "service",
        pluginId: "dictation",
        serviceId: "whisper",
      });

      const response = await postVoice(harness, voiceFile());

      expect(response.status).toBe(501);
      await expect(response.json()).resolves.toEqual({
        code: "not_configured",
        message:
          "On-device dictation: Download the models in Settings > Plugins > On-device dictation",
        details: { pluginId: "dictation" },
      });
    });
  });

  it("names the plugin of a selected voice service that is not loaded", async () => {
    await withTestHarness({}, async (harness) => {
      setAiServiceSelection(harness.deps.db, "voice", {
        mode: "service",
        pluginId: "dictation",
        serviceId: "whisper",
      });

      const response = await postVoice(harness, voiceFile());

      expect(response.status).toBe(501);
      await expect(response.json()).resolves.toMatchObject({
        code: "not_configured",
        details: { pluginId: "dictation" },
      });
    });
  });

  it("names on-device dictation under Automatic when it is the fallback", async () => {
    await withTestHarness({}, async (harness) => {
      registerNotReadyVoice(harness, {
        pluginId: "zeta-plugin",
        serviceId: "zeta",
        displayName: "Zeta dictation",
      });
      registerNotReadyVoice(harness, {
        pluginId: "dictation",
        serviceId: "whisper",
        displayName: "On-device dictation",
      });

      const response = await postVoice(harness, voiceFile());

      expect(response.status).toBe(501);
      await expect(response.json()).resolves.toEqual({
        code: "not_configured",
        message:
          "On-device dictation: Download the models in Settings > Plugins > On-device dictation",
        details: { pluginId: "dictation" },
      });
    });
  });

  it("names the first not-ready service when on-device dictation cannot transcribe here", async () => {
    await withTestHarness({}, async (harness) => {
      registerNotReadyVoice(harness, {
        pluginId: "alpha-plugin",
        serviceId: "alpha",
        displayName: "Alpha voice",
      });
      registerNotReadyVoice(harness, {
        pluginId: "zeta-plugin",
        serviceId: "zeta",
        displayName: "Zeta voice",
      });

      const response = await postVoice(harness, voiceFile());

      expect(response.status).toBe(501);
      await expect(response.json()).resolves.toEqual({
        code: "not_configured",
        message:
          "Alpha voice: Download the models in Settings > Plugins > On-device dictation",
        details: { pluginId: "alpha-plugin" },
      });
    });
  });

  it("tries every other voice service before on-device dictation", async () => {
    await withTestHarness({}, async (harness) => {
      const dictation = registerNotReadyVoice(harness, {
        pluginId: "dictation",
        serviceId: "whisper",
        displayName: "On-device dictation",
      });
      const codex = registerCodexVoice(harness, async () => "from codex");

      const response = await postVoice(harness, voiceFile());

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual({ text: "from codex" });
      expect(codex.transcribeCalls).toHaveLength(1);
      expect(dictation.transcribeCalls).toHaveLength(0);
    });
  });

  it("falls through to on-device dictation when no provider can transcribe", async () => {
    await withTestHarness({}, async (harness) => {
      registerFakeAiService(harness.deps.aiServices, {
        id: "codex",
        pluginId: "provider-codex",
        builtin: true,
        status: async () => ({ ready: false, message: "Sign in to Codex" }),
        transcribe: async () => "from codex",
      });
      const dictation = registerFakeAiService(harness.deps.aiServices, {
        id: "whisper",
        pluginId: "dictation",
        displayName: "On-device dictation",
        status: async () => ({ ready: true }),
        transcribe: async () => "from dictation",
      });

      const response = await postVoice(harness, voiceFile());

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual({
        text: "from dictation",
      });
      expect(dictation.transcribeCalls).toHaveLength(1);
    });
  });

  it("keeps an explicit on-device dictation selection even when a provider is ready", async () => {
    await withTestHarness({}, async (harness) => {
      const codex = registerCodexVoice(harness, async () => "from codex");
      const dictation = registerFakeAiService(harness.deps.aiServices, {
        id: "whisper",
        pluginId: "dictation",
        displayName: "On-device dictation",
        status: async () => ({ ready: true }),
        transcribe: async () => "from dictation",
      });
      setAiServiceSelection(harness.deps.db, "voice", {
        mode: "service",
        pluginId: "dictation",
        serviceId: "whisper",
      });

      const response = await postVoice(harness, voiceFile());

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual({
        text: "from dictation",
      });
      expect(dictation.transcribeCalls).toHaveLength(1);
      expect(codex.transcribeCalls).toHaveLength(0);
    });
  });

  it("omits the plugin when no single plugin caused the failure", async () => {
    await withTestHarness({}, async (harness) => {
      registerCodexVoice(harness, async () => {
        throw new Error("Codex rejected the audio");
      });

      const failed = await postVoice(harness, voiceFile());
      expect(failed.status).toBe(502);
      expect(await failed.json()).not.toHaveProperty("details");

      setAiServiceSelection(harness.deps.db, "voice", { mode: "off" });
      const off = await postVoice(harness, voiceFile());
      expect(off.status).toBe(501);
      expect(await off.json()).not.toHaveProperty("details");
    });
  });

  it("aborts the service's signal when the request is cancelled", async () => {
    await withTestHarness({}, async (harness) => {
      const controller = new AbortController();
      let serviceSignal: AbortSignal | undefined;
      registerFakeAiService(harness.deps.aiServices, {
        id: "codex",
        pluginId: "provider-codex",
        builtin: true,
        transcribe: (_audio, { signal }) => {
          serviceSignal = signal;
          return new Promise<string>(() => undefined);
        },
      });

      const pending = transcribeVoiceInput(harness.deps, {
        file: voiceFile(),
        signal: controller.signal,
      });
      await vi.waitFor(() => expect(serviceSignal).toBeDefined());
      controller.abort();

      await expect(pending).rejects.toMatchObject({
        status: 400,
        body: { code: "cancelled" },
      });
      expect(serviceSignal?.aborted).toBe(true);
    });
  });

  it("enables the microphone only when the voice task has a ready service", async () => {
    await withTestHarness({}, async (harness) => {
      expect(resolveVoiceTranscriptionEnabled(harness.deps)).toBe(false);
      registerCodexVoice(harness, async () => "hi");
      await harness.deps.aiServices.status({
        pluginId: "provider-codex",
        serviceId: "codex",
      });
      expect(resolveVoiceTranscriptionEnabled(harness.deps)).toBe(true);
      setAiServiceSelection(harness.deps.db, "voice", { mode: "off" });
      expect(resolveVoiceTranscriptionEnabled(harness.deps)).toBe(false);
    });
  });
});
