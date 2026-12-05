import type { SystemAppUpdateStatus } from "@bb/server-contract";
import { isDesktopOwnedServer } from "./app-update-presentation";

export function localShellOwnsDesktopServer({
  appUpdate,
  localDaemonHostId,
  serverPrimaryHostId,
}: {
  appUpdate: SystemAppUpdateStatus | undefined;
  localDaemonHostId: string | null;
  serverPrimaryHostId: string | null;
}): boolean {
  return (
    appUpdate !== undefined &&
    isDesktopOwnedServer(appUpdate) &&
    localDaemonHostId !== null &&
    localDaemonHostId === serverPrimaryHostId
  );
}

export function isDesktopAppUpdate(
  appUpdate: SystemAppUpdateStatus | undefined,
): boolean {
  return (
    appUpdate !== undefined &&
    (isDesktopOwnedServer(appUpdate) ||
      appUpdate.desktopUpdateSupported === true)
  );
}
