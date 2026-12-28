# clipper

Pi tools that let the agent view and search local videos, then cut the wanted parts into new files.

```
/clip talk.mp4 the part where the demo crashes
```

You can also just ask; the tools work without the command.

## Install

```
pi install ~/.agents/plugins/clipper
```

Needs `ffmpeg` and `ffprobe`. Videos without subtitles also need whisper.cpp and a model to search speech:

```
sudo pacman -S whisper-cpp ggml-cuda   # ggml-cuda: NVIDIA only
mkdir -p ~/.cache/clipper/models
curl -fL -o ~/.cache/clipper/models/ggml-large-v3-turbo-q5_0.bin \
  https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo-q5_0.bin
```

To use another ggml model, set `CLIPPER_WHISPER_MODEL` to its path.

## Tools

| Tool | Does |
|---|---|
| `video_probe` | Shows duration, tracks, subtitles and chapters |
| `video_transcript` | Reads or searches timestamped speech: embedded subtitles, else a subtitle file beside the video, else whisper |
| `video_frames` | Shows up to 48 frames of a range, each stamped with its time; `sampling: "scenes"` shows the start of each shot |
| `video_clip` | Cuts a range into a new file and shows its first and last frame |

## Clips

- Saved beside the video, named after it and the times, unless you give a name. Existing files are never overwritten.
- `exact` (default) re-encodes and cuts on the exact frame, to `.mp4`, `.mov` or `.mkv`. HDR video stays HDR (HEVC).
- `copy` is fast and lossless, but can start or end seconds off.
- `exact` clips hold picture and sound; subtitles are left out.

## Limits

- Frames and transcript text go to the model you use in Pi. Transcription itself runs on this machine.
- Viewing frames needs a model that takes images.
- Whisper's times are usually within half a second. Models other than the standard sizes (tiny to large-v3-turbo) can be a second or more off.
- Transcripts are cached in `~/.cache/clipper/transcripts`; delete the folder to redo them.
