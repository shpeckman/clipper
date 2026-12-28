// Frame-exact seeking for every format.

import type { Media } from "./probe";

// Longer than the keyframe distance of broadcast and streaming MPEG-TS.
const PREROLL_SECONDS = 15;

// Times are shown and passed back in milliseconds, so one can lie just after the frame it names.
// Aiming this much earlier keeps that frame. Far below the length of a frame.
export const ROUNDING_SECONDS = 0.001;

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
  const target = Math.max(0, time - ROUNDING_SECONDS);
  if (media.seeksExactly) return { from: target, skip: 0 };
  const from = Math.max(lead, target - PREROLL_SECONDS);
  return { from, skip: Math.max(0, target - from) };
}
