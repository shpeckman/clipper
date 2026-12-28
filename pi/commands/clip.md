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
3. Refine both ends. An end is found only when you have seen a frame just outside the part and one just inside it. When the part reaches the edge of the range you viewed, view the range beyond that edge. Then view a few seconds around each end until the cut point is clear; `sampling: "scenes"` gives exact shot changes. For speech, use the start and end of the transcript lines as they are; they include a small margin.
4. Cut each part once with `video_clip`. Every clip is a file the user keeps, so never cut drafts to test times, and never transcribe a clip to check it. Use `mode: "exact"` unless the user asks for a fast or lossless cut.
5. Check the first and last frame it shows. If a cut is wrong, cut again with corrected times and say which file is the good one.

If several parts match and the request does not say which, cut the clear matches, up to five, and list the rest with their times. If nothing matches, say so and cut nothing.

Finish with each clip's path, source times and one line on what it shows.
