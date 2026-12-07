export type DictationModelRole = "whisper" | "vad";

export interface PinnedModelFile {
  readonly role: DictationModelRole;
  readonly name: string;
  readonly url: string;
  readonly revision: string;
  readonly sha256: string;
  readonly sizeBytes: number;
}

function huggingFaceUrl(repo: string, revision: string, name: string): string {
  return `https://huggingface.co/${repo}/resolve/${revision}/${name}`;
}

const WHISPER_MODEL_NAME = "ggml-large-v3-turbo-q5_0.bin";
const WHISPER_MODEL_REVISION = "5359861c739e955e79d9a303bcbc70fb988958b1";

const VAD_MODEL_NAME = "ggml-silero-v6.2.0.bin";
const VAD_MODEL_REVISION = "9ffd54a1e1ee413ddf265af9913beaf518d1639b";

export const WHISPER_MODEL_FILE: PinnedModelFile = {
  role: "whisper",
  name: WHISPER_MODEL_NAME,
  url: huggingFaceUrl(
    "ggerganov/whisper.cpp",
    WHISPER_MODEL_REVISION,
    WHISPER_MODEL_NAME,
  ),
  revision: WHISPER_MODEL_REVISION,
  sha256: "394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2",
  sizeBytes: 574041195,
};

export const VAD_MODEL_FILE: PinnedModelFile = {
  role: "vad",
  name: VAD_MODEL_NAME,
  url: huggingFaceUrl(
    "ggml-org/whisper-vad",
    VAD_MODEL_REVISION,
    VAD_MODEL_NAME,
  ),
  revision: VAD_MODEL_REVISION,
  sha256: "2aa269b785eeb53a82983a20501ddf7c1d9c48e33ab63a41391ac6c9f7fb6987",
  sizeBytes: 885098,
};

export const DICTATION_MODEL_FILES: readonly PinnedModelFile[] = [
  WHISPER_MODEL_FILE,
  VAD_MODEL_FILE,
];

export function modelsRevision(models: readonly PinnedModelFile[]): string {
  return models.map((model) => model.revision).join("-");
}

export function modelWithRole(
  models: readonly PinnedModelFile[],
  role: DictationModelRole,
): PinnedModelFile | null {
  return models.find((model) => model.role === role) ?? null;
}
