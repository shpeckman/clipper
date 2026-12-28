// Times are seconds from the start of the video everywhere inside the package.

const TIME_PATTERN = /^(?:(?:(\d+):)?(\d+):)?(\d+(?:\.\d+)?)$/;

/** Parses `83.5`, `1:23.5` or `0:01:23.5`. */
export function parseTime(text: string): number {
  const match = TIME_PATTERN.exec(text.trim());
  if (!match)
    throw new Error(
      `Invalid time "${text}". Use seconds (83.5) or H:MM:SS.mmm (0:01:23.500).`,
    );
  const [, hours = "0", minutes = "0", seconds] = match;
  return Number(hours) * 3600 + Number(minutes) * 60 + Number(seconds);
}

/** Formats as `H:MM:SS.mmm`. */
export function formatTime(seconds: number): string {
  const total = Math.round(seconds * 1000);
  const pad = (value: number, width: number) =>
    String(value).padStart(width, "0");
  const minutes = Math.floor(total / 60_000);
  return (
    `${Math.floor(minutes / 60)}:${pad(minutes % 60, 2)}:` +
    `${pad(Math.floor(total / 1000) % 60, 2)}.${pad(total % 1000, 3)}`
  );
}

export type Range = { start: number; end: number };

/** Small models copy `0:01:08.187` as `08.187`; in a video over a minute long that is another place. */
function checkMinutes(text: string | undefined, duration: number): void {
  if (duration > 60 && text !== undefined && /^\s*0\d(\.|\s*$)/.test(text))
    throw new Error(
      `Unclear time "${text}": are the hours and minutes missing? Use H:MM:SS.mmm (0:01:08.187).`,
    );
}

/** Turns optional tool arguments into a range inside the video. */
export function resolveRange(
  start: string | undefined,
  end: string | undefined,
  duration: number,
): Range {
  checkMinutes(start, duration);
  checkMinutes(end, duration);
  const range = {
    start: start === undefined ? 0 : parseTime(start),
    end: Math.min(end === undefined ? duration : parseTime(end), duration),
  };
  if (range.start >= duration)
    throw new Error(
      `Start ${formatTime(range.start)} is past the end of the file (${formatTime(duration)}).`,
    );
  if (range.start >= range.end)
    throw new Error(
      `Start ${formatTime(range.start)} must be before end ${formatTime(range.end)}.`,
    );
  return range;
}
