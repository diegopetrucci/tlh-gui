import { describe, expect, it } from "vitest";
import type { SystemAiServicesResponse } from "@bb/server-contract";
import { DICTATION_PLUGIN_ID, resolveVoiceReadiness } from "./voice-readiness";

type Service = SystemAiServicesResponse["services"][number];
type VoiceSelection = SystemAiServicesResponse["selections"]["voice"];

const DICTATION_RANK = 3;

function service(args: {
  pluginId: string;
  id?: string;
  ready?: boolean;
  message?: string;
  rank?: number | null;
  tasks?: readonly ("thread-title" | "commit-message" | "voice")[];
}): Service {
  return {
    id: args.id ?? "whisper",
    displayName: args.id ?? "Whisper",
    pluginId: args.pluginId,
    tasks: [...(args.tasks ?? ["voice"])],
    automaticRank: args.rank ?? null,
    status:
      args.ready === false
        ? { ready: false, message: args.message ?? "Not ready" }
        : { ready: true },
  };
}

function aiServices(
  services: readonly Service[],
  voice: VoiceSelection = { mode: "automatic" },
): SystemAiServicesResponse {
  return {
    selections: {
      "thread-title": { mode: "off" },
      "commit-message": { mode: "off" },
      voice,
    },
    services: [...services],
  };
}

describe("voice readiness", () => {
  it("reports an unknown readiness when the services were never loaded", () => {
    expect(resolveVoiceReadiness(undefined)).toEqual({ kind: "unknown" });
  });

  it("keeps the existing behaviour when voice input is turned off", () => {
    expect(
      resolveVoiceReadiness(
        aiServices([service({ pluginId: DICTATION_PLUGIN_ID, ready: false })], {
          mode: "off",
        }),
      ),
    ).toEqual({ kind: "unknown" });
  });

  it("is ready when any automatic service can transcribe, whatever its rank", () => {
    expect(
      resolveVoiceReadiness(
        aiServices([
          service({ pluginId: "bb--other", id: "voice", rank: 1, ready: true }),
          service({
            pluginId: DICTATION_PLUGIN_ID,
            rank: DICTATION_RANK,
            ready: false,
          }),
        ]),
      ),
    ).toEqual({ kind: "ready" });
  });

  it("is ready when only dictation, the last service, can transcribe", () => {
    expect(
      resolveVoiceReadiness(
        aiServices([
          service({
            pluginId: "provider-codex",
            id: "codex",
            rank: 1,
            ready: false,
            message: "Sign in to Codex",
          }),
          service({ pluginId: DICTATION_PLUGIN_ID, rank: DICTATION_RANK }),
        ]),
      ),
    ).toEqual({ kind: "ready" });
  });

  it("blocks on dictation when it is the not-ready fallback", () => {
    expect(
      resolveVoiceReadiness(
        aiServices([
          service({
            pluginId: "provider-codex",
            id: "codex",
            rank: 1,
            ready: false,
            message: "Sign in to Codex",
          }),
          service({
            pluginId: DICTATION_PLUGIN_ID,
            rank: DICTATION_RANK,
            ready: false,
            message: "Download the dictation models",
          }),
        ]),
      ),
    ).toEqual({
      kind: "blocked",
      pluginId: DICTATION_PLUGIN_ID,
      serviceId: "whisper",
      message: "Download the dictation models",
    });
  });

  it("blocks on the first service the server would try when dictation is absent", () => {
    expect(
      resolveVoiceReadiness(
        aiServices([
          service({
            pluginId: "provider-codex",
            id: "codex",
            rank: 1,
            ready: false,
            message: "Sign in to Codex",
          }),
          service({
            pluginId: "zeta-plugin",
            id: "zeta",
            rank: 2,
            ready: false,
            message: "Sign in to Zeta",
          }),
        ]),
      ),
    ).toEqual({
      kind: "blocked",
      pluginId: "provider-codex",
      serviceId: "codex",
      message: "Sign in to Codex",
    });
  });

  it("orders automatic services by their automatic rank, not by plugin id", () => {
    expect(
      resolveVoiceReadiness(
        aiServices([
          service({
            pluginId: "zeta-plugin",
            id: "zeta",
            rank: 2,
            ready: false,
            message: "Sign in to Zeta",
          }),
          service({
            pluginId: "provider-codex",
            id: "codex",
            rank: 1,
            ready: false,
            message: "Sign in to Codex",
          }),
        ]),
      ),
    ).toEqual({
      kind: "blocked",
      pluginId: "provider-codex",
      serviceId: "codex",
      message: "Sign in to Codex",
    });
  });

  it("keeps services without an automatic rank behind ranked ones", () => {
    expect(
      resolveVoiceReadiness(
        aiServices([
          service({
            pluginId: "provider-codex",
            id: "codex",
            rank: 1,
            ready: false,
            message: "Sign in to Codex",
          }),
          service({
            pluginId: "aa--unranked",
            ready: false,
            message: "Not set up",
          }),
        ]),
      ),
    ).toEqual({
      kind: "blocked",
      pluginId: "provider-codex",
      serviceId: "codex",
      message: "Sign in to Codex",
    });
  });

  it("blocks on a selected service that cannot transcribe yet", () => {
    expect(
      resolveVoiceReadiness(
        aiServices(
          [
            service({
              pluginId: DICTATION_PLUGIN_ID,
              ready: false,
              message: "Download the dictation models",
            }),
          ],
          {
            mode: "service",
            pluginId: DICTATION_PLUGIN_ID,
            serviceId: "whisper",
          },
        ),
      ),
    ).toEqual({
      kind: "blocked",
      pluginId: DICTATION_PLUGIN_ID,
      serviceId: "whisper",
      message: "Download the dictation models",
    });
  });

  it("uses a selected provider even when dictation is not ready", () => {
    expect(
      resolveVoiceReadiness(
        aiServices(
          [
            service({
              pluginId: "provider-codex",
              id: "codex",
              ready: false,
              message: "Sign in to Codex",
            }),
            service({
              pluginId: DICTATION_PLUGIN_ID,
              ready: false,
              message: "Download the dictation models",
            }),
          ],
          { mode: "service", pluginId: "provider-codex", serviceId: "codex" },
        ),
      ),
    ).toEqual({
      kind: "blocked",
      pluginId: "provider-codex",
      serviceId: "codex",
      message: "Sign in to Codex",
    });
  });

  it("is ready when the selected service can transcribe", () => {
    expect(
      resolveVoiceReadiness(
        aiServices([service({ pluginId: DICTATION_PLUGIN_ID })], {
          mode: "service",
          pluginId: DICTATION_PLUGIN_ID,
          serviceId: "whisper",
        }),
      ),
    ).toEqual({ kind: "ready" });
  });

  it("reports an unknown readiness when the selected service is not loaded", () => {
    expect(
      resolveVoiceReadiness(
        aiServices([service({ pluginId: "bb--other" })], {
          mode: "service",
          pluginId: DICTATION_PLUGIN_ID,
          serviceId: "whisper",
        }),
      ),
    ).toEqual({ kind: "unknown" });
  });

  it("ignores services that cannot transcribe voice", () => {
    expect(
      resolveVoiceReadiness(
        aiServices([
          service({
            pluginId: DICTATION_PLUGIN_ID,
            ready: false,
            tasks: ["thread-title"],
          }),
        ]),
      ),
    ).toEqual({ kind: "unknown" });
  });
});
