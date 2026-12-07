# Audio fixtures

Synthetic audio only: the speech is macOS `say` output, and the Web/MP4 containers are
transcodes of it with Homebrew ffmpeg. No personal recordings, names or paths are in
these files.

| File                  | Made with                                                                                                                                                           | Duration  |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| `media-recorder.webm` | Chrome 158 `MediaRecorder` (`audio/webm;codecs=opus`, `recorder.start(250)`, 3 s, `--use-fake-device-for-media-stream`)                                             | 3.000 s   |
| `speech.webm`         | `say -o speech.aiff …` then `ffmpeg -i speech.aiff -ac 1 -ar 48000 -c:a libopus -b:a 24k -f webm`                                                                   | 3.871 s   |
| `speech-frag.mp4`     | `ffmpeg -i speech.aiff -ac 1 -ar 44100 -c:a aac -b:a 64k -f mp4 -movflags frag_keyframe+empty_moov+default_base_moof`                                               | 3.886 s   |
| `over-limit.mp4`      | `ffmpeg -f lavfi -i anullsrc=r=16000:cl=mono -t 620 -c:a aac -b:a 12k -f mp4 -movflags frag_keyframe+empty_moov+default_base_moof` (silent, past the 10-minute cap) | 620.064 s |
| `speech.wav`          | `ffmpeg -i speech.aiff -ac 1 -ar 16000 -c:a pcm_s16le`                                                                                                              | 3.863 s   |
| `speech.ogg`          | `ffmpeg -i speech.aiff -ac 1 -ar 48000 -c:a libopus -b:a 24k -f ogg` (rejected format coverage)                                                                     | 3.870 s   |
| `silence.webm`        | `ffmpeg -f lavfi -i anullsrc=r=48000:cl=mono -t 2 -c:a libopus -b:a 24k -f webm`                                                                                    | 2.008 s   |
| `truncated.webm`      | first 6000 bytes of `speech.webm`                                                                                                                                   | —         |

The speech source is the sentence "Testing the dictation decoder. This is a synthetic
fixture." in the default macOS voice. `media-recorder.webm` uses Chrome's fake capture
device, which generates a synthetic tone rather than a microphone recording.
