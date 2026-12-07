// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import type { FailedVoiceRecording } from "@/lib/voice-recording-store";
import { FailedVoiceRecordings } from "./FailedVoiceRecordings";

function failedRecording(
  overrides: Partial<FailedVoiceRecording> = {},
): FailedVoiceRecording {
  return {
    id: "rec_1",
    key: "thread/thr_1",
    file: new File(["spoken audio"], "recording.webm", { type: "audio/webm" }),
    promptContext: undefined,
    delivery: "insert",
    createdAt: 1,
    errorMessage: "On-device dictation: Download models in Settings",
    retrying: false,
    ...overrides,
  };
}

function LocationProbe() {
  const location = useLocation();
  return <p data-testid="location">{location.pathname}</p>;
}

function renderRecordings(recordings: readonly FailedVoiceRecording[]) {
  return render(
    <MemoryRouter initialEntries={["/threads/thr_1"]}>
      <FailedVoiceRecordings
        recordings={recordings}
        className=""
        retryDisabled={false}
        onRetry={vi.fn()}
        onDownload={vi.fn()}
        onDiscard={vi.fn()}
      />
      <LocationProbe />
    </MemoryRouter>,
  );
}

afterEach(cleanup);

it("opens the settings of the plugin whose service was not ready", () => {
  renderRecordings([failedRecording({ pluginId: "dictation" })]);

  fireEvent.click(screen.getByRole("link", { name: "Open settings" }));

  expect(screen.getByTestId("location").textContent).toBe(
    "/settings/plugins/dictation",
  );
});

it("has no settings link when the failure names no plugin", () => {
  renderRecordings([failedRecording()]);

  expect(screen.getByText(/Voice input failed/)).toBeDefined();
  expect(screen.queryByRole("link", { name: "Open settings" })).toBeNull();
});
