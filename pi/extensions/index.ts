// Pi extension: tools to probe, search, view and cut local videos.

import type {
  ExtensionAPI,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

import { cutClip } from "../lib/clip";
import {
  contactSheets,
  evenTimes,
  lastFrameTime,
  MAX_FRAMES,
  sceneTimes,
  type Sheet,
  thin,
} from "../lib/frames";
import { describe, probe, resolvePath } from "../lib/probe";
import { formatTime, resolveRange } from "../lib/time";
import { formatCue, search, transcript } from "../lib/transcript";

const MAX_TRANSCRIPT_CHARS = 24_000;

const path = Type.String({ description: "Local video file" });
const time = (description: string) =>
  Type.String({
    description: `${description}, as seconds ("83.5") or "H:MM:SS.mmm"`,
  });
const start = Type.Optional(time("Range start; default: start of the video"));
const end = Type.Optional(time("Range end; default: end of the video"));

/** A plain `enum`, which every provider accepts; a union of literals is not. */
const choice = <const T extends string>(
  values: readonly T[],
  description: string,
) =>
  Type.Optional(Type.Unsafe<T>({ type: "string", enum: values, description }));

const text = (value: string) => ({ type: "text" as const, text: value });
const image = ({ jpeg }: Sheet) => ({
  type: "image" as const,
  data: jpeg.toString("base64"),
  mimeType: "image/jpeg",
});
const result = (
  ...content: (ReturnType<typeof text> | ReturnType<typeof image>)[]
) => ({
  content,
  details: undefined,
});

const seesImages = (ctx: ExtensionContext) =>
  ctx.model?.input.includes("image") ?? false;

/** Keeps whole lines up to the output limit and says where to go on. */
function limitLines(lines: { start: number; line: string }[]): string {
  let size = 0;
  const cut = lines.findIndex(
    ({ line }) => (size += line.length + 1) > MAX_TRANSCRIPT_CHARS,
  );
  if (cut < 0) return lines.map(({ line }) => line).join("\n");
  const shown = lines.slice(0, Math.max(1, cut));
  const next = lines[shown.length];
  return [
    ...shown.map(({ line }) => line),
    ...(next
      ? [`(cut off; continue with start="${formatTime(next.start)}")`]
      : []),
  ].join("\n");
}

export default function clipper(pi: ExtensionAPI) {
  pi.registerTool({
    name: "video_probe",
    label: "Video probe",
    description: "Returns a video's duration, tracks, subtitles and chapters.",
    promptSnippet: "Show a video's duration, tracks, subtitles and chapters",
    parameters: Type.Object({ path }),
    annotations: { readOnlyHint: true, openWorldHint: false },
    async execute(_id, params, signal, _onUpdate, ctx) {
      return result(
        text(describe(await probe(resolvePath(params.path, ctx.cwd), signal))),
      );
    },
  });

  pi.registerTool({
    name: "video_transcript",
    label: "Video transcript",
    description:
      "Returns timestamped speech from a video, from its subtitles or else local whisper. With query, returns " +
      "only places where all its words occur close together; matching is literal, so read the transcript " +
      "without query to find paraphrased content. The first call on a file can take minutes.",
    promptSnippet: "Read or search a video's timestamped speech",
    parameters: Type.Object({
      path,
      query: Type.Optional(Type.String({ description: "Words to find" })),
      start,
      end,
      source: choice(
        ["auto", "subtitles", "whisper"],
        "Default auto: subtitles when present, else whisper",
      ),
    }),
    // Parallel calls on a new file would each run whisper.
    executionMode: "sequential",
    annotations: { readOnlyHint: true, openWorldHint: false },
    async execute(_id, params, signal, onUpdate, ctx) {
      const media = await probe(resolvePath(params.path, ctx.cwd), signal);
      const range = resolveRange(params.start, params.end, media.duration);
      const { source, cues } = await transcript(media, {
        source: params.source ?? "auto",
        signal,
        onProgress: (progress) => onUpdate?.(result(text(progress))),
      });
      const inRange = cues.filter(
        (cue) => cue.end > range.start && cue.start < range.end,
      );
      const groups =
        params.query === undefined ? [inRange] : search(inRange, params.query);
      const lines = groups.flatMap((group, i) => [
        ...(i > 0 ? [{ start: group[0]!.start, line: "--" }] : []),
        ...group.map((cue) => ({ start: cue.start, line: formatCue(cue) })),
      ]);
      const summary =
        params.query === undefined
          ? `${inRange.length} lines`
          : `${groups.length} matches`;
      return result(
        text(`Source: ${source}. ${summary}.\n${limitLines(lines)}`),
      );
    },
  });

  pi.registerTool({
    name: "video_frames",
    label: "Video frames",
    description:
      "Shows frames of a video range as contact sheets, each frame stamped with its time in the video. " +
      `sampling "even" spreads count frames over the range, both ends included, and is fast on any length. ` +
      `sampling "scenes" shows the first frame of each shot, which gives exact cut points, but decodes the whole range.`,
    promptSnippet: "View timestamped frames of a video range",
    parameters: Type.Object({
      path,
      start,
      end,
      count: Type.Optional(
        Type.Integer({
          minimum: 1,
          maximum: MAX_FRAMES,
          description:
            "Most frames to show, 16 per sheet; default 16. Fewer frames are shown larger.",
        }),
      ),
      sampling: choice(["even", "scenes"], "Default even"),
    }),
    annotations: { readOnlyHint: true, openWorldHint: false },
    async execute(_id, params, signal, onUpdate, ctx) {
      if (!seesImages(ctx))
        throw new Error(
          `The model ${ctx.model?.id ?? "in use"} takes no images. Ask the user to pick one that does with /model.`,
        );
      const media = await probe(resolvePath(params.path, ctx.cwd), signal);
      const range = resolveRange(params.start, params.end, media.duration);
      const count = params.count ?? 16;

      let times: number[];
      let note: string;
      if (params.sampling === "scenes") {
        onUpdate?.(result(text("Finding scene changes")));
        const scenes = await sceneTimes(media, range, signal);
        times = thin(scenes, count);
        note = `${scenes.length} shots, showing ${times.length}`;
      } else {
        times = evenTimes(
          {
            ...range,
            end: Math.max(
              range.start,
              Math.min(range.end, lastFrameTime(media)),
            ),
          },
          count,
        );
        note = `${count} frames requested`;
      }

      const sheets = await contactSheets(media, times, signal);
      return result(
        text(
          `${formatTime(range.start)} - ${formatTime(range.end)}: ${note}. Read left to right, top to bottom.`,
        ),
        ...sheets.flatMap((sheet) => [
          text(sheet.times.map(formatTime).join(", ")),
          image(sheet),
        ]),
      );
    },
  });

  pi.registerTool({
    name: "video_clip",
    label: "Video clip",
    description:
      "Cuts a range of a video into a new file and shows the clip's first and last frame. The source is never " +
      "changed and existing files are never overwritten. The frame at end is not included.",
    promptSnippet: "Cut a range of a video into a new file",
    promptGuidelines: [
      "Before video_clip, confirm both cut points with video_frames or video_transcript; do not guess times.",
    ],
    parameters: Type.Object({
      path,
      start: time("Clip start"),
      end: time("Clip end"),
      mode: choice(
        ["exact", "copy"],
        "exact (default) re-encodes and cuts on the exact frame; copy is fast and lossless but can start or end seconds off",
      ),
      output: Type.Optional(
        Type.String({
          description:
            "New file; default: beside the video, named after it and the times. Exact clips are .mp4, .mov or .mkv; other extensions become .mp4",
        }),
      ),
    }),
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      openWorldHint: false,
    },
    async execute(_id, params, signal, onUpdate, ctx) {
      const media = await probe(resolvePath(params.path, ctx.cwd), signal);
      const range = resolveRange(params.start, params.end, media.duration);
      onUpdate?.(result(text("Cutting")));
      const output = await cutClip(
        media,
        range,
        params.mode ?? "exact",
        params.output === undefined
          ? undefined
          : resolvePath(params.output, ctx.cwd),
        signal,
      );
      const clip = await probe(output, signal);
      const summary = text(
        `Saved ${output}\nSource range: ${formatTime(range.start)} - ${formatTime(range.end)}, ` +
          `${(range.end - range.start).toFixed(3)} s. Clip duration: ${clip.duration.toFixed(3)} s.`,
      );
      if (!clip.video || !seesImages(ctx)) return result(summary);
      const sheets = await contactSheets(
        clip,
        [0, lastFrameTime(clip)],
        signal,
      );
      return result(
        summary,
        text("First and last frame, stamped with clip time:"),
        ...sheets.map(image),
      );
    },
  });
}
