import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { registerDictationCli } from "./cli.js";
import { DICTATION_STATUS_TAG, dictationRpcContract } from "./contract.js";
import {
  createDictationModelStore,
  type DictationModelStoreOptions,
} from "./model-store.js";
import { registerWhisperAiService } from "./service.js";
import { DEFAULT_VOCABULARY_SETTING, parseVocabulary } from "./vocabulary.js";

export type DictationPluginOptions = Omit<
  DictationModelStoreOptions,
  "dataDir" | "pluginId" | "log" | "onStatusChange"
>;

export function createDictationPlugin(options: DictationPluginOptions = {}) {
  return function plugin(bb: BbPluginApi): void {
    const store = createDictationModelStore({
      ...options,
      dataDir: bb.server.experimental_dataDir,
      pluginId: bb.pluginId,
      log: bb.log,
      onStatusChange: () =>
        bb.rpc.experimental_invalidate([DICTATION_STATUS_TAG]),
    });

    const settings = bb.settings.define({
      vocabulary: {
        type: "string",
        label: "Vocabulary",
        description:
          "Words and names dictation should spell right, separated by commas.",
        default: DEFAULT_VOCABULARY_SETTING,
      },
    });

    if (store.isSupported()) {
      registerWhisperAiService(bb, {
        store,
        vocabulary: async () =>
          parseVocabulary((await settings.get()).vocabulary),
      });
    }

    bb.rpc.register(dictationRpcContract, {
      getStatus: () => store.status(),
      download: () => store.download(),
      remove: () => store.remove(),
    });

    registerDictationCli(bb, { store });
  };
}
