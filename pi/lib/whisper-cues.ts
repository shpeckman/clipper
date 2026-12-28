// Turns whisper.cpp's full JSON output into cues that start and end where speech does.

import type { Range } from "./time";

export type Cue = Range & { text: string };

type Token = { text: string; offsets: { to: number }; t_dtw: number };
export type WhisperSegment = { text: string; tokens: Token[] };

/** Text with the times of its first and last word. */
type Piece = { text: string; first: number; last: number };

// A word's time lies inside the word. These reach its edges; a pause has room for both.
const START_PAD_SECONDS = 0.5;
const END_PAD_SECONDS = 0.4;
const PAUSE_SECONDS = START_PAD_SECONDS + END_PAD_SECONDS;

const MAX_CUE_CHARS = 80;
const SENTENCE_END = /[.?!。？！]["'”’)]*\s*$/u;
// Where a line may break: at a space, or anywhere in scripts written without spaces.
const WORD_START =
  /^[\s\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u;

const DTW_PRESETS = new Set([
  "tiny",
  "tiny.en",
  "base",
  "base.en",
  "small",
  "small.en",
  "medium",
  "medium.en",
  "large.v1",
  "large.v2",
  "large.v3",
  "large.v3.turbo",
]);

/** Returns whisper.cpp's name for the alignment data of a model file such as `ggml-large-v3-turbo-q5_0.bin`. */
export function dtwPreset(modelFile: string): string | undefined {
  const name = modelFile
    .replace(/^ggml-/, "")
    .replace(/\.bin$/, "")
    .replace(/-q\d\w*$/, "")
    .replaceAll("-", ".");
  return DTW_PRESETS.has(name) ? name : undefined;
}

function tokenTime({ t_dtw, offsets }: Token): number {
  return t_dtw >= 0 ? t_dtw / 100 : offsets.to / 1000;
}

function pieces({ text, tokens }: WhisperSegment): Piece[] {
  const spoken = tokens.filter(
    (token) => token.text && !token.text.startsWith("[_"),
  );
  if (spoken.length === 0) return [];
  // A character split over two tokens is unreadable in both, but whole in the segment's text.
  if (spoken.some((token) => token.text.includes("\uFFFD")))
    return [
      { text, first: tokenTime(spoken[0]!), last: tokenTime(spoken.at(-1)!) },
    ];

  const result: Piece[] = [];
  for (const token of spoken) {
    const time = tokenTime(token);
    const previous = result.at(-1);
    // Punctuation has a time too, often inside the pause after the word.
    if (previous && !/[\p{L}\p{N}]/u.test(token.text))
      previous.text += token.text;
    else if (previous && !WORD_START.test(token.text)) {
      previous.text += token.text;
      previous.last = time;
    } else result.push({ text: token.text, first: time, last: time });
  }
  return result;
}

export function whisperCues(segments: WhisperSegment[]): Cue[] {
  const cues: Cue[] = [];
  let line: Piece[] = [];
  let start = 0;
  let size = 0;

  const close = (end: number) => {
    const text = line
      .map((piece) => piece.text)
      .join("")
      .trim();
    if (text) cues.push({ start, end: Math.max(end, start), text });
    line = [];
    size = 0;
  };

  for (const piece of segments.flatMap(pieces)) {
    const previous = line.at(-1);
    const pause =
      previous !== undefined && piece.first - previous.last >= PAUSE_SECONDS;
    if (
      previous &&
      (pause ||
        SENTENCE_END.test(previous.text) ||
        size + piece.text.length > MAX_CUE_CHARS)
    )
      close(
        pause
          ? previous.last + END_PAD_SECONDS
          : Math.min(piece.first, previous.last + END_PAD_SECONDS),
      );
    if (line.length === 0)
      start = Math.max(cues.at(-1)?.end ?? 0, piece.first - START_PAD_SECONDS);
    line.push(piece);
    size += piece.text.length;
  }
  const last = line.at(-1);
  if (last) close(last.last + END_PAD_SECONDS);
  return cues;
}
