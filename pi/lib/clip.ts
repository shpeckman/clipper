import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { copyFile, mkdir, rm, stat } from "node:fs/promises";
import { basename, dirname, extname, join } from "node:path";

import type { Media } from "./probe";
import { ffmpeg, fileUrl } from "./process";
import { ROUNDING_SECONDS, seekTo } from "./seek";
import { formatTime, type Range } from "./time";

export type ClipMode = "exact" | "copy";

const VIDEO_ENCODERS = {
  sdr: [
    "-c:v",
    "libx264",
    "-preset",
    "fast",
    "-crf",
    "18",
    "-pix_fmt",
    "yuv420p",
  ],
  hdr: [
    "-c:v",
    "libx265",
    "-preset",
    "fast",
    "-crf",
    "20",
    "-pix_fmt",
    "yuv420p10le",
    "-tag:v",
    "hvc1",
    "-x265-params",
    "log-level=error",
  ],
};

// Containers that hold the encoders' output, with their muxer options.
const EXACT_CONTAINERS: Record<string, string[]> = {
  ".mp4": ["-movflags", "+faststart"],
  ".mov": ["-movflags", "+faststart"],
  ".mkv": [],
};

/** *end* is where the clip stops, in seconds from where the input is opened. */
type Plan = {
  extension: string;
  args: (extension: string, end: string) => string[];
};

const PLANS: Record<ClipMode, (media: Media) => Plan> = {
  exact: ({ video, audio }) => ({
    extension: ".mp4",
    args: (extension, end) => [
      "-map",
      "0:V:0?",
      "-map",
      "0:a?",
      // Trimmed by filters: "-t" counts from the first frame kept, which can lie after the start.
      // 4:2:0 needs even dimensions.
      ...(video
        ? [
            "-vf",
            `trim=end=${end},scale=trunc(iw/2)*2:trunc(ih/2)*2`,
            ...VIDEO_ENCODERS[video.hdr ? "hdr" : "sdr"],
          ]
        : []),
      ...(audio.length > 0 ? ["-af", `atrim=end=${end}`] : []),
      "-c:a",
      "aac",
      "-b:a",
      "192k",
      ...EXACT_CONTAINERS[extension]!,
    ],
  }),
  copy: ({ path }) => ({
    extension: extname(path),
    args: (_extension, end) => [
      "-t",
      end,
      "-map",
      "0:V:0?",
      "-map",
      "0:a?",
      "-map",
      "0:s?",
      "-c",
      "copy",
      "-avoid_negative_ts",
      "make_zero",
    ],
  }),
};

function defaultOutput(
  path: string,
  { start, end }: Range,
  extension: string,
): string {
  const stamp = (time: number) => formatTime(time).replaceAll(":", "-");
  const stem = basename(path, extname(path));
  return join(
    dirname(path),
    `${stem}_${stamp(start)}_${stamp(end)}${extension}`,
  );
}

/** Names the file `.mp4` when exact clips cannot be written under its own extension. */
function exactOutput(path: string): string {
  const extension = extname(path);
  if (extension.toLowerCase() in EXACT_CONTAINERS) return path;
  // Anything else after a dot, as in "take 5.30", belongs to the name.
  const isExtension = /^\.[a-z][a-z0-9]{1,3}$/i.test(extension);
  return `${isExtension ? path.slice(0, -extension.length) : path}.mp4`;
}

/**
 * Cuts the range into a new file and returns its path, which ends in `.mp4` when an exact clip
 * was asked for under an extension it cannot have. Never overwrites a file.
 */
export async function cutClip(
  media: Media,
  range: Range,
  mode: ClipMode,
  requestedOutput?: string,
  signal?: AbortSignal,
): Promise<string> {
  const plan = PLANS[mode](media);
  const exact = mode === "exact";
  const wanted =
    requestedOutput ?? defaultOutput(media.path, range, plan.extension);
  const output = exact ? exactOutput(wanted) : wanted;
  const extension = extname(output).toLowerCase();
  if (await stat(output).catch(() => undefined))
    throw new Error(`File already exists: ${output}`);

  // Copied streams can only start at a keyframe, so discarding decoded frames is for exact clips.
  const { from, skip } = exact
    ? seekTo(media, range.start, 0)
    : { from: range.start, skip: 0 };
  // Both ends shift alike, so the frame named by the end stays out.
  const end = range.end - (exact ? ROUNDING_SECONDS : 0) - from;
  const args = plan.args(extension, end.toFixed(6));
  await mkdir(dirname(output), { recursive: true });
  const partial = join(dirname(output), `.clipper-${randomUUID()}${extension}`);
  try {
    await ffmpeg(
      [
        "-ss",
        from.toFixed(6),
        "-i",
        fileUrl(media.path),
        ...(skip > 0 ? ["-ss", skip.toFixed(6)] : []),
        ...args,
        fileUrl(partial),
      ],
      { signal },
    );
    // COPYFILE_EXCL fails when the name was taken meanwhile; FICLONE makes it free where supported.
    await copyFile(
      partial,
      output,
      constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE,
    );
  } finally {
    await rm(partial, { force: true });
  }
  return output;
}
