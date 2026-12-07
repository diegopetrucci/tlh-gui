import type { SystemAiServicesResponse } from "@bb/server-contract";

export const DICTATION_PLUGIN_ID = "dictation";

const VOICE_TASK = "voice";

type AiService = SystemAiServicesResponse["services"][number];

export type VoiceBlocker = {
  pluginId: string;
  serviceId: string;
  message: string;
};

export type VoiceReadiness =
  | { kind: "ready" }
  | { kind: "unknown" }
  | ({ kind: "blocked" } & VoiceBlocker);

function compareIds(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareRank(a: AiService, b: AiService): number {
  const rank = a.automaticRank;
  const otherRank = b.automaticRank;
  if (rank !== otherRank) {
    if (rank === null) return 1;
    if (otherRank === null) return -1;
    return rank - otherRank;
  }
  return compareIds(a.pluginId, b.pluginId) || compareIds(a.id, b.id);
}

function orderedVoiceServices(
  services: readonly AiService[],
): readonly AiService[] {
  return services
    .filter((service) => service.tasks.includes(VOICE_TASK))
    .slice()
    .sort(compareRank);
}

function selectedServices(
  services: readonly AiService[],
  selection: Extract<
    SystemAiServicesResponse["selections"]["voice"],
    { mode: "service" }
  >,
): readonly AiService[] {
  return services.filter(
    (service) =>
      service.pluginId === selection.pluginId &&
      service.id === selection.serviceId,
  );
}

export function resolveVoiceReadiness(
  view: SystemAiServicesResponse | undefined,
): VoiceReadiness {
  if (view === undefined) return { kind: "unknown" };
  const selection = view.selections.voice;
  if (selection.mode === "off") return { kind: "unknown" };
  const services =
    selection.mode === "automatic"
      ? orderedVoiceServices(view.services)
      : selectedServices(orderedVoiceServices(view.services), selection);
  let firstBlocker: VoiceBlocker | null = null;
  let dictationBlocker: VoiceBlocker | null = null;
  for (const service of services) {
    if (service.status.ready) return { kind: "ready" };
    const blocker: VoiceBlocker = {
      pluginId: service.pluginId,
      serviceId: service.id,
      message: service.status.message,
    };
    firstBlocker ??= blocker;
    if (service.pluginId === DICTATION_PLUGIN_ID) dictationBlocker ??= blocker;
  }
  const blocker = dictationBlocker ?? firstBlocker;
  return blocker === null
    ? { kind: "unknown" }
    : { kind: "blocked", ...blocker };
}
