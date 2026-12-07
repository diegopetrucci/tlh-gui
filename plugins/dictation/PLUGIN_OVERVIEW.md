Dictation runs on this Mac, so recorded speech never leaves the machine. The plugin offers a voice AI service named "Whisper (this Mac)".

## What you get

- A voice service for bb's voice input that transcribes locally instead of sending audio to a provider.
- A fallback in Automatic. Automatic tries every other voice service before dictation, so a provider that is signed in is used first, and dictation transcribes when nothing else is ready. Choosing dictation explicitly always uses it. The plugin never changes your voice selection.
- A model download that resumes after an interruption and verifies both pinned SHA-256 digests before dictation uses a file.
- A `vocabulary` setting for the words and names dictation should spell right, such as product names and company names. The default list starts with TLH's own name; replace it with comma-separated words of your own.

## Models

Dictation needs two model files: Whisper large-v3 turbo (about 574 MB) and Silero VAD (about 1 MB). They come from pinned Hugging Face revisions and live under bb's data directory, in `plugins/dictation/models/<pinned revision>/`. The plugin creates those directories private to your user, writes files with owner-only permissions, and downloads with HTTP Range so an interrupted download resumes where it stopped.

Download the models from Settings > Plugins > On-device dictation, from the command palette, or with the CLI:

- `bb dictation status` shows whether dictation can transcribe yet.
- `bb dictation download` waits until both models are downloaded and verified.
- `bb dictation remove` deletes the models, any partial download and models from older pinned revisions.

Add `--json` to any command for machine-readable output. While dictation cannot transcribe, the voice service reports why in Settings > AI services and the composer.

## Requirements

macOS on Apple silicon, through the tlh desktop app, which ships the `whisper-cli` helper. Dictation decodes the recording, runs Whisper with the Silero VAD and the Metal backend, and inserts the transcript. The vocabulary and the text before the cursor go to Whisper as its prompt, and nothing about the audio, the prompt or the transcript is logged. The first recording after a download can take a few seconds longer while macOS compiles the Metal shaders.

Disable with `bb plugin disable dictation`. Manage the vocabulary with `bb plugin config dictation`.
