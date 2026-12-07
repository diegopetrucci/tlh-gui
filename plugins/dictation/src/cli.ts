import {
  cliCommand,
  defineCli,
  PluginCliError,
  type BbPluginApi,
} from "@get-bb/plugin-sdk";
import type { DictationModelStore } from "./model-store.js";
import type { DictationStatus } from "./status.js";

const JSON_OPTION = {
  type: "boolean",
  description: "Emit machine-readable JSON",
} as const;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function statusOutput(status: DictationStatus, json: boolean): string {
  return json ? JSON.stringify(status) : status.message;
}

export function registerDictationCli(
  bb: BbPluginApi,
  dependencies: { store: DictationModelStore },
): void {
  const { store } = dependencies;

  bb.cli.register(
    defineCli({
      name: "dictation",
      summary: "Manage on-device dictation",
      description:
        "On-device dictation transcribes voice input on this Mac without sending audio to a service. It downloads its Whisper and VAD models once, verifies their pinned SHA-256 digests, and keeps them under bb's data directory.",
      commands: {
        status: cliCommand({
          summary: "Show whether on-device dictation can transcribe yet",
          options: { json: JSON_OPTION },
          async run(input) {
            const status = await store.status();
            return {
              exitCode: 0,
              stdout: statusOutput(status, input.options.json),
            };
          },
        }),
        download: cliCommand({
          summary: "Download, resume and verify the dictation models",
          description:
            "Waits until the models are downloaded and verified. An interrupted download resumes where it stopped.",
          options: { json: JSON_OPTION },
          async run(input) {
            try {
              const status = await store.download();
              return {
                exitCode: 0,
                stdout: statusOutput(status, input.options.json),
              };
            } catch (error) {
              throw new PluginCliError(errorMessage(error), {
                code: "dictation_download_failed",
              });
            }
          },
        }),
        remove: cliCommand({
          summary: "Delete the downloaded dictation models",
          description:
            "Deletes the verified models, partial downloads and models from older pinned revisions.",
          options: { json: JSON_OPTION },
          async run(input) {
            try {
              const status = await store.remove();
              return {
                exitCode: 0,
                stdout: statusOutput(status, input.options.json),
              };
            } catch (error) {
              throw new PluginCliError(errorMessage(error), {
                code: "dictation_remove_failed",
              });
            }
          },
        }),
      },
    }),
  );
}
