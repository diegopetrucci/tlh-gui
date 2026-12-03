import { pluginCommandId } from "@bb/domain";
import type { ExperimentalShortcutPresentation } from "@get-bb/plugin-sdk";
import { useAppCommandShortcut } from "@/components/commands/AppCommandProvider";

export function usePluginCommandShortcut(
  pluginId: string,
  commandId: string,
): ExperimentalShortcutPresentation | null {
  return useAppCommandShortcut(pluginCommandId(pluginId, commandId));
}
