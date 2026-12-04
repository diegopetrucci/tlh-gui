import type { ProjectThreadItem } from "./project-thread-groups.js";

export const SIDEBAR_GROUP_ROW_LIMIT = 5;

export interface SidebarGroupRowLimitOptions {
  isExpanded: boolean;
  shouldKeepVisible?: (item: ProjectThreadItem) => boolean;
  limit?: number;
}

export interface SidebarGroupRowLimit {
  items: readonly ProjectThreadItem[];
  hiddenItems: readonly ProjectThreadItem[];
  hiddenCount: number;
  hasOverflow: boolean;
}

export function limitSidebarGroupItems(
  items: readonly ProjectThreadItem[],
  {
    isExpanded,
    shouldKeepVisible,
    limit = SIDEBAR_GROUP_ROW_LIMIT,
  }: SidebarGroupRowLimitOptions,
): SidebarGroupRowLimit {
  if (items.length <= limit) {
    return { items, hiddenItems: [], hiddenCount: 0, hasOverflow: false };
  }

  const visible: ProjectThreadItem[] = [];
  const hidden: ProjectThreadItem[] = [];
  items.forEach((item, index) => {
    if (index < limit || shouldKeepVisible?.(item) === true) {
      visible.push(item);
    } else {
      hidden.push(item);
    }
  });

  if (hidden.length === 0) {
    return { items, hiddenItems: [], hiddenCount: 0, hasOverflow: false };
  }

  if (isExpanded) {
    return { items, hiddenItems: [], hiddenCount: 0, hasOverflow: true };
  }

  return {
    items: visible,
    hiddenItems: hidden,
    hiddenCount: hidden.length,
    hasOverflow: true,
  };
}
