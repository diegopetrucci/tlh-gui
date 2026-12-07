import {
  findLocalPathProjectSourceForHost,
  type ProjectSource,
} from "@bb/domain";
import type { WorkspaceOpenTargetId } from "@bb/host-daemon-contract";
import type { SidebarBootstrapResponse } from "@bb/server-contract";
import { useCallback } from "react";
import { useSidebarNavigation } from "@/hooks/queries/sidebar-navigation-query";
import { useLocalOpenTargets } from "./useLocalOpenTargets";
import { usePathPickerHost } from "./useLocalPathPicker";

const FINDER_DIRECTORY_TARGET_ID: WorkspaceOpenTargetId = "finder";

function readProjectSources(
  navigation: SidebarBootstrapResponse | undefined,
  projectId: string,
): readonly ProjectSource[] | null {
  if (navigation === undefined) return null;
  if (navigation.personalProject.id === projectId) {
    return navigation.personalProject.sources;
  }
  return (
    navigation.projects.find((project) => project.id === projectId)?.sources ??
    null
  );
}

export function useRevealProjectInFinder(
  projectId: string,
): (() => Promise<void>) | null {
  const { clientHostId } = usePathPickerHost();
  const navigation = useSidebarNavigation({ enabled: projectId.length > 0 });
  const sources = navigation.isPlaceholderData
    ? null
    : readProjectSources(navigation.data, projectId);
  const localPath =
    clientHostId === null || sources === null
      ? null
      : (findLocalPathProjectSourceForHost(sources, clientHostId)?.path ??
        null);
  const { directoryOpenTargets, openPathInDirectoryTarget } =
    useLocalOpenTargets({ enabled: localPath !== null });
  const hasFinderTarget = directoryOpenTargets.some(
    (target) => target.id === FINDER_DIRECTORY_TARGET_ID,
  );
  const revealProjectInFinder = useCallback(async () => {
    if (localPath === null) return;
    await openPathInDirectoryTarget({
      lineNumber: null,
      path: localPath,
      rememberTarget: false,
      targetId: FINDER_DIRECTORY_TARGET_ID,
    });
  }, [localPath, openPathInDirectoryTarget]);

  return localPath !== null && hasFinderTarget ? revealProjectInFinder : null;
}
