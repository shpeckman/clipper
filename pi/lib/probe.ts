import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

import { fileUrl, run } from "./process";
import { formatTime } from "./time";

// `lead`: seconds from the file's start to the track's, where ffmpeg leaves it out when it reads the
// track alone. It does so for the unindexed formats only.

export type VideoTrack = {
  codec: string;
  width: number;
  height: number;
  /** Width divided by height as shown, after rotation and pixel aspect. */
  aspect: number;
  fps: number;
  duration?: number;
  hdr: boolean;
  lead: number;
};

export type AudioTrack = {
  codec: string;
  channels: number;
  language?: string;
  lead: number;
};

export type SubtitleTrack = {
  /** Position among the file's subtitle streams, as in ffmpeg's `0:s:N`. */
  index: number;
  codec: string;
  language?: string;
  isDefault: boolean;
};

export type Media = {
  path: string;
  /** False for formats without a keyframe index, where ffmpeg's seek can land after the target. */
  seeksExactly: boolean;
  duration: number;
  video?: VideoTrack;
  audio: AudioTrack[];
  subtitles: SubtitleTrack[];
  chapters: { start: number; end: number; title: string }[];
};

const UNINDEXED_FORMATS = new Set(["mpegts", "mpeg"]);
const HDR_TRANSFERS = new Set(["smpte2084", "arib-std-b67"]);

/** Resolves a path as typed by a user or model: `~`, a leading `@`, or relative to *cwd*. */
export function resolvePath(path: string, cwd: string): string {
  const plain = path.replace(/^@/, "");
  return plain === "~" || plain.startsWith("~/")
    ? join(homedir(), plain.slice(1))
    : resolve(cwd, plain);
}

function ratio(
  text: string | undefined,
  separator: string,
): number | undefined {
  const [top, bottom] = (text ?? "").split(separator).map(Number);
  return top && bottom ? top / bottom : undefined;
}

function videoTrack(stream: any, lead: number): VideoTrack {
  const rotation = Number(
    stream.side_data_list?.find((data: any) => data.rotation !== undefined)
      ?.rotation ?? 0,
  );
  const shape =
    (stream.width / stream.height) *
    (ratio(stream.sample_aspect_ratio, ":") ?? 1);
  return {
    codec: stream.codec_name,
    width: stream.width,
    height: stream.height,
    aspect: Math.abs(rotation) % 180 === 90 ? 1 / shape : shape,
    fps:
      ratio(stream.avg_frame_rate, "/") ??
      ratio(stream.r_frame_rate, "/") ??
      25,
    duration: Number(stream.duration) || undefined,
    hdr: HDR_TRANSFERS.has(stream.color_transfer),
    lead,
  };
}

export async function probe(
  path: string,
  signal?: AbortSignal,
): Promise<Media> {
  const info = await stat(path).catch(() => undefined);
  if (!info?.isFile()) throw new Error(`No such file: ${path}`);

  const output = await run(
    "ffprobe",
    [
      "-v",
      "error",
      "-of",
      "json",
      "-show_format",
      "-show_streams",
      "-show_chapters",
      "-i",
      fileUrl(path),
    ],
    { signal },
  );
  const { format, streams = [], chapters = [] } = JSON.parse(output.toString());
  const ofType = (type: string) =>
    streams.filter((stream: any) => stream.codec_type === type);
  // Cover art is a video stream too.
  const video = ofType("video").find(
    (stream: any) => !stream.disposition?.attached_pic,
  );
  const duration = Number(format.duration) || Number(video?.duration);
  if (!duration)
    throw new Error(
      `${path} has no known duration; it is not a playable video file.`,
    );

  const seeksExactly = !UNINDEXED_FORMATS.has(format.format_name);
  const lead = (stream: any) =>
    seeksExactly
      ? 0
      : Math.max(0, Number(stream.start_time) - Number(format.start_time)) || 0;

  return {
    path,
    seeksExactly,
    duration,
    video: video && videoTrack(video, lead(video)),
    audio: ofType("audio").map((stream: any) => ({
      codec: stream.codec_name,
      channels: stream.channels,
      language: stream.tags?.language,
      lead: lead(stream),
    })),
    subtitles: ofType("subtitle").map((stream: any, index: number) => ({
      index,
      codec: stream.codec_name,
      language: stream.tags?.language,
      isDefault: stream.disposition?.default === 1,
    })),
    chapters: chapters.map((chapter: any) => ({
      start: Number(chapter.start_time),
      end: Number(chapter.end_time),
      title: chapter.tags?.title ?? "untitled",
    })),
  };
}

export function describe(media: Media): string {
  const { video } = media;
  const language = (track: { language?: string }) =>
    track.language ? ` [${track.language}]` : "";
  return [
    `File: ${media.path}`,
    `Duration: ${formatTime(media.duration)} (${media.duration.toFixed(3)} s)`,
    video
      ? `Video: ${video.codec} ${video.width}x${video.height}, ${video.fps.toFixed(3)} fps${video.hdr ? ", HDR" : ""}`
      : "Video: none",
    ...media.audio.map(
      (track) =>
        `Audio: ${track.codec}, ${track.channels} channels${language(track)}`,
    ),
    ...media.subtitles.map(
      (track) => `Subtitles: ${track.codec}${language(track)}`,
    ),
    ...media.chapters.map(
      ({ start, end, title }) =>
        `Chapter: [${formatTime(start)} - ${formatTime(end)}] ${title}`,
    ),
  ].join("\n");
}
