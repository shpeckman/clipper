---
description: Find parts of a video and save them as clips
argument-hint: "<video> <what to find>"
---
Find parts of a video and save each one as a clip.

Request: $ARGUMENTS

1. Run `video_probe` on the file.
2. Locate candidates:
   - Speech or a topic: `video_transcript` with a query. When nothing fits, read the transcript without a query and judge by meaning.
   - Something visible: `video_frames` over the whole video, then over smaller ranges. On videos over 30 minutes, narrow down with chapters or transcript first when they can help.
3. Refine both ends. View `video_frames` over a few seconds around each end until the cut point is clear; `sampling: "scenes"` gives exact shot changes. For speech, start just before the first word and end just after the last.
4. Cut each part with `video_clip`. Use `mode: "exact"` unless the user asks for a fast or lossless cut.
5. Check the first and last frame it shows. If a cut is wrong, cut again with corrected times and say which file is the good one.

If several parts match and the request does not say which, cut the clear matches, up to five, and list the rest with their times. If nothing matches, say so and cut nothing.

Finish with each clip's path, source times and one line on what it shows.
