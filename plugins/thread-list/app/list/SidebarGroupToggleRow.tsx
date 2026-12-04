import { useMemo } from "react";
import { experimental_ThreadStatusGlyph as ThreadStatusGlyph } from "@get-bb/plugin-sdk/app";
import { Icon } from "@/components/ui/icon";
import { LIST_HOVER_TRANSITION } from "@/components/ui/motion";
import { COARSE_POINTER_ROW_HEIGHT_CLASS } from "@/components/ui/coarse-pointer-sizing";
import { cn } from "@/lib/utils";
import {
  SIDEBAR_ROW_BASE_CLASS,
  SIDEBAR_ROW_GLYPH_SLOT_CLASS,
  getSidebarThreadRowPaddingLeft,
} from "@/components/ui/sidebar-row-classes";
import {
  getProjectThreadItemDescendants,
  type ProjectThreadItem,
} from "../model/project-thread-groups.js";
import {
  NO_HIDDEN_THREADS,
  useHiddenThreadsStatus,
  usePluginThreadRowStatusForThreads,
} from "./groupRollups.js";

export interface SidebarGroupToggleRowProps {
  depth?: number;
  hiddenCount: number;
  hiddenItems: readonly ProjectThreadItem[];
  isExpanded: boolean;
  onToggle: () => void;
}

export function SidebarGroupToggleRow({
  depth = 0,
  hiddenCount,
  hiddenItems,
  isExpanded,
  onToggle,
}: SidebarGroupToggleRowProps) {
  const hiddenThreads = useMemo(
    () =>
      isExpanded
        ? NO_HIDDEN_THREADS
        : getProjectThreadItemDescendants(hiddenItems),
    [hiddenItems, isExpanded],
  );
  const pluginStatus = usePluginThreadRowStatusForThreads(hiddenThreads);
  const activity = useHiddenThreadsStatus(hiddenThreads, pluginStatus);
  const showActivity =
    activity.indicator !== "none" || activity.rowStatus !== null;
  return (
    <button
      type="button"
      data-sidebar-group-row-limit-toggle=""
      aria-expanded={isExpanded}
      onClick={onToggle}
      style={{ paddingLeft: getSidebarThreadRowPaddingLeft(depth) }}
      className={cn(
        SIDEBAR_ROW_BASE_CLASS,
        LIST_HOVER_TRANSITION,
        COARSE_POINTER_ROW_HEIGHT_CLASS,
        "cursor-pointer text-left text-muted-foreground outline-none ring-sidebar-ring hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:ring-2",
      )}
    >
      <span className={cn(SIDEBAR_ROW_GLYPH_SLOT_CLASS, "size-4")}>
        <Icon
          name={isExpanded ? "ChevronUp" : "ChevronDown"}
          className="size-3.5"
          aria-hidden="true"
        />
      </span>
      <span className="min-w-0 flex-1 truncate">
        {isExpanded ? "Show less" : `Show ${hiddenCount} more`}
      </span>
      {showActivity ? (
        <span className="flex shrink-0 items-center">
          <ThreadStatusGlyph
            indicator={activity.indicator}
            rowStatus={activity.rowStatus}
          />
        </span>
      ) : null}
    </button>
  );
}
