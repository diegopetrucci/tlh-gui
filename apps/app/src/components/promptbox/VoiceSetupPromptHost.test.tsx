// @vitest-environment jsdom

import { act, cleanup, render } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { systemAiServicesQueryKey } from "@/hooks/queries/query-keys";
import {
  openVoiceSetupPrompt,
  resetVoiceSetupPromptForTests,
} from "@/lib/voice-setup-store";
import { VoiceSetupPromptHost } from "./VoiceSetupPromptHost";

vi.mock("@/components/ui/app-toast", () => ({
  appToast: { success: vi.fn() },
}));
vi.mock("@/lib/dictation-rpc", () => ({
  requestDictationStatus: vi.fn(async () => ({
    state: "ready",
    message: "On-device dictation is ready.",
  })),
  requestDictationDownload: vi.fn(),
}));

afterEach(() => {
  cleanup();
  resetVoiceSetupPromptForTests();
  vi.clearAllMocks();
});

describe("voice setup prompt host", () => {
  it("refreshes the AI services once dictation becomes ready", async () => {
    const queryClient = new QueryClient();
    const invalidate = vi.spyOn(queryClient, "invalidateQueries");
    render(
      <QueryClientProvider client={queryClient}>
        <VoiceSetupPromptHost />
      </QueryClientProvider>,
    );

    await act(async () =>
      openVoiceSetupPrompt({
        pluginId: "dictation",
        message: "Download the dictation models",
      }),
    );

    expect(invalidate).toHaveBeenCalledWith({
      exact: true,
      queryKey: systemAiServicesQueryKey(),
    });
  });
});
