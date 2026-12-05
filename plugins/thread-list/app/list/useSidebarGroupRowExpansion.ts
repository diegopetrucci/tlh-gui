import { useCallback } from "react";
import { atom, useAtom } from "jotai";

const expandedSidebarGroupKeysAtom = atom<readonly string[]>([]);

export function useSidebarGroupRowExpansion(groupKey: string | undefined) {
  const [expandedGroupKeys, setExpandedGroupKeys] = useAtom(
    expandedSidebarGroupKeysAtom,
  );
  const isExpanded =
    groupKey !== undefined && expandedGroupKeys.includes(groupKey);
  const toggleExpanded = useCallback(() => {
    if (groupKey === undefined) {
      return;
    }
    setExpandedGroupKeys((keys) =>
      keys.includes(groupKey)
        ? keys.filter((key) => key !== groupKey)
        : [...keys, groupKey],
    );
  }, [groupKey, setExpandedGroupKeys]);
  return { isExpanded, toggleExpanded };
}
