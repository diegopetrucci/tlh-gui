// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type {
  SystemAppUpdateResult,
  SystemAppUpdateStatus,
} from "@bb/server-contract";
import { BbHttpError } from "@bb/sdk/browser";
import { afterEach, describe, expect, it, vi } from "vitest";
import { appToast } from "@/components/ui/app-toast";
import { systemAppUpdateQueryKey } from "@/hooks/queries/query-keys";
import { sdk } from "@/lib/sdk";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import { AppUpdateHost } from "./AppUpdateHost";
import {
  closeAppUpdateResultDetails,
  openAppUpdateResultDetails,
} from "./app-update-details-store";

vi.mock("@/lib/sdk", () => ({
  sdk: {
    system: {
      acknowledgeAppUpdate: vi.fn(),
      appUpdate: vi.fn(),
    },
  },
}));

const identity = vi.hoisted(() => ({
  desktopInfo: null as { bbAppVersion?: string; version: string } | null,
  localDaemonHostId: null as string | null,
  metadataSettled: true,
  primaryHostId: null as string | null,
}));

vi.mock("@/hooks/useDesktopUpdateInfo", () => ({
  useDesktopUpdateInfo: () => ({
    desktopApi: null,
    desktopInfo: identity.desktopInfo,
    isDesktop: identity.desktopInfo !== null,
    desktopInfoSettled: identity.metadataSettled,
  }),
}));

vi.mock("@/hooks/useHostDaemon", () => ({
  useHostDaemon: () => ({
    localDaemonHostId: identity.localDaemonHostId,
    localDaemonHostIdSettled: identity.metadataSettled,
  }),
}));

vi.mock("@/hooks/queries/system-queries", () => ({
  useSystemConfig: () => ({
    data: { primaryHostId: identity.primaryHostId },
    isPending: !identity.metadataSettled,
  }),
}));

vi.mock("@/lib/ws", () => ({
  wsManager: {
    subscribe: vi.fn(),
    unsubscribe: vi.fn(),
    getConnectionState: () => "connected",
    onConnectionStateChange: () => () => {},
  },
}));

vi.mock("@/components/ui/app-toast", () => ({
  appToast: { error: vi.fn(), success: vi.fn() },
}));

function status(
  overrides: Partial<SystemAppUpdateStatus> = {},
): SystemAppUpdateStatus {
  return {
    activity: { phase: "idle" },
    available: null,
    blocked: null,
    current: { commit: null, version: "1.1.0" },
    lastResult: null,
    autoUpdate: false,
    availableSkipped: false,
    runningThreadCount: 0,
    scheduled: null,
    support: { kind: "supported", mode: "npm" },
    ...overrides,
  };
}

function result(
  overrides: Partial<SystemAppUpdateResult> = {},
): SystemAppUpdateResult {
  return {
    acknowledged: false,
    finishedAt: "2026-09-23T00:00:00.000Z",
    from: { commit: null, version: "1.0.0" },
    id: "update-1",
    logTail: [],
    message: null,
    outcome: "updated",
    phase: null,
    to: { commit: null, version: "1.1.0" },
    ...overrides,
  };
}

function renderHost(props: Parameters<typeof AppUpdateHost>[0] = {}) {
  const harness = createQueryClientTestHarness();
  render(<AppUpdateHost {...props} />, { wrapper: harness.wrapper });
  return harness;
}

afterEach(() => {
  act(() => closeAppUpdateResultDetails());
  cleanup();
  vi.clearAllMocks();
  identity.desktopInfo = null;
  identity.localDaemonHostId = null;
  identity.metadataSettled = true;
  identity.primaryHostId = null;
});

describe("AppUpdateHost", () => {
  it("announces a successful update once and marks it seen", async () => {
    vi.mocked(sdk.system.appUpdate).mockResolvedValue(
      status({ lastResult: result() }),
    );
    vi.mocked(sdk.system.acknowledgeAppUpdate).mockResolvedValue(
      status({ lastResult: result({ acknowledged: true }) }),
    );

    renderHost();

    await waitFor(() => {
      expect(appToast.success).toHaveBeenCalledWith("Updated tlh to 1.1.0");
    });
    await waitFor(() => {
      expect(sdk.system.acknowledgeAppUpdate).toHaveBeenCalledWith({
        id: "update-1",
      });
    });
    expect(appToast.success).toHaveBeenCalledOnce();
  });

  it("announces a desktop update with the local shell's paired label", async () => {
    identity.desktopInfo = { bbAppVersion: "0.50.1", version: "0.2.0" };
    identity.localDaemonHostId = "host_local";
    identity.primaryHostId = "host_local";
    vi.mocked(sdk.system.appUpdate).mockResolvedValue(
      status({
        desktopUpdateSupported: true,
        lastResult: result({ to: { commit: null, version: "0.2.0" } }),
        support: { kind: "unsupported", reason: "desktop" },
      }),
    );
    vi.mocked(sdk.system.acknowledgeAppUpdate).mockResolvedValue(status());

    renderHost();

    await waitFor(() => {
      expect(appToast.success).toHaveBeenCalledWith(
        "Updated to tlh 0.2.0 (based on bb 0.50.1)",
      );
    });
  });

  it("waits for desktop and host metadata before announcing and acknowledging once", async () => {
    identity.metadataSettled = false;
    vi.mocked(sdk.system.appUpdate).mockResolvedValue(
      status({
        desktopUpdateSupported: true,
        lastResult: result({ to: { commit: null, version: "0.2.0" } }),
        support: { kind: "unsupported", reason: "desktop" },
      }),
    );
    vi.mocked(sdk.system.acknowledgeAppUpdate).mockResolvedValue(status());

    const harness = createQueryClientTestHarness();
    const view = render(<AppUpdateHost />, { wrapper: harness.wrapper });
    await waitFor(() => {
      expect(sdk.system.appUpdate).toHaveBeenCalled();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(appToast.success).not.toHaveBeenCalled();
    expect(sdk.system.acknowledgeAppUpdate).not.toHaveBeenCalled();

    identity.desktopInfo = { bbAppVersion: "0.50.1", version: "0.2.0" };
    identity.localDaemonHostId = "host_local";
    identity.primaryHostId = "host_local";
    identity.metadataSettled = true;
    view.rerender(<AppUpdateHost />);

    await waitFor(() => {
      expect(appToast.success).toHaveBeenCalledWith(
        "Updated to tlh 0.2.0 (based on bb 0.50.1)",
      );
    });
    await waitFor(() => {
      expect(sdk.system.acknowledgeAppUpdate).toHaveBeenCalledOnce();
    });
    expect(appToast.success).toHaveBeenCalledOnce();
  });

  it("announces a desktop update on a remote host without borrowing the local bb base", async () => {
    identity.desktopInfo = { bbAppVersion: "0.50.1", version: "0.2.0" };
    identity.localDaemonHostId = "host_local";
    identity.primaryHostId = "host_remote";
    vi.mocked(sdk.system.appUpdate).mockResolvedValue(
      status({
        desktopUpdateSupported: true,
        lastResult: result({ to: { commit: null, version: "0.2.0" } }),
        support: { kind: "unsupported", reason: "desktop" },
      }),
    );
    vi.mocked(sdk.system.acknowledgeAppUpdate).mockResolvedValue(status());

    renderHost();

    await waitFor(() => {
      expect(appToast.success).toHaveBeenCalledWith("Updated to tlh 0.2.0");
    });
  });

  it("keeps a failure visible until dismissed from its details", async () => {
    const failed = result({
      logTail: ["npm error code E404"],
      message: "npm install failed",
      outcome: "failed",
      phase: "install",
    });
    vi.mocked(sdk.system.appUpdate).mockResolvedValue(
      status({
        current: { commit: null, version: "1.0.0" },
        lastResult: failed,
      }),
    );
    vi.mocked(sdk.system.acknowledgeAppUpdate).mockResolvedValue(
      status({ lastResult: { ...failed, acknowledged: true } }),
    );

    renderHost();

    await waitFor(() => {
      expect(appToast.error).toHaveBeenCalledWith(
        "Update to 1.1.0 failed",
        expect.objectContaining({ description: "npm install failed" }),
      );
    });
    expect(sdk.system.acknowledgeAppUpdate).not.toHaveBeenCalled();

    expect(vi.mocked(appToast.error).mock.calls[0]?.[1]?.action).toMatchObject({
      label: "Details",
    });
    act(() => openAppUpdateResultDetails(failed));
    expect(await screen.findByText("npm error code E404")).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));

    await waitFor(() => {
      expect(sdk.system.acknowledgeAppUpdate).toHaveBeenCalledWith({
        id: "update-1",
      });
    });
  });

  it("covers the app while tlh restarts into the new version", async () => {
    vi.mocked(sdk.system.appUpdate).mockResolvedValue(
      status({
        activity: {
          phase: "restarting",
          startedAt: "2026-09-23T00:00:00.000Z",
          targetCommit: null,
          targetVersion: "1.2.0",
        },
      }),
    );

    renderHost();

    expect(await screen.findByText("Updating tlh to 1.2.0")).toBeDefined();
    expect(
      document.querySelector("[data-app-update-overlay]")?.getAttribute("role"),
    ).toBe("dialog");
  });

  it("stays quiet when there is nothing to report", async () => {
    vi.mocked(sdk.system.appUpdate).mockResolvedValue(
      status({ lastResult: result({ acknowledged: true }) }),
    );

    renderHost();

    await waitFor(() => expect(sdk.system.appUpdate).toHaveBeenCalled());
    expect(appToast.success).not.toHaveBeenCalled();
    expect(appToast.error).not.toHaveBeenCalled();
    expect(document.querySelector("[data-app-update-overlay]")).toBeNull();
  });

  it("shows the source restart commit when no update check is cached", async () => {
    vi.mocked(sdk.system.appUpdate).mockResolvedValue(
      status({
        activity: {
          phase: "restarting",
          startedAt: "2026-10-05T00:00:00.000Z",
          targetCommit: "9f4ee4d0b712345678901234567890123456789012",
          targetVersion: "0.45.0",
        },
        current: { commit: "f7c33a2c3a", version: "0.45.0" },
        support: { kind: "supported", mode: "source" },
      }),
    );

    renderHost();

    expect(await screen.findByText("Updating tlh to 9f4ee4d")).toBeDefined();
    expect(screen.queryByText("Updating tlh to 0.45.0")).toBeNull();
  });

  it("reloads the page once the server comes back on a new revision", async () => {
    vi.mocked(sdk.system.appUpdate).mockResolvedValue(
      status({ current: { commit: null, version: "1.0.0" } }),
    );
    const onRevisionChanged = vi.fn();
    const { queryClient } = renderHost({ onRevisionChanged });
    await waitFor(() =>
      expect(queryClient.getQueryData(systemAppUpdateQueryKey())).toBeDefined(),
    );

    vi.mocked(sdk.system.appUpdate).mockResolvedValue(
      status({ lastResult: result() }),
    );
    await act(() => queryClient.invalidateQueries());

    await waitFor(() => expect(onRevisionChanged).toHaveBeenCalledOnce());
    expect(appToast.success).not.toHaveBeenCalled();
    expect(sdk.system.acknowledgeAppUpdate).not.toHaveBeenCalled();
  });

  it("lets the user dismiss a restart overlay that outlasts its patience", async () => {
    vi.mocked(sdk.system.appUpdate).mockResolvedValue(
      status({
        activity: {
          phase: "restarting",
          startedAt: "2026-09-23T00:00:00.000Z",
          targetCommit: null,
          targetVersion: "1.2.0",
        },
      }),
    );

    renderHost({ restartPatienceMs: 10 });

    fireEvent.click(await screen.findByRole("button", { name: "Dismiss" }));
    expect(document.querySelector("[data-app-update-overlay]")).toBeNull();
  });

  it("keeps the details open when dismissing the result fails", async () => {
    const failed = result({
      message: "Server failed to start",
      outcome: "failed",
    });
    vi.mocked(sdk.system.appUpdate).mockResolvedValue(
      status({ lastResult: failed }),
    );
    vi.mocked(sdk.system.acknowledgeAppUpdate).mockRejectedValue(
      new Error("The bb-app launcher did not respond."),
    );
    renderHost();
    await waitFor(() => expect(appToast.error).toHaveBeenCalled());

    act(() => openAppUpdateResultDetails(failed));
    fireEvent.click(await screen.findByRole("button", { name: "Dismiss" }));

    await waitFor(() => {
      expect(appToast.error).toHaveBeenCalledWith(
        "Couldn't dismiss the update result",
        expect.objectContaining({
          description: "The bb-app launcher did not respond.",
        }),
      );
    });
    expect(screen.getByRole("dialog")).toBeDefined();
  });

  it("shows the server's reason without the HTTP status when dismissing is refused", async () => {
    const failed = result({
      message: "Server failed to start",
      outcome: "failed",
    });
    vi.mocked(sdk.system.appUpdate).mockResolvedValue(
      status({ lastResult: failed }),
    );
    vi.mocked(sdk.system.acknowledgeAppUpdate).mockRejectedValue(
      new BbHttpError({
        status: 409,
        code: "app_update_rejected",
        message: "The bb-app launcher did not respond.",
        body: {
          code: "app_update_rejected",
          message: "The bb-app launcher did not respond.",
        },
      }),
    );
    renderHost();
    await waitFor(() => expect(appToast.error).toHaveBeenCalled());

    act(() => openAppUpdateResultDetails(failed));
    fireEvent.click(await screen.findByRole("button", { name: "Dismiss" }));

    await waitFor(() => {
      expect(appToast.error).toHaveBeenCalledWith(
        "Couldn't dismiss the update result",
        expect.objectContaining({
          description: "The bb-app launcher did not respond.",
        }),
      );
    });
  });
});
