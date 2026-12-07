import type { SystemAiServicesResponse } from "@bb/server-contract";
import { describe, expect, it, vi } from "vitest";
import {
  installTestBuiltinPlugin,
  startTestServer,
  type RunningTestServer,
} from "../../helpers/test-app.js";

const PLUGIN_ID = "dictation";
const CAN_RUN_DICTATION =
  process.platform === "darwin" && process.arch === "arm64";
const HELPER_MISSING_MESSAGE =
  "Dictation's helper is missing from this build. Reinstall the tlh desktop app.";
const NOT_DOWNLOADED_MESSAGE =
  "Download dictation models in Settings > Plugins > On-device dictation, the command palette, or run bb dictation download.";
const EXPECTED_STATUS_MESSAGES = [
  NOT_DOWNLOADED_MESSAGE,
  HELPER_MISSING_MESSAGE,
];

async function readAiServices(
  server: RunningTestServer,
): Promise<SystemAiServicesResponse> {
  const response = await server.app.request("/api/v1/system/ai-services");
  expect(response.status).toBe(200);
  return (await response.json()) as SystemAiServicesResponse;
}

async function setVoiceSelection(
  server: RunningTestServer,
  selection: { mode: "automatic" } | { mode: "off" },
): Promise<void> {
  const response = await server.app.request(
    "/api/v1/system/ai-services/selection",
    {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ task: "voice", selection }),
    },
  );
  expect(response.status).toBe(200);
}

describe("builtin On-device dictation plugin", () => {
  it.runIf(CAN_RUN_DICTATION)(
    "offers a Whisper voice service last in Automatic and leaves the selection alone",
    async () => {
      const server = await startTestServer();
      try {
        server.pluginService.bindSdk({ baseUrl: server.baseUrl });
        await installTestBuiltinPlugin(server, PLUGIN_ID);

        await vi.waitFor(async () => {
          const services = await readAiServices(server);
          expect(
            services.services.some((service) => service.pluginId === PLUGIN_ID),
          ).toBe(true);
        });

        const services = await readAiServices(server);
        expect(services.selections.voice).toEqual({ mode: "automatic" });
        const service = services.services.find(
          (registered) => registered.pluginId === PLUGIN_ID,
        );
        expect(service).toMatchObject({
          id: "whisper",
          displayName: "Whisper (this Mac)",
          pluginId: PLUGIN_ID,
          tasks: ["voice"],
          automaticRank: services.services.length - 1,
        });
        const status = service?.status;
        if (status === undefined) throw new Error("expected a service status");
        if (status.ready)
          throw new Error("expected a not-ready service status");
        expect(EXPECTED_STATUS_MESSAGES).toContain(status.message);
      } finally {
        await server.close();
      }
    },
  );

  it.skipIf(CAN_RUN_DICTATION)(
    "keeps dictation out of the AI services where it cannot run",
    async () => {
      const server = await startTestServer();
      try {
        server.pluginService.bindSdk({ baseUrl: server.baseUrl });
        await installTestBuiltinPlugin(server, PLUGIN_ID);

        const services = await readAiServices(server);
        expect(
          services.services.some((service) => service.pluginId === PLUGIN_ID),
        ).toBe(false);
        expect(services.selections.voice).toEqual({ mode: "automatic" });
      } finally {
        await server.close();
      }
    },
  );

  it("leaves a voice selection that is not automatic alone", async () => {
    const server = await startTestServer();
    try {
      server.pluginService.bindSdk({ baseUrl: server.baseUrl });
      await setVoiceSelection(server, { mode: "off" });
      await installTestBuiltinPlugin(server, PLUGIN_ID);

      const services = await readAiServices(server);
      expect(
        services.services.some((service) => service.pluginId === PLUGIN_ID),
      ).toBe(CAN_RUN_DICTATION);
      expect(services.selections.voice).toEqual({ mode: "off" });
    } finally {
      await server.close();
    }
  });
});
