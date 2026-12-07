// @vitest-environment jsdom
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { experimental_makePanelController } from "@get-bb/plugin-sdk/testing";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { collectPluginAppRegistrations } from "@get-bb/plugin-sdk/internal/plugin-app-collector";
import dictationApp, { runDownloadCommand } from "./app";
import { dictationRpcContract } from "./src/contract.js";
import {
  NOT_DOWNLOADED_MESSAGE,
  READY_MESSAGE,
  UNSUPPORTED_MESSAGE,
  downloadingMessage,
  type DictationStatus,
} from "./src/status.js";

const app = await loadPluginApp(() => import("./app"));
const [downloadCommand] =
  collectPluginAppRegistrations(dictationApp).commandPaletteActions;
if (downloadCommand?.target !== "app") {
  throw new Error("expected the dictation app command");
}
const COMMAND_CONTEXT = {
  threadId: null,
  projectId: null,
  experimental_panel: experimental_makePanelController(),
};

const NOT_DOWNLOADED_STATUS: DictationStatus = {
  state: "not-downloaded",
  message: NOT_DOWNLOADED_MESSAGE,
  totalBytes: 574_926_293,
};

const NOT_DOWNLOADED_SETTINGS_TEXT =
  "Dictation models aren't downloaded yet (about 575 MB).";

const DOWNLOADING_STATUS: DictationStatus = {
  state: "downloading",
  message: downloadingMessage(42),
  percent: 42,
  receivedBytes: 42_949_672,
  totalBytes: 102_261_493,
};

afterEach(cleanup);

describe("On-device dictation settings section", () => {
  it("downloads from the not-downloaded state and removes from the ready state", async () => {
    let status: DictationStatus = {
      state: "not-downloaded",
      message: NOT_DOWNLOADED_MESSAGE,
      totalBytes: NOT_DOWNLOADED_STATUS.totalBytes,
    };
    const slot = renderSlot(
      app.settingsSections[0]!,
      {},
      {
        experimental_rpcContract: dictationRpcContract,
        rpc: {
          getStatus: () => status,
          download: () => {
            status = { state: "ready", message: READY_MESSAGE };
            return status;
          },
          remove: () => {
            status = {
              state: "not-downloaded",
              message: NOT_DOWNLOADED_MESSAGE,
              totalBytes: NOT_DOWNLOADED_STATUS.totalBytes,
            };
            return status;
          },
        },
      },
    );

    await waitFor(() =>
      expect(slot.getByRole("status").textContent).toBe(
        NOT_DOWNLOADED_SETTINGS_TEXT,
      ),
    );
    expect(slot.queryByRole("button", { name: "Remove" })).toBeNull();

    fireEvent.click(slot.getByRole("button", { name: "Download" }));
    await waitFor(() =>
      expect(slot.rpcCalls).toContainEqual({
        method: "download",
        input: null,
      }),
    );
    await waitFor(() =>
      expect(slot.getByRole("status").textContent).toBe(READY_MESSAGE),
    );
    const remove = slot.getByRole("button", { name: "Remove" });

    fireEvent.click(remove);
    await waitFor(() =>
      expect(slot.rpcCalls).toContainEqual({ method: "remove", input: null }),
    );
    await waitFor(() =>
      expect(slot.getByRole("status").textContent).toBe(
        NOT_DOWNLOADED_SETTINGS_TEXT,
      ),
    );
    expect(slot.getByRole("button", { name: "Download" })).toBeTruthy();
  });

  it("shows download progress with a progress bar", async () => {
    const slot = renderSlot(
      app.settingsSections[0]!,
      {},
      {
        experimental_rpcContract: dictationRpcContract,
        rpc: {
          getStatus: () => DOWNLOADING_STATUS,
          download: () => DOWNLOADING_STATUS,
          remove: () => DOWNLOADING_STATUS,
        },
      },
    );

    await waitFor(() =>
      expect(slot.getByRole("status").textContent).toBe(downloadingMessage(42)),
    );
    const progress = slot.getByRole("progressbar");
    expect(progress.getAttribute("aria-valuenow")).toBe("42");
    expect(progress.getAttribute("aria-label")).toBe(
      "Dictation model download progress",
    );
    expect(slot.queryByRole("button")).toBeNull();
  });

  it("offers no actions on an unsupported platform", async () => {
    const slot = renderSlot(
      app.settingsSections[0]!,
      {},
      {
        experimental_rpcContract: dictationRpcContract,
        rpc: {
          getStatus: () => ({
            state: "unsupported",
            message: UNSUPPORTED_MESSAGE,
          }),
          download: () => ({
            state: "unsupported",
            message: UNSUPPORTED_MESSAGE,
          }),
          remove: () => ({
            state: "unsupported",
            message: UNSUPPORTED_MESSAGE,
          }),
        },
      },
    );

    await waitFor(() =>
      expect(slot.getByRole("status").textContent).toBe(UNSUPPORTED_MESSAGE),
    );
    expect(slot.queryByRole("button")).toBeNull();
    expect(slot.queryByRole("progressbar")).toBeNull();
  });

  it("shows the failure when a download does not start", async () => {
    const slot = renderSlot(
      app.settingsSections[0]!,
      {},
      {
        experimental_rpcContract: dictationRpcContract,
        rpc: {
          getStatus: () => ({
            state: "not-downloaded",
            message: NOT_DOWNLOADED_MESSAGE,
            totalBytes: NOT_DOWNLOADED_STATUS.totalBytes,
          }),
          download: () => {
            throw new Error("not enough free disk space");
          },
          remove: () => ({
            state: "not-downloaded",
            message: NOT_DOWNLOADED_MESSAGE,
            totalBytes: NOT_DOWNLOADED_STATUS.totalBytes,
          }),
        },
      },
    );

    fireEvent.click(await slot.findByRole("button", { name: "Download" }));
    expect((await slot.findByRole("alert")).textContent).toBe(
      "not enough free disk space",
    );
  });
});

describe("On-device dictation command palette action", () => {
  it("starts the download through the settings bridge", async () => {
    const slot = renderSlot(
      app.appOverlays[0]!,
      {},
      {
        experimental_rpcContract: dictationRpcContract,
        rpc: {
          getStatus: () => ({
            state: "not-downloaded",
            message: NOT_DOWNLOADED_MESSAGE,
            totalBytes: NOT_DOWNLOADED_STATUS.totalBytes,
          }),
          download: () => ({ state: "ready", message: READY_MESSAGE }),
          remove: () => ({
            state: "not-downloaded",
            message: NOT_DOWNLOADED_MESSAGE,
            totalBytes: NOT_DOWNLOADED_STATUS.totalBytes,
          }),
        },
      },
    );

    runDownloadCommand(() => {});
    await waitFor(() =>
      expect(slot.rpcCalls).toContainEqual({ method: "download", input: null }),
    );
  });

  it("reports that dictation is still loading without the bridge", () => {
    const messages: string[] = [];
    const slot = renderSlot(
      app.settingsSections[0]!,
      {},
      {
        experimental_rpcContract: dictationRpcContract,
        rpc: {
          getStatus: () => ({
            state: "not-downloaded",
            message: NOT_DOWNLOADED_MESSAGE,
            totalBytes: NOT_DOWNLOADED_STATUS.totalBytes,
          }),
          download: () => ({ state: "ready", message: READY_MESSAGE }),
          remove: () => ({
            state: "not-downloaded",
            message: NOT_DOWNLOADED_MESSAGE,
            totalBytes: NOT_DOWNLOADED_STATUS.totalBytes,
          }),
        },
      },
    );
    slot.unmount();

    runDownloadCommand((message) => messages.push(message));
    expect(messages).toEqual([
      "On-device dictation is still loading. Try again.",
    ]);
  });
});

describe("On-device dictation command palette visibility", () => {
  it("lists the download command only where dictation can run", async () => {
    const renderBridge = (status: DictationStatus) =>
      renderSlot(
        app.appOverlays[0]!,
        {},
        {
          experimental_rpcContract: dictationRpcContract,
          rpc: {
            getStatus: () => status,
            download: () => status,
            remove: () => status,
          },
        },
      );

    const supported = renderBridge(NOT_DOWNLOADED_STATUS);
    await waitFor(() =>
      expect(downloadCommand.isAvailable?.(COMMAND_CONTEXT)).toBe(true),
    );
    supported.unmount();

    const unsupported = renderBridge({
      state: "unsupported",
      message: UNSUPPORTED_MESSAGE,
    });
    await waitFor(() =>
      expect(downloadCommand.isAvailable?.(COMMAND_CONTEXT)).toBe(false),
    );
    unsupported.unmount();
  });
});
