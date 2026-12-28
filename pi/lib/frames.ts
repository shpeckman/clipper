// Contact sheets: frames of a video tiled into one JPEG, each stamped with its source time.

import type { Media, VideoTrack } from "./probe";
import { ffmpeg, fileUrl } from "./process";
import { seekTo } from "./seek";
import type { Range } from "./time";

export const FRAMES_PER_SHEET = 16;
export const MAX_FRAMES = 48;

// Below pi's 2000x2000 image limit, so stamps are not blurred by a second resize.
const SHEET_WIDTH = 1920;
const SHEET_HEIGHT = 1200;

const SCENE_THRESHOLD = 0.3;

export type Sheet = { times: number[]; jpeg: Buffer };

function requireVideo(media: Media): VideoTrack {
  if (!media.video) throw new Error(`${media.path} has no video track.`);
  return media.video;
}

/** Start of the last frame, the latest time that still shows a picture. */
export function lastFrameTime(media: Media): number {
  const video = requireVideo(media);
  const end = Math.min(
    video.lead + (video.duration ?? media.duration),
    media.duration,
  );
  return Math.max(0, end - 1.5 / video.fps);
}

/** Spreads *count* times over the range, both ends included. */
export function evenTimes({ start, end }: Range, count: number): number[] {
  if (count === 1) return [start];
  return Array.from(
    { length: count },
    (_, i) => start + ((end - start) * i) / (count - 1),
  );
}

/** Picks *count* items spread over the list, keeping order. */
export function thin<T>(items: T[], count: number): T[] {
  if (items.length <= count) return items;
  return evenTimes({ start: 0, end: items.length - 1 }, count).map(
    (i) => items[Math.round(i)]!,
  );
}

/** Grid with the largest cells that fit the sheet; cells are never larger than the source. */
export function gridFor(count: number, { aspect, width, height }: VideoTrack) {
  let best = { columns: 1, width: 0, height: 0 };
  for (let columns = 1; columns <= count; columns++) {
    const rows = Math.ceil(count / columns);
    const fitted = Math.min(
      SHEET_WIDTH / columns,
      (SHEET_HEIGHT / rows) * aspect,
      Math.max(width, height * aspect),
    );
    const even = (value: number) => Math.max(2, Math.floor(value / 2) * 2);
    if (fitted > best.width)
      best = { columns, width: even(fitted), height: even(fitted / aspect) };
  }
  return best;
}

async function renderSheet(
  media: Media,
  times: number[],
  signal?: AbortSignal,
): Promise<Sheet> {
  const video = requireVideo(media);
  const grid = gridFor(times.length, video);
  // One seek per frame: cost follows the number of frames, not the length of the range.
  const seeks = times.map((time) => seekTo(media, time, video.lead));
  const inputs = seeks.flatMap(({ from }) => [
    "-threads",
    "2",
    "-ss",
    from.toFixed(6),
    "-i",
    fileUrl(media.path),
  ]);
  // -ss restarts timestamps at zero, so the stamp adds the seek time back.
  const cells = seeks.map(
    ({ from, skip }, i) =>
      `[${i}:V:0]${skip > 0 ? `trim=start=${skip.toFixed(6)},` : ""}trim=end_frame=1,scale=${grid.width}:${grid.height},setsar=1,format=yuv420p,` +
      `drawtext=font=monospace:text='%{pts\\:hms\\:${from.toFixed(6)}}':x=6:y=6:` +
      `fontsize=${Math.max(14, Math.round(grid.width / 20))}:fontcolor=white:box=1:boxcolor=black@0.75:boxborderw=4,` +
      `setpts=PTS-STARTPTS[c${i}]`,
  );
  const joined = times.map((_, i) => `[c${i}]`).join("");
  const rows = Math.ceil(times.length / grid.columns);
  const graph =
    `${cells.join(";")};${joined}concat=n=${times.length}:v=1:a=0,` +
    `tile=${grid.columns}x${rows}:nb_frames=${times.length}[sheet]`;

  const jpeg = await ffmpeg(
    [
      ...inputs,
      "-filter_complex",
      graph,
      "-map",
      "[sheet]",
      "-frames:v",
      "1",
      "-c:v",
      "mjpeg",
      "-q:v",
      "3",
      "-pix_fmt",
      "yuvj420p",
      "-f",
      "image2pipe",
      "-",
    ],
    { signal },
  );
  if (jpeg.length === 0)
    throw new Error("No frames could be decoded in this range.");
  return { times, jpeg };
}

/** Renders the frames shown at *times*, split over as many sheets as needed. */
export async function contactSheets(
  media: Media,
  times: number[],
  signal?: AbortSignal,
): Promise<Sheet[]> {
  const last = lastFrameTime(media);
  const shown = [...new Set(times.map((time) => Math.min(time, last)))];
  const sheets: Sheet[] = [];
  for (let i = 0; i < shown.length; i += FRAMES_PER_SHEET)
    sheets.push(
      await renderSheet(media, shown.slice(i, i + FRAMES_PER_SHEET), signal),
    );
  return sheets;
}

/** Returns the start of every shot in the range. Decodes the whole range. */
export async function sceneTimes(
  media: Media,
  range: Range,
  signal?: AbortSignal,
): Promise<number[]> {
  const { lead } = requireVideo(media);
  const { from } = seekTo(media, range.start, lead);
  const output = await ffmpeg(
    [
      "-ss",
      from.toFixed(6),
      "-t",
      (range.end - from).toFixed(6),
      "-i",
      fileUrl(media.path),
      "-map",
      "0:V:0",
      "-vf",
      `scale=320:-2,select='gt(scene,${SCENE_THRESHOLD})',metadata=print:file=-`,
      "-f",
      "null",
      "-",
    ],
    { signal },
  );
  const cuts = [...output.toString().matchAll(/pts_time:([\d.]+)/g)].map(
    (match) => from + Number(match[1]),
  );
  return [
    range.start,
    ...cuts.filter((time) => time > range.start && time < range.end),
  ];
}
