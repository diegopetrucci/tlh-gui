import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { readFile } from "node:fs/promises";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

export const WHISPER_CPP_TAG = "v1.9.6";
export const WHISPER_CPP_SOURCE_SHA256 =
  "7ab15dc88022d2425ad94dcffd8abbf1b6d7018089b4e48d6b40780738e0b445";
export const WHISPER_CPP_SOURCE_URL = `https://github.com/ggml-org/whisper.cpp/archive/refs/tags/${WHISPER_CPP_TAG}.tar.gz`;
export const WHISPER_CPP_SOURCE_DIRECTORY = `whisper.cpp-${WHISPER_CPP_TAG.replace(/^v/, "")}`;
export const WHISPER_CPP_TEST_MODEL_MEMBER = `${WHISPER_CPP_SOURCE_DIRECTORY}/models/for-tests-ggml-tiny.bin`;
export const WHISPER_CPP_TEST_AUDIO_MEMBER = `${WHISPER_CPP_SOURCE_DIRECTORY}/samples/jfk.wav`;

export async function sha256File(filePath) {
  return createHash("sha256")
    .update(await readFile(filePath))
    .digest("hex");
}

export async function downloadVerifiedSourceTarball(destination) {
  const response = await fetch(WHISPER_CPP_SOURCE_URL);
  if (response.ok !== true || response.body === null) {
    throw new Error(
      `whisper-cli: download failed with HTTP ${response.status} from ${WHISPER_CPP_SOURCE_URL}`,
    );
  }
  await pipeline(
    Readable.fromWeb(response.body),
    createWriteStream(destination),
  );
  const digest = await sha256File(destination);
  if (digest !== WHISPER_CPP_SOURCE_SHA256) {
    throw new Error(
      `whisper-cli: sha256 mismatch for ${WHISPER_CPP_SOURCE_URL}: expected ${WHISPER_CPP_SOURCE_SHA256}, got ${digest}`,
    );
  }
}
