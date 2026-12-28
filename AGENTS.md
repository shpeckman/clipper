# clipper: notes for agents

- Pi extension in `pi/extensions/index.ts` (tool definitions and output text), logic in `pi/lib`, `/clip` prompt in `pi/commands/clip.md`.
- `fish/functions/clip.fish` runs Pi headless with only this package. It reads clip paths from the first line of `video_clip`'s result (`Saved PATH`), so change both together. Pi must stay a direct part of the pipeline: inside a `begin` block fish holds back its output and Ctrl-C does not stop it.
- Local models: `clip` passes `local/<path>` as the model and that path in `CLIPPER_LOCAL_MODEL`, and loads `pi/extensions/local.ts`, which `package.json` must not list. The path is the model ID so that `clip -c` can read it back from the conversation. If the server fails, the extension must throw: Pi then exits instead of using a cloud model.
- Tests: `bun test pi/tests`. They need ffmpeg with libx264 and libx265, not whisper or Pi. `pi/lib` must not import Pi packages, which do not resolve outside Pi.
- Every time is in seconds from the start of the file (the container, not the video track). All reads go through `seekTo` in `pi/lib/seek.ts`.
- ffmpeg traps the code works around, each with a test:
  - MPEG-TS and MPEG-PS have no keyframe index, so an input `-ss` can land after the target: open earlier and discard.
  - For those formats ffmpeg counts from the start of the tracks it reads, not of the file: `lead` in `pi/lib/probe.ts`.
  - `-t` counts from the first frame kept, not from the start time: end exact clips with `trim=end=` and `atrim=end=`.
- Times reach the model in milliseconds and come back that way, up to half a millisecond after the frame they name. `ROUNDING_SECONDS` in `pi/lib/seek.ts` makes up for it; test new timing code at 30 fps, as 25 fps frame times are whole milliseconds.
- Whisper: `-ml` and the default `offsets` put words up to seconds away from where they are spoken (on a real speech 125 of 399 fell in silence, against 8 with `-dtw`). `pi/lib/whisper-cues.ts` builds cues from `t_dtw`.
