import { useEffect, useState } from "react";
import { toast } from "sonner";
import {
  definePluginApp,
  experimental_useRpcQuery as useRpcQuery,
  useRpc,
} from "@get-bb/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { dictationRpcContract } from "./src/contract.js";
import { formatBytes } from "./src/format-bytes.js";
import type { DictationStatus } from "./src/status.js";

type DictationAction = "download" | "remove";

let startDownload: (() => void) | null = null;
let downloadCommandAvailable = false;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function settingsStatusText(status: DictationStatus): string {
  if (status.state !== "not-downloaded") return status.message;
  return `Dictation models aren't downloaded yet (about ${formatBytes(status.totalBytes)}).`;
}

export function runDownloadCommand(
  reportUnavailable: (message: string) => void,
): void {
  if (startDownload === null) {
    reportUnavailable("On-device dictation is still loading. Try again.");
    return;
  }
  startDownload();
}

function DictationCommandBridge() {
  const rpc = useRpc<typeof dictationRpcContract>();
  const query = useRpcQuery({
    contract: dictationRpcContract,
    method: "getStatus",
    input: null,
  });
  useEffect(() => {
    const bridge = () => {
      void rpc.call("download").catch((error: unknown) => {
        toast.error(
          `Could not download the dictation models: ${errorMessage(error)}`,
        );
      });
    };
    startDownload = bridge;
    return () => {
      if (startDownload === bridge) startDownload = null;
    };
  }, [rpc]);
  const state = query.data?.state;
  useEffect(() => {
    downloadCommandAvailable = state !== undefined && state !== "unsupported";
  }, [state]);
  return null;
}

function DictationModels() {
  const rpc = useRpc<typeof dictationRpcContract>();
  const query = useRpcQuery({
    contract: dictationRpcContract,
    method: "getStatus",
    input: null,
  });
  const [pending, setPending] = useState<DictationAction | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  async function runAction(action: DictationAction): Promise<void> {
    setPending(action);
    setFailure(null);
    try {
      await rpc.call(action);
      await query.refetch();
    } catch (error) {
      setFailure(errorMessage(error));
    } finally {
      setPending(null);
    }
  }

  const status = query.data;
  if (status === undefined) {
    return (
      <p
        className={
          query.error === null
            ? "text-sm text-muted-foreground"
            : "text-sm text-destructive"
        }
        role={query.error === null ? "status" : "alert"}
      >
        {query.error === null
          ? "Loading dictation models…"
          : query.error.message}
      </p>
    );
  }

  return (
    <div className="w-full space-y-3">
      <p className="text-sm text-muted-foreground" role="status">
        {settingsStatusText(status)}
      </p>
      {status.state === "downloading" ? (
        <div
          role="progressbar"
          aria-label="Dictation model download progress"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={status.percent}
          className="h-1.5 w-full overflow-hidden rounded-full bg-primary/20"
        >
          <div
            className="h-full rounded-full bg-primary transition-all"
            style={{ width: `${status.percent}%` }}
          />
        </div>
      ) : null}
      {status.state === "not-downloaded" ? (
        <Button
          size="sm"
          disabled={pending !== null}
          onClick={() => void runAction("download")}
        >
          {pending === "download" ? "Downloading…" : "Download"}
        </Button>
      ) : null}
      {status.state === "ready" ? (
        <Button
          size="sm"
          variant="outline"
          disabled={pending !== null}
          onClick={() => void runAction("remove")}
        >
          {pending === "remove" ? "Removing…" : "Remove"}
        </Button>
      ) : null}
      {failure === null ? null : (
        <p className="text-xs text-destructive" role="alert">
          {failure}
        </p>
      )}
    </div>
  );
}

export default definePluginApp((app) => {
  app.slots.experimental_appOverlay({
    id: "commands",
    component: DictationCommandBridge,
  });
  app.commands.register({
    id: "download-models",
    title: "On-device dictation: download models",
    isAvailable: () => downloadCommandAvailable,
    run() {
      runDownloadCommand((message) => toast.error(message));
    },
  });
  app.slots.settingsSection({
    id: "models",
    title: "Models",
    description:
      "Dictation downloads its Whisper and VAD models once and keeps them on this Mac.",
    component: DictationModels,
  });
});
