// Timestamped speech: embedded subtitles, else a subtitle file beside the video, else whisper.cpp.
// Results are cached per file version, as extraction reads the whole file.

import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { availableParallelism, homedir, tmpdir } from "node:os";
import { basename, dirname, extname, join } from "node:path";

import type { Media } from "./probe";
import { ffmpeg, fileUrl, run } from "./process";
import { formatTime, parseTime } from "./time";
import { type Cue, dtwPreset, whisperCues } from "./whisper-cues";

export type Transcript = { source: string; cues: Cue[] };
export type TranscriptSource = "auto" | "subtitles" | "whisper";

export type TranscriptOptions = {
  source: TranscriptSource;
  signal?: AbortSignal;
  onProgress?: (text: string) => void;
};

// Bitmap subtitles (PGS, VobSub) hold no text.
const TEXT_CODECS = new Set([
  "subrip",
  "ass",
  "ssa",
  "webvtt",
  "mov_text",
  "text",
]);
const SUBTITLE_EXTENSIONS = new Set([".srt", ".vtt", ".ass", ".ssa"]);

const CACHE_DIR = join(
  process.env.XDG_CACHE_HOME || join(homedir(), ".cache"),
  "clipper",
);
const DEFAULT_MODEL = join(CACHE_DIR, "models", "ggml-large-v3-turbo-q5_0.bin");
// Whisper gains nothing from the second thread of a core.
const CPU_THREADS = Math.max(1, Math.floor(availableParallelism() / 2));
const MODEL_URL =
  "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo-q5_0.bin";

// Longest stretch of speech in which all words of a query count as one match.
const MATCH_SECONDS = 15;

type Extractor = {
  /** Shown to the model, and part of the cache key. */
  name: string;
  /** Files whose change makes a cached transcript stale. */
  dependsOn: string[];
  extract: (options: TranscriptOptions) => Promise<Cue[]>;
};

export function parseWebVtt(text: string): Cue[] {
  return text
    .replace(/\r\n?/g, "\n")
    .split(/\n{2,}/)
    .flatMap((block) => {
      const lines = block.split("\n");
      const timing = lines.findIndex((line) => line.includes("-->"));
      if (timing < 0) return [];
      const [start, end] = lines[timing]!.split("-->").map(
        (part) => part.trim().split(/\s+/)[0]!,
      );
      const content = lines
        .slice(timing + 1)
        .join(" ")
        .replace(/<[^>]*>/g, "")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&amp;/g, "&")
        .replace(/\s+/g, " ")
        .trim();
      return content
        ? [{ start: parseTime(start!), end: parseTime(end!), text: content }]
        : [];
    });
}

async function readSubtitles(
  path: string,
  stream: number,
  signal?: AbortSignal,
): Promise<Cue[]> {
  const vtt = await ffmpeg(
    ["-i", fileUrl(path), "-map", `0:s:${stream}`, "-f", "webvtt", "-"],
    { signal },
  );
  return parseWebVtt(vtt.toString());
}

async function subtitleExtractor(media: Media): Promise<Extractor | undefined> {
  const tracks = media.subtitles.filter((track) =>
    TEXT_CODECS.has(track.codec),
  );
  const track = tracks.find((candidate) => candidate.isDefault) ?? tracks[0];
  if (track)
    return {
      name: `embedded subtitles #${track.index}${track.language ? ` [${track.language}]` : ""}`,
      dependsOn: [media.path],
      extract: ({ signal }) => readSubtitles(media.path, track.index, signal),
    };

  const folder = dirname(media.path);
  const stem = `${basename(media.path, extname(media.path))}.`;
  const sidecar = (await readdir(folder))
    .filter(
      (name) =>
        name.startsWith(stem) &&
        SUBTITLE_EXTENSIONS.has(extname(name).toLowerCase()),
    )
    .sort((a, b) => a.length - b.length)[0];
  if (!sidecar) return undefined;
  const path = join(folder, sidecar);
  return {
    name: `subtitle file ${sidecar}`,
    dependsOn: [path],
    extract: ({ signal }) => readSubtitles(path, 0, signal),
  };
}

async function transcribe(
  media: Media,
  model: string,
  { signal, onProgress }: TranscriptOptions,
): Promise<Cue[]> {
  const folder = await mkdtemp(join(tmpdir(), "clipper-"));
  try {
    const audio = join(folder, "audio.wav");
    const result = join(folder, "result");
    onProgress?.("Extracting audio");
    // first_pts=0 pads audio that starts after the picture; WAV would drop that gap.
    await ffmpeg(
      [
        "-i",
        fileUrl(media.path),
        "-map",
        "0:a:0",
        "-af",
        "aresample=async=1:first_pts=0",
        "-ac",
        "1",
        "-ar",
        "16000",
        "-c:a",
        "pcm_s16le",
        audio,
      ],
      { signal },
    );
    // Default word times are often a second off. Alignment (DTW) fixes that, without flash attention.
    const preset = dtwPreset(basename(model));
    const whisper = (step: string, extra: string[]) => {
      onProgress?.(step);
      return run(
        "whisper-cli",
        [
          "-m",
          model,
          "-f",
          audio,
          "-l",
          "auto",
          ...(preset ? ["-dtw", preset, "-nfa"] : []),
          "-ojf",
          "-of",
          result,
          "-pp",
          ...extra,
        ],
        {
          signal,
          onStderr: (text) => {
            const percent = /progress\s*=\s*(\d+)%/.exec(text)?.[1];
            if (percent) onProgress?.(`${step} ${percent}%`);
          },
        },
      );
    };
    // Whisper aborts when the GPU has too little free memory, as beside a local language model.
    await whisper("Transcribing", []).catch((error) => {
      if (signal?.aborted) throw error;
      return whisper("Transcribing on the CPU", [
        "-ng",
        "-t",
        String(CPU_THREADS),
      ]);
    });
    const { transcription } = JSON.parse(
      await readFile(`${result}.json`, "utf8"),
    );
    return whisperCues(transcription);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

async function whisperExtractor(media: Media): Promise<Extractor> {
  const audio = media.audio[0];
  if (!audio)
    throw new Error(`${media.path} has no audio track to transcribe.`);
  const model = process.env.CLIPPER_WHISPER_MODEL || DEFAULT_MODEL;
  if (!(await stat(model).catch(() => undefined)))
    throw new Error(
      `Whisper model missing: ${model}\nAsk the user before downloading it (574 MB):\n` +
        `mkdir -p '${dirname(model)}' && curl -fL -o '${model}' ${MODEL_URL}\n` +
        "Or set CLIPPER_WHISPER_MODEL to another ggml model.",
    );
  return {
    name: `whisper ${basename(model)}, ${dtwPreset(basename(model)) ? "word" : "rough"} times`,
    dependsOn: [media.path],
    extract: async (options) =>
      (await transcribe(media, model, options)).map((cue) => ({
        ...cue,
        start: cue.start + audio.lead,
        end: cue.end + audio.lead,
      })),
  };
}

async function cachePath({ name, dependsOn }: Extractor): Promise<string> {
  const versions = await Promise.all(
    dependsOn.map(async (path) => {
      const { size, mtimeMs } = await stat(path);
      return [path, size, mtimeMs];
    }),
  );
  const key = createHash("sha256")
    .update(JSON.stringify([name, versions]))
    .digest("hex");
  return join(CACHE_DIR, "transcripts", `${key}.json`);
}

export async function transcript(
  media: Media,
  options: TranscriptOptions,
): Promise<Transcript> {
  const subtitles =
    options.source === "whisper" ? undefined : await subtitleExtractor(media);
  if (!subtitles && options.source === "subtitles")
    throw new Error(
      `${media.path} has no text subtitles, embedded or beside it.`,
    );
  const extractor = subtitles ?? (await whisperExtractor(media));

  const cached = await cachePath(extractor);
  const known = await readFile(cached, "utf8").catch(() => undefined);
  if (known) return JSON.parse(known);

  const found = {
    source: extractor.name,
    cues: await extractor.extract(options),
  };
  await mkdir(dirname(cached), { recursive: true });
  // Renamed into place, so an interrupted write never leaves a broken entry.
  const partial = `${cached}.${process.pid}`;
  await writeFile(partial, JSON.stringify(found));
  await rename(partial, cached);
  return found;
}

function words(text: string): string[] {
  return (
    text
      .toLowerCase()
      .normalize("NFKC")
      .replace(/['’]/g, "")
      .match(/[\p{L}\p{N}]+/gu) ?? []
  );
}

/** Returns groups of cues around each place where all words of *query* are spoken close together. */
export function search(cues: Cue[], query: string): Cue[][] {
  const wanted = [...new Set(words(query))];
  if (wanted.length === 0) throw new Error("The query holds no words.");
  const spoken = cues.map((cue) => new Set(words(cue.text)));

  // Last cue of the shortest match that starts at cue *from*, if any.
  const matchEnd = (from: number): number | undefined => {
    const missing = new Set(wanted);
    for (let i = from; i < cues.length; i++) {
      if (i > from && cues[i]!.end - cues[from]!.start > MATCH_SECONDS)
        return undefined;
      for (const word of spoken[i]!) missing.delete(word);
      if (missing.size === 0) return i;
    }
    return undefined;
  };

  const spans: { from: number; to: number }[] = [];
  cues.forEach((_, i) => {
    const end = matchEnd(i);
    // When the next cue matches as early, this one adds nothing.
    if (end === undefined || (end > i && matchEnd(i + 1) === end)) return;
    // One cue of context on each side; touching spans become one.
    const span = {
      from: Math.max(0, i - 1),
      to: Math.min(cues.length - 1, end + 1),
    };
    const previous = spans.at(-1);
    if (previous && span.from <= previous.to + 1)
      previous.to = Math.max(previous.to, span.to);
    else spans.push(span);
  });
  return spans.map(({ from, to }) => cues.slice(from, to + 1));
}

export function formatCue({ start, end, text }: Cue): string {
  return `[${formatTime(start)} - ${formatTime(end)}] ${text}`;
}
