// Frame-exact seeking for every format.

import type { Media } from "./probe";

// Longer than the keyframe distance of broadcast and streaming MPEG-TS.
const PREROLL_SECONDS = 15;

// Keeps the wanted frame when its timestamp was rounded to just below its time.
const ROUNDING_SECONDS = 0.0005;

export type Seek = {
  /** Where the input is opened; decoded timestamps count from here. */
  from: number;
  /** Seconds to decode and discard to reach the wanted time. */
  skip: number;
};

/**
 * Plans how to reach *time*: directly, or from earlier when the format has no keyframe index.
 * *lead* is that of the track when it is read alone, else 0.
 */
export function seekTo(media: Media, time: number, lead: number): Seek {
  if (media.seeksExactly) return { from: time, skip: 0 };
  const from = Math.max(lead, time - PREROLL_SECONDS);
  return { from, skip: Math.max(0, time - from - ROUNDING_SECONDS) };
}
