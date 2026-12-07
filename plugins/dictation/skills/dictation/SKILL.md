---
name: dictation
description: "Check, download or remove the local models on-device dictation uses."
---

# On-device dictation

Dictation transcribes voice input on this Mac. It needs its Whisper and Silero
VAD models downloaded once; `bb dictation status` reports whether it can
transcribe yet.

```sh
bb dictation status [--json]
bb dictation download [--json]
bb dictation remove [--json]
```

`download` waits until both models are downloaded and verified and resumes an
interrupted download; it is safe to repeat. `remove` deletes the models, any
partial download and models from older pinned revisions, so the next dictation
needs a fresh download. Both commands keep the models under bb's data directory
at `plugins/dictation/models/<pinned revision>/`; never copy model files
there by hand, because dictation only uses files whose SHA-256 matches the pin.

The settings page for the plugin (Settings > Plugins > On-device dictation)
shows the same status with Download and Remove buttons, and the command palette
offers "On-device dictation: download models" where dictation can run. Dictation
needs macOS on Apple silicon through the tlh desktop app; elsewhere `status` says
so, and the plugin offers no voice service and no download action: nothing else
is possible there.
