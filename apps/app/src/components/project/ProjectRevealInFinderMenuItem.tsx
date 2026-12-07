import {
  ActionMenuItem,
  type ActionMenuSurface,
} from "@bb/shared-ui/action-menu-items";
import { useRevealProjectInFinder } from "@/hooks/useRevealProjectInFinder";

export interface ProjectRevealInFinderMenuItemProps {
  projectId: string;
  surface: ActionMenuSurface;
}

export function ProjectRevealInFinderMenuItem({
  projectId,
  surface,
}: ProjectRevealInFinderMenuItemProps) {
  const revealProjectInFinder = useRevealProjectInFinder(projectId);
  if (revealProjectInFinder === null) return null;
  return (
    <ActionMenuItem
      surface={surface}
      icon="FolderOpen"
      onSelect={() => {
        void revealProjectInFinder();
      }}
    >
      Show in Finder
    </ActionMenuItem>
  );
}
