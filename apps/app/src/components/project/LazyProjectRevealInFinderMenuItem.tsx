import { defineSplit } from "@/lib/define-split";
import type { ProjectRevealInFinderMenuItemProps } from "./ProjectRevealInFinderMenuItem";

export const LazyProjectRevealInFinderMenuItem =
  defineSplit<ProjectRevealInFinderMenuItemProps>({
    id: "project-reveal-in-finder-menu-item",
    tier: "preload",
    load: () =>
      import("./ProjectRevealInFinderMenuItem").then(
        (module) => module.ProjectRevealInFinderMenuItem,
      ),
    loading: () => null,
  });
