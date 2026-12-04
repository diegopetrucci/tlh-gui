import type { SystemProviderState } from "@bb/server-contract";

const ONBOARDING_READY_PROVIDER_ID = "tlh";

const ONBOARDING_HIDDEN_PROVIDER_IDS: readonly string[] = ["tlh-main"];

function hidesProvider(providerId: string): boolean {
  return ONBOARDING_HIDDEN_PROVIDER_IDS.includes(providerId);
}

export function onboardingAgentIds(providerIds: readonly string[]): string[] {
  return providerIds.filter((providerId) => !hidesProvider(providerId));
}

export function onboardingAgentStates(
  states: readonly SystemProviderState[] | undefined,
): readonly SystemProviderState[] | undefined {
  return states?.filter((state) => !hidesProvider(state.providerId));
}

export function onboardingTlhReady(
  states: readonly SystemProviderState[] | undefined,
): boolean {
  return (
    states?.some(
      (state) =>
        state.providerId === ONBOARDING_READY_PROVIDER_ID &&
        state.status === "ready",
    ) ?? false
  );
}
