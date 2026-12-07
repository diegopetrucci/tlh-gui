import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { invalidateAiServices } from "@/hooks/cache-owners/system-config-cache-owner";
import { defineSplit } from "@/lib/define-split";
import {
  subscribeVoiceServiceReady,
  useVoiceSetupPrompt,
  type VoiceSetupPrompt as VoiceSetupPromptState,
} from "@/lib/voice-setup-store";

const VoiceSetupPromptSplit = defineSplit<{ prompt: VoiceSetupPromptState }>({
  id: "voice-setup-prompt",
  tier: "intent",
  load: () =>
    import("./VoiceSetupPrompt").then((module) => module.VoiceSetupPrompt),
  loading: () => null,
  mountWhen: ({ prompt }) =>
    prompt.view.kind !== "none" && prompt.view.kind !== "checking",
  keepMounted: true,
});

export function VoiceSetupPromptHost() {
  const queryClient = useQueryClient();
  const prompt = useVoiceSetupPrompt();
  useEffect(
    () =>
      subscribeVoiceServiceReady(() => {
        void invalidateAiServices({ queryClient });
      }),
    [queryClient],
  );
  return <VoiceSetupPromptSplit prompt={prompt} />;
}
