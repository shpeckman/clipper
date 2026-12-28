# clipper

[Pi](https://github.com/earendil-works/pi) tools that let the agent view and search local videos, then cut the wanted parts into new files.

```
/clip talk.mp4 the part where the demo crashes
```

You can also just ask; the tools work without the command.

## Install

```
pi install git:github.com/shpeckman/clipper
```

Pi puts the package in `~/.pi/agent/git/github.com/shpeckman/clipper`; `pi update --extensions` updates it.

Needs `ffmpeg` and `ffprobe`. To search speech in videos without subtitles, also install [whisper.cpp](https://github.com/ggml-org/whisper.cpp), so that `whisper-cli` is on `PATH`, and a model:

```
sudo pacman -S whisper-cpp ggml-cuda   # on Arch Linux; ggml-cuda is for NVIDIA cards
mkdir -p ~/.cache/clipper/models
curl -fL -o ~/.cache/clipper/models/ggml-large-v3-turbo-q5_0.bin \
  https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo-q5_0.bin
```

To use another ggml model, set `CLIPPER_WHISPER_MODEL` to its path.

## From fish

`clip` does the same from the shell, without opening Pi. Link it once:

```
ln -s ~/.pi/agent/git/github.com/shpeckman/clipper/fish/functions/clip.fish ~/.config/fish/functions/
```

```
clip                                    # asks for the video and what to find
clip talk.mp4 the part where the demo crashes
clip -c start it two seconds earlier    # goes on with the last conversation
```

On a terminal it offers to follow up or play the clips after each answer; `--once` stops after one. In a script or pipe it never asks, and succeeds only if a clip was saved. `clip --help` lists the options.

Needs `jq`, and [`gum`](https://github.com/charmbracelet/gum) for the prompts. It uses `deepseek/deepseek-flash`, which needs a DeepSeek key in Pi, unless you pass `--model`. It keeps the last ten conversations, frames included, in `~/.cache/clipper/sessions`.

### Local models

Give `--model` the folder of a GGUF model that sees images, or its `.gguf` file with the `mmproj` file beside it:

```
clip -m ~/models/gemma-4-12b talk.mp4 the part where the demo crashes
```

In Pi, load the extension that serves the model, and use `/clip` as usual:

```
CLIPPER_LOCAL_MODEL=~/models/gemma-4-12b pi -e ~/.pi/agent/git/github.com/shpeckman/clipper/pi/extensions/local.ts --model local/gemma-4-12b
```

Frames and transcript then stay on this machine. Needs systemd and `llama-server` from llama.cpp on `PATH`.

- Any model works that llama.cpp supports, sees images and can call tools. Tested with Gemma 4 12B and E2B.
- Accuracy depends on the model. Both cut a spoken phrase exactly, but 12B got none of five scenes in a 10-minute film right, so check the clips.
- The server starts by itself and stays for the next run. After 5 idle minutes it frees the GPU memory. To end it: `systemctl --user stop clipper-llama`.
- One local model runs at a time; naming another replaces it.
- `clip -c` goes on with the same local model.
- When the GPU has too little memory left for whisper, transcription runs on the CPU: about 25 minutes per hour of video instead of 1 or 2.
- The settings suit a 12 GB card. Change them with llama.cpp's own variables, such as `LLAMA_ARG_CTX_SIZE` or `LLAMA_ARG_DEVICE`, and the port (18473) with `CLIPPER_LOCAL_PORT`. Stop the server first, as a running one keeps its settings.

## Tools

| Tool               | Does                                                                                                            |
|--------------------|-----------------------------------------------------------------------------------------------------------------|
| `video_probe`      | Shows duration, tracks, subtitles and chapters                                                                  |
| `video_transcript` | Reads or searches timestamped speech: embedded subtitles, else a subtitle file beside the video, else whisper   |
| `video_frames`     | Shows up to 48 frames of a range, each stamped with its time; `sampling: "scenes"` shows the start of each shot |
| `video_clip`       | Cuts a range into a new file and shows its first and last frame                                                 |

## Clips

- Saved beside the video, named after it and the times, unless you give a name. Existing files are never overwritten.
- `exact` (default) re-encodes and cuts on the exact frame, to `.mp4`, `.mov` or `.mkv`; any other extension becomes `.mp4`. HDR video stays HDR (HEVC).
- `copy` is fast and lossless, but can start or end seconds off.
- `exact` clips hold picture and sound; subtitles are left out.

## Limits

- Frames and transcript text go to the model you use, unless it is a local one. Transcription itself runs on this machine.
- Viewing frames needs a model that takes images.
- Whisper's times are usually within half a second. Models other than the standard sizes (tiny to large-v3-turbo) can be a second or more off.
- Transcripts are cached in `~/.cache/clipper/transcripts`; delete the folder to redo them.
