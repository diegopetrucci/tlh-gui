import {
  experimental_useRpcQuery as useRpcQuery,
  experimental_useSidebarNavigation as useSidebarNavigation,
  internal_DO_NOT_USE_usePluginCommandShortcut as usePluginCommandShortcut,
} from "@get-bb/plugin-sdk/app";
import { z } from "zod";
import { Icon } from "@/components/ui/icon";
import { ShortcutPill } from "@/components/ui/shortcut-pill";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import {
  PROJECT_LIST_ACTION_BUTTON_CLASS,
  SIDEBAR_GROUP_TEXT_CLASS,
  SIDEBAR_ROW_SELECTED_STATE_CLASS,
} from "@/components/ui/sidebar-row-classes";
import { COARSE_POINTER_ICON_SIZE_CLASS } from "@/components/ui/coarse-pointer-sizing";
import { defineRpcContract } from "@get-bb/plugin-sdk";

export const INBOX_PLUGIN_ID = "bb--inbox";
export const INBOX_ITEMS_TAG = "inbox:items";
export const INBOX_HREF = "/plugins/bb--inbox/inbox";

export const inboxUnreadCountContract = defineRpcContract({
  unreadCount: {
    input: z.null(),
    output: z
      .object({
        count: z.number().int().nonnegative(),
        summariesDegraded: z.boolean(),
      })
      .strict(),
    tags: () => [INBOX_ITEMS_TAG],
  },
});

export function useInboxUnreadCount(): number | null {
  const query = useRpcQuery({
    contract: inboxUnreadCountContract,
    method: "unreadCount",
    input: null,
    pluginId: INBOX_PLUGIN_ID,
  });
  if (query.error !== null || query.data === undefined) return null;
  const parsed = inboxUnreadCountContract.unreadCount.output.safeParse(
    query.data,
  );
  return parsed.success ? parsed.data.count : null;
}

export function isInboxPath(pathname: string): boolean {
  return pathname === INBOX_HREF || pathname.startsWith(`${INBOX_HREF}/`);
}

export function InboxRow({
  count,
  active,
  onNavigate,
}: {
  count: number;
  active: boolean;
  onNavigate?: () => void;
}) {
  const label = count > 0 ? `Inbox, ${count} unread` : "Inbox";
  const shortcut = usePluginCommandShortcut(INBOX_PLUGIN_ID, "open");
  const { isShortcutModifierHeld } = useSidebarNavigation();
  const revealedShortcut = isShortcutModifierHeld ? shortcut : null;
  const link = (
    <a
      href={INBOX_HREF}
      draggable={false}
      data-sidebar-inbox-row=""
      aria-label={label}
      aria-current={active ? "page" : undefined}
      aria-keyshortcuts={shortcut?.ariaKeyshortcuts}
      onClick={onNavigate}
      className={cn(
        PROJECT_LIST_ACTION_BUTTON_CLASS,
        active && SIDEBAR_ROW_SELECTED_STATE_CLASS,
      )}
    >
      <Icon
        name="Mail"
        className={cn(COARSE_POINTER_ICON_SIZE_CLASS, SIDEBAR_GROUP_TEXT_CLASS)}
        aria-hidden="true"
      />
      <span className="min-w-0 flex-1 truncate text-left">Inbox</span>
      {revealedShortcut ? (
        <ShortcutPill shortcut={revealedShortcut} />
      ) : count > 0 ? (
        <span
          data-sidebar-inbox-count=""
          className="mr-2 shrink-0 text-xs tabular-nums text-muted-foreground"
        >
          {count}
        </span>
      ) : null}
    </a>
  );
  if (shortcut === null) return link;
  return (
    <Tooltip delayDuration={700}>
      <TooltipTrigger asChild>{link}</TooltipTrigger>
      <TooltipContent className="px-1.5 py-1">
        <kbd className="font-sans leading-4 tabular-nums">{shortcut.label}</kbd>
      </TooltipContent>
    </Tooltip>
  );
}
