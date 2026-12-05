import { existsSync } from "node:fs";
import { dirname, join } from "node:path";

const LEGACY_STABLE_USER_DATA_DIR_NAME = "tlh gui";
const LEGACY_NIGHTLY_USER_DATA_DIR_NAME = "tlh gui Nightly";

export interface DesktopPathContext {
  appPath: string;
  isPackaged: boolean;
  resourcesPath: string;
}

interface ResolveDesktopBridgePathArgs {
  paths: DesktopPathContext;
}

interface ResolveDesktopIconPathArgs {
  devIcon: boolean;
  packagedIconFileName: string;
  paths: DesktopPathContext;
}

interface AssertPathExistsArgs {
  label: string;
  path: string;
}

export function resolveDesktopBridgePath(
  args: ResolveDesktopBridgePathArgs,
): string {
  if (args.paths.isPackaged) {
    if (args.paths.appPath.endsWith(".asar")) {
      return join(
        `${args.paths.appPath}.unpacked`,
        "dist",
        "bb-app-bridge.mjs",
      );
    }

    return join(args.paths.resourcesPath, "app", "dist", "bb-app-bridge.mjs");
  }

  return join(args.paths.appPath, "dist", "bb-app-bridge.mjs");
}

export function resolveDesktopMachineInstallerPath(bridgePath: string): string {
  return join(
    dirname(dirname(bridgePath)),
    "node_modules",
    "bb-app",
    "server",
    "dist",
    "assets",
    "install-machine.sh",
  );
}

export function resolveDesktopIconPath(
  args: ResolveDesktopIconPathArgs,
): string {
  return join(
    args.paths.appPath,
    "assets",
    args.devIcon ? "icon-dev.png" : args.packagedIconFileName,
  );
}

export function assertPathExists(args: AssertPathExistsArgs): void {
  if (!existsSync(args.path)) {
    throw new Error(`Missing ${args.label}: ${args.path}`);
  }
}

interface ResolveDesktopUserDataPathArgs {
  appDataPath: string;
  channel: "latest" | "nightly";
  isPackaged: boolean;
  userDataDirSwitch: string;
}

export function resolveDesktopUserDataPath(
  args: ResolveDesktopUserDataPathArgs,
): string | null {
  if (!args.isPackaged || args.userDataDirSwitch.length > 0) {
    return null;
  }

  return join(
    args.appDataPath,
    args.channel === "nightly"
      ? LEGACY_NIGHTLY_USER_DATA_DIR_NAME
      : LEGACY_STABLE_USER_DATA_DIR_NAME,
  );
}
