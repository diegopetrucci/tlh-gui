import { toRecord } from "@bb/core-ui";
import { aiServiceNotReadyErrorDetailsSchema } from "@bb/server-contract";

const NOT_CONFIGURED_CODE = "not_configured";

export function voiceTranscriptionNotReadyPluginId(
  error: unknown,
): string | null {
  const record = toRecord(error);
  if (record?.code !== NOT_CONFIGURED_CODE) return null;
  const parsed = aiServiceNotReadyErrorDetailsSchema.safeParse(
    toRecord(record.body)?.details,
  );
  return parsed.success ? parsed.data.pluginId : null;
}
