import { normalize } from "node:path";
import { describe, expect, it } from "vitest";
import {
  resolveDesktopBridgePath,
  resolveDesktopIconPath,
  resolveDesktopMachineInstallerPath,
  resolveDesktopUserDataPath,
  type DesktopPathContext,
} from "../src/app-paths.js";

describe("desktop app paths", () => {
  it("resolves the packaged bb-app bridge beside the active asar", () => {
    const paths: DesktopPathContext = {
      appPath: "/Applications/bb.app/Contents/Resources/app.asar",
      isPackaged: true,
      resourcesPath: "/Applications/bb.app/Contents/Resources",
    };

    expect(resolveDesktopBridgePath({ paths })).toBe(
      normalize(
        "/Applications/bb.app/Contents/Resources/app.asar.unpacked/dist/bb-app-bridge.mjs",
      ),
    );
  });

  it("resolves the universal packaged bb-app bridge beside the selected arch asar", () => {
    const paths: DesktopPathContext = {
      appPath: "/Applications/bb.app/Contents/Resources/app-arm64.asar",
      isPackaged: true,
      resourcesPath: "/Applications/bb.app/Contents/Resources",
    };

    expect(resolveDesktopBridgePath({ paths })).toBe(
      normalize(
        "/Applications/bb.app/Contents/Resources/app-arm64.asar.unpacked/dist/bb-app-bridge.mjs",
      ),
    );
  });

  it("resolves the machine installer inside the bb-app package beside the bridge", () => {
    expect(
      resolveDesktopMachineInstallerPath(
        "/Applications/bb.app/Contents/Resources/app.asar.unpacked/dist/bb-app-bridge.mjs",
      ),
    ).toBe(
      normalize(
        "/Applications/bb.app/Contents/Resources/app.asar.unpacked/node_modules/bb-app/server/dist/assets/install-machine.sh",
      ),
    );
  });

  it("uses the release-specific icon inside packaged apps", () => {
    const paths: DesktopPathContext = {
      appPath: "/Applications/tlh Nightly.app/Contents/Resources/app.asar",
      isPackaged: true,
      resourcesPath: "/Applications/tlh Nightly.app/Contents/Resources",
    };

    expect(
      resolveDesktopIconPath({
        devIcon: false,
        packagedIconFileName: "icon-nightly.png",
        paths,
      }),
    ).toBe(
      normalize(
        "/Applications/tlh Nightly.app/Contents/Resources/app.asar/assets/icon-nightly.png",
      ),
    );
  });

  it("keeps the development icon independent of the release channel", () => {
    const paths: DesktopPathContext = {
      appPath: "/checkout/apps/desktop",
      isPackaged: false,
      resourcesPath: "/checkout/apps/desktop",
    };

    expect(
      resolveDesktopIconPath({
        devIcon: true,
        packagedIconFileName: "icon-nightly.png",
        paths,
      }),
    ).toBe(normalize("/checkout/apps/desktop/assets/icon-dev.png"));
  });

  it("pins packaged userData to the pre-rename directories", () => {
    const base = {
      appDataPath: "/data",
      isPackaged: true,
      userDataDirSwitch: "",
    };

    expect(resolveDesktopUserDataPath({ ...base, channel: "latest" })).toBe(
      normalize("/data/tlh gui"),
    );
    expect(resolveDesktopUserDataPath({ ...base, channel: "nightly" })).toBe(
      normalize("/data/tlh gui Nightly"),
    );
  });

  it("leaves userData alone for dev builds and explicit switches", () => {
    expect(
      resolveDesktopUserDataPath({
        appDataPath: "/data",
        channel: "latest",
        isPackaged: false,
        userDataDirSwitch: "",
      }),
    ).toBeNull();
    expect(
      resolveDesktopUserDataPath({
        appDataPath: "/data",
        channel: "latest",
        isPackaged: true,
        userDataDirSwitch: "/custom",
      }),
    ).toBeNull();
  });
});
