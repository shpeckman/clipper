// Run with `bun test pi/tests`. Needs ffmpeg with libx264. The sample video is red, green, then
// blue for two seconds each with a single keyframe, so a frame's color tells its time.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const folder = await mkdtemp(join(tmpdir(), "clipper-test-"));
// Read when transcript.ts loads, so it is set before the import.
process.env.XDG_CACHE_HOME = join(folder, "cache");
process.env.CLIPPER_WHISPER_MODEL = join(folder, "ggml-tiny.bin");

const { cutClip } = await import("../lib/clip");
const { contactSheets, evenTimes, gridFor, sceneTimes, thin } =
  await import("../lib/frames");
const { modelFiles } = await import("../lib/local-model");
const { probe } = await import("../lib/probe");
const { ffmpeg } = await import("../lib/process");
const { formatTime, parseTime, resolveRange } = await import("../lib/time");
const { dtwPreset, whisperCues } = await import("../lib/whisper-cues");
const { parseWebVtt, search, transcript } = await import("../lib/transcript");

// The colon and spaces check path quoting. MPEG-TS starts at a nonzero timestamp.
const mp4 = join(folder, "a: sample's.mp4");
const ts = join(folder, "sample.ts");

type Color = "red" | "green" | "blue";

async function colorAt(path: string, time?: number): Promise<Color> {
  const pixel = await ffmpeg([
    ...(time === undefined ? [] : ["-ss", String(time)]),
    "-i",
    `file:${path}`,
    "-frames:v",
    "1",
    "-vf",
    "scale=1:1",
    "-pix_fmt",
    "rgb24",
    "-f",
    "rawvideo",
    "-",
  ]);
  return (["red", "green", "blue"] as const)[
    [...pixel].indexOf(Math.max(...pixel))
  ]!;
}

/** The color of every frame. */
async function frameColors(path: string): Promise<Color[]> {
  const pixels = await ffmpeg([
    "-i",
    `file:${path}`,
    "-vf",
    "scale=1:1",
    "-fps_mode",
    "passthrough",
    "-pix_fmt",
    "rgb24",
    "-f",
    "rawvideo",
    "-",
  ]);
  return Array.from({ length: pixels.length / 3 }, (_, i) => {
    const pixel = [...pixels.subarray(i * 3, i * 3 + 3)];
    return (["red", "green", "blue"] as const)[
      pixel.indexOf(Math.max(...pixel))
    ]!;
  });
}

async function sheetColor(jpeg: Buffer): Promise<Color> {
  const path = join(folder, "sheet.jpg");
  await writeFile(path, jpeg);
  return colorAt(path);
}

beforeAll(async () => {
  const color = (name: string) => [
    "-f",
    "lavfi",
    "-i",
    `color=${name}:s=640x360:r=25:d=2`,
  ];
  const encode = [
    "-c:v",
    "libx264",
    "-g",
    "1000",
    "-sc_threshold",
    "0",
    "-pix_fmt",
    "yuv420p",
    "-c:a",
    "aac",
  ];
  await ffmpeg([
    ...color("red"),
    ...color("lime"),
    ...color("blue"),
    "-f",
    "lavfi",
    "-i",
    "sine=d=6",
    "-filter_complex",
    "[0][1][2]concat=n=3[v]",
    "-map",
    "[v]",
    "-map",
    "3:a",
    ...encode,
    `file:${mp4}`,
  ]);
  await ffmpeg(["-i", `file:${mp4}`, "-c", "copy", ts]);
});

afterAll(() => rm(folder, { recursive: true, force: true }));

test("times parse and format", () => {
  expect(parseTime("83.5")).toBe(83.5);
  expect(parseTime("1:23.5")).toBe(83.5);
  expect(parseTime("1:01:23.5")).toBe(3683.5);
  expect(formatTime(3683.5)).toBe("1:01:23.500");
  expect(formatTime(59.9996)).toBe("0:01:00.000");
  expect(() => parseTime("-3")).toThrow("Invalid time");
  // A stamp that lost its minutes, unless the video has none.
  expect(() => resolveRange("08.187", "19.937", 634)).toThrow(
    "minutes missing",
  );
  expect(() => resolveRange("1", "09", 634)).toThrow("minutes missing");
  expect(resolveRange("0:08.187", "19.937", 634)).toEqual({
    start: 8.187,
    end: 19.937,
  });
  expect(resolveRange("0.5", "9", 634)).toEqual({ start: 0.5, end: 9 });
  expect(resolveRange("09.000", "15.000", 15)).toEqual({ start: 9, end: 15 });
  expect(() => resolveRange("5", "4", 6)).toThrow("must be before");
  expect(() => resolveRange("7", undefined, 6)).toThrow("past the end");
  expect(resolveRange("1", "99", 6)).toEqual({ start: 1, end: 6 });
});

test("sampling includes both ends", () => {
  expect(evenTimes({ start: 0, end: 6 }, 4)).toEqual([0, 2, 4, 6]);
  expect(thin([1, 2, 3, 4, 5], 3)).toEqual([1, 3, 5]);
});

test("sheets stay within pi's image limit", () => {
  for (const [width, height] of [
    [1920, 1080],
    [1080, 1920],
    [3840, 1600],
  ] as const)
    for (let count = 1; count <= 16; count++) {
      const track = {
        codec: "h264",
        width,
        height,
        aspect: width / height,
        fps: 25,
        hdr: false,
        lead: 0,
      };
      const grid = gridFor(count, track);
      expect(grid.columns * grid.width).toBeLessThanOrEqual(2000);
      expect(Math.ceil(count / grid.columns) * grid.height).toBeLessThanOrEqual(
        2000,
      );
    }
});

for (const path of [mp4, ts]) {
  test(`frames show the requested time: ${path.slice(-3)}`, async () => {
    const media = await probe(path);
    for (const [time, color] of [
      [0, "red"],
      [1.96, "red"],
      [2, "green"],
      [3.96, "green"],
      [4, "blue"],
    ] as const) {
      const [sheet] = await contactSheets(media, [time]);
      expect([time, await sheetColor(sheet!.jpeg)]).toEqual([time, color]);
    }
    const [last] = await contactSheets(media, [media.duration]);
    expect(await sheetColor(last!.jpeg)).toBe("blue");
  });

  test(`scene changes are exact: ${path.slice(-3)}`, async () => {
    const times = await sceneTimes(await probe(path), { start: 1, end: 6 });
    // In the MPEG-TS sample the audio starts first, by less than a frame.
    expect(times.map((time) => Math.round(time * 10) / 10)).toEqual([1, 2, 4]);
  });

  test(`exact clips hold exactly the range: ${path.slice(-3)}`, async () => {
    const media = await probe(path);
    const output = join(folder, `clip-${path.slice(-3).replace(".", "")}.mp4`);
    await cutClip(media, { start: 2, end: 4 }, "exact", output);
    const clip = await probe(output);
    expect(clip.audio).toHaveLength(1);
    expect(await frameColors(output)).toEqual(Array(50).fill("green"));
    // The MPEG-TS clip keeps the video's delay behind the audio, rounded to a whole frame.
    expect(Math.abs(clip.duration - 2)).toBeLessThan(0.041);
  });
}

test("MPEG-TS stays exact far into the file", async () => {
  const long = join(folder, "long.ts");
  await ffmpeg([
    "-f",
    "lavfi",
    "-i",
    "color=red:s=320x180:r=25:d=37",
    "-f",
    "lavfi",
    "-i",
    "color=lime:s=320x180:r=25:d=3",
    "-filter_complex",
    "[0][1]concat=n=2",
    "-c:v",
    "libx264",
    "-g",
    "250",
    "-sc_threshold",
    "0",
    long,
  ]);
  const media = await probe(long);
  const sheets = [
    await contactSheets(media, [36.96]),
    await contactSheets(media, [37]),
  ];
  expect(await sheetColor(sheets[0]![0]!.jpeg)).toBe("red");
  expect(await sheetColor(sheets[1]![0]!.jpeg)).toBe("green");
  const output = await cutClip(media, { start: 37, end: 39 }, "exact");
  const clip = await probe(output);
  expect(clip.duration).toBeCloseTo(2, 2);
  expect(await colorAt(output, 0)).toBe("green");
});

test("frames and clips share one timeline when the audio starts first", async () => {
  const late = join(folder, "late.ts");
  await ffmpeg([
    "-f",
    "lavfi",
    "-i",
    "sine=d=6",
    "-itsoffset",
    "1",
    "-i",
    `file:${mp4}`,
    "-map",
    "0:a",
    "-map",
    "1:v",
    "-c:v",
    "copy",
    "-c:a",
    "aac",
    late,
  ]);
  const media = await probe(late);
  expect(
    (await sceneTimes(media, { start: 0, end: 7 })).map(Math.round),
  ).toEqual([0, 3, 5]);
  const [before] = await contactSheets(media, [2.9]);
  const [after] = await contactSheets(media, [3.1]);
  expect([
    await sheetColor(before!.jpeg),
    await sheetColor(after!.jpeg),
  ]).toEqual(["red", "green"]);
  const output = await cutClip(media, { start: 3.1, end: 4.9 }, "exact");
  expect([await colorAt(output, 0), await colorAt(output, 1.7)]).toEqual([
    "green",
    "green",
  ]);
});

for (const extension of ["mp4", "ts"])
  test(`cuts at times shown in milliseconds keep every frame: ${extension}`, async () => {
    // At 30 fps frame 167 is at 5.56667 s, shown as 5.567; frame 200 is at 6.66667 s, shown as 6.667.
    const source = join(folder, `thirty.${extension}`);
    const color = (name: string, frames: number) => [
      "-f",
      "lavfi",
      "-i",
      `color=${name}:s=320x180:r=30:d=${frames / 30}`,
    ];
    await ffmpeg([
      ...color("red", 167),
      ...color("lime", 33),
      ...color("blue", 40),
      "-filter_complex",
      "[0][1][2]concat=n=3",
      "-c:v",
      "libx264",
      "-g",
      "1000",
      "-sc_threshold",
      "0",
      source,
    ]);
    const media = await probe(source);
    const shown = (await sceneTimes(media, { start: 0, end: 8 })).map(
      formatTime,
    );
    expect(shown).toEqual(["0:00:00.000", "0:00:05.567", "0:00:06.667"]);
    for (const [start, end, expected, frames] of [
      [shown[1], shown[2], "green", 33],
      [shown[0], shown[1], "red", 167],
      // The start is exact here and only the end is rounded.
      ["0:00:02.000", shown[1], "red", 107],
    ] as const) {
      const output = await cutClip(
        media,
        resolveRange(start, end, media.duration),
        "exact",
        join(folder, `thirty-${extension}-${frames}.mp4`),
      );
      expect(await frameColors(output)).toEqual(Array(frames).fill(expected));
    }
    const [sheet] = await contactSheets(media, [parseTime(shown[1]!)]);
    expect(await sheetColor(sheet!.jpeg)).toBe("green");
  });

test("many frames split into sheets", async () => {
  const sheets = await contactSheets(
    await probe(mp4),
    evenTimes({ start: 0, end: 5 }, 20),
  );
  expect(sheets.map((sheet) => sheet.times.length)).toEqual([16, 4]);
});

test("clips never overwrite and leave no partial files", async () => {
  const media = await probe(mp4);
  const output = await cutClip(media, { start: 0, end: 1 }, "copy");
  expect(output).toBe(join(folder, "a: sample's_0-00-00.000_0-00-01.000.mp4"));
  expect(cutClip(media, { start: 0, end: 1 }, "copy")).rejects.toThrow(
    "already exists",
  );
  await expect(
    cutClip(
      media,
      { start: 0, end: 6 },
      "exact",
      join(folder, "aborted.mp4"),
      AbortSignal.abort(),
    ),
  ).rejects.toThrow();
  const names = await readdir(folder);
  expect(
    names.filter(
      (name) => name.startsWith(".clipper-") || name === "aborted.mp4",
    ),
  ).toEqual([]);
});

test("exact clips get an extension they can have", async () => {
  const media = await probe(mp4);
  const cut = (name: string) =>
    cutClip(media, { start: 0, end: 0.2 }, "exact", join(folder, name));
  expect(await cut("named.webm")).toBe(join(folder, "named.mp4"));
  expect((await probe(join(folder, "named.mp4"))).video).toBeDefined();
  expect(await cut("take 5.30")).toBe(join(folder, "take 5.30.mp4"));
  expect(await cut("kept.MKV")).toBe(join(folder, "kept.MKV"));
  // The name that is really used must be free.
  await expect(cut("named.avi")).rejects.toThrow("already exists");
});

test("odd-sized HDR video keeps ten bits", async () => {
  const source = join(folder, "hdr.mkv");
  await ffmpeg([
    "-f",
    "lavfi",
    "-i",
    "testsrc2=s=321x241:r=25:d=1",
    "-vf",
    "format=yuv444p10le,setparams=color_trc=smpte2084:color_primaries=bt2020:colorspace=bt2020nc",
    "-c:v",
    "ffv1",
    "-color_trc",
    "smpte2084",
    source,
  ]);
  const media = await probe(source);
  expect(media.video!.hdr).toBe(true);
  const clip = await probe(
    await cutClip(media, { start: 0, end: 0.5 }, "exact"),
  );
  expect(clip.video).toMatchObject({
    codec: "hevc",
    width: 320,
    height: 240,
    hdr: true,
  });
});

test("WebVTT parses", () => {
  expect(
    parseWebVtt(
      "WEBVTT\n\n1\n00:01.000 --> 00:02.500 align:start\n<i>Hi</i> &amp;\nbye\n\n",
    ),
  ).toEqual([{ start: 1, end: 2.5, text: "Hi & bye" }]);
});

// [text, time in seconds], as whisper.cpp gives them for its own speech sample.
const segment = (tokens: [string, number][]) => ({
  text: tokens.map(([text]) => text).join(""),
  tokens: tokens.map(([text, time]) => ({
    text,
    offsets: { to: 0 },
    t_dtw: Math.round(time * 100),
  })),
});

test("whisper words become cues split at pauses and sentences", () => {
  const cues = whisperCues([
    segment([
      ["[_BEG_]", -0.01],
      [" And", 2.5],
      [" so", 2.86],
      [" fellow", 3.54],
      [" Americ", 4],
      ["ans", 4.12],
      [",", 5.32],
      [" ask", 5.78],
      [" not", 6.3],
    ]),
    segment([
      [" what", 7.56],
      [" you", 7.8],
      [" can", 8],
      [".", 8.4],
      [" Go", 8.3],
      [".", 8.5],
    ]),
  ]);
  const rounded = cues.map(({ start, end, text }) => [
    Number(start.toFixed(2)),
    Number(end.toFixed(2)),
    text,
  ]);
  expect(rounded).toEqual([
    [2, 4.52, "And so fellow Americans,"],
    [5.28, 6.7, "ask not"],
    [7.06, 8.3, "what you can."],
    [8.3, 8.7, "Go."],
  ]);
});

test("whisper text with split characters comes from the segment", () => {
  const broken = segment([
    ["\uFFFD", 1],
    ["\uFFFD", 3],
  ]);
  expect(whisperCues([{ ...broken, text: "語" }])).toEqual([
    { start: 0.5, end: 3.4, text: "語" },
  ]);
});

test("alignment data is known for standard models", () => {
  expect(dtwPreset("ggml-large-v3-turbo-q5_0.bin")).toBe("large.v3.turbo");
  expect(dtwPreset("ggml-tiny.en.bin")).toBe("tiny.en");
  expect(dtwPreset("ggml-my-finetune.bin")).toBeUndefined();
});

test("search finds phrases over several short cues", () => {
  const cue = (start: number, text: string) => ({
    start,
    end: start + 2,
    text,
  });
  const near = [
    cue(0, "ask"),
    cue(2, "not what"),
    cue(4, "your country"),
    cue(6, "x"),
    cue(8, "y"),
  ];
  expect(
    search(near, "ask not what your country").map((group) => group.length),
  ).toEqual([4]);
  expect(search([cue(0, "ask"), cue(30, "country")], "ask country")).toEqual(
    [],
  );
});

test("search spans neighbouring cues and merges close matches", () => {
  const cues = [
    "intro",
    "then the demo",
    "crashes badly",
    "a",
    "b",
    "c",
    "the demo's crash",
    "end",
  ].map((text, i) => ({ start: i, end: i + 1, text }));
  expect(
    search(cues, "Demo crashes").map((group) => group.map((cue) => cue.start)),
  ).toEqual([[0, 1, 2, 3]]);
  expect(
    search(cues, "the").map((group) => group.map((cue) => cue.start)),
  ).toEqual([
    [0, 1, 2],
    [5, 6, 7],
  ]);
  expect(search(cues, "missing")).toEqual([]);
});

test("subtitles are read from the file beside the video, then from inside it", async () => {
  const subtitle = join(folder, "sample.srt");
  await writeFile(subtitle, "1\n00:00:02,000 --> 00:00:04,000\nIt is green\n");
  const beside = await transcript(await probe(ts), { source: "auto" });
  expect(beside).toEqual({
    source: "subtitle file sample.srt",
    cues: [{ start: 2, end: 4, text: "It is green" }],
  });
  const mkv = join(folder, "embedded.mkv");
  await ffmpeg([
    "-i",
    `file:${mp4}`,
    "-i",
    subtitle,
    "-map",
    "0",
    "-map",
    "1",
    "-c",
    "copy",
    mkv,
  ]);
  const embedded = await transcript(await probe(mkv), { source: "subtitles" });
  expect(embedded.source).toStartWith("embedded subtitles #0");
  expect(embedded.cues).toEqual(beside.cues);
});

test("speech is transcribed on the CPU when the GPU run dies", async () => {
  const bin = join(folder, "bin");
  await mkdir(bin);
  await writeFile(process.env.CLIPPER_WHISPER_MODEL!, "");
  // Stands in for whisper-cli: aborts unless it is told to stay off the GPU.
  await writeFile(
    join(bin, "whisper-cli"),
    `#!/bin/sh
case " $* " in *" -ng "*) ;; *) kill -ABRT $$ ;; esac
while [ "$1" != -of ]; do shift; done
echo '{"transcription":[{"offsets":{"from":1000,"to":2000},"text":" hello","tokens":[{"text":" hello","t_dtw":150}]}]}' > "$2.json"
`,
    { mode: 0o755 },
  );
  const path = process.env.PATH;
  process.env.PATH = `${bin}:${path}`;
  const steps: string[] = [];
  const media = await probe(mp4);
  try {
    const { cues } = await transcript(media, {
      source: "whisper",
      onProgress: (step) => steps.push(step),
    });
    expect(cues.map((cue) => cue.text)).toEqual(["hello"]);
    expect(steps).toEqual([
      "Extracting audio",
      "Transcribing",
      "Transcribing on the CPU",
    ]);
    // Stopping the first run must not start the second.
    steps.length = 0;
    const stop = new AbortController();
    const onProgress = (step: string) => {
      steps.push(step);
      if (step === "Transcribing") stop.abort();
    };
    await expect(
      transcript(await probe(ts), {
        source: "whisper",
        signal: stop.signal,
        onProgress,
      }),
    ).rejects.toThrow();
    expect(steps).toEqual(["Extracting audio", "Transcribing"]);
  } finally {
    process.env.PATH = path;
  }
});

test("a local model is found by its folder or its weights", async () => {
  const create = async (name: string, files: string[]) => {
    const path = join(folder, name);
    await mkdir(path);
    await Promise.all(files.map((file) => writeFile(join(path, file), "")));
    return path;
  };
  const one = await create("one", ["b.gguf", "mmproj-b.gguf", "README.md"]);
  const expected = {
    weights: join(one, "b.gguf"),
    projector: join(one, "mmproj-b.gguf"),
  };
  expect(await modelFiles(one)).toEqual(expected);
  expect(await modelFiles(join(one, "b.gguf"))).toEqual(expected);

  const split = await create("split", [
    "a-00001-of-00002.gguf",
    "a-00002-of-00002.gguf",
    "a.mmproj.gguf",
  ]);
  expect((await modelFiles(split)).weights).toBe(
    join(split, "a-00001-of-00002.gguf"),
  );

  await expect(modelFiles(await create("blind", ["b.gguf"]))).rejects.toThrow(
    "cannot see",
  );
  await expect(
    modelFiles(await create("two", ["a.gguf", "b.gguf", "mmproj.gguf"])),
  ).rejects.toThrow("a.gguf, b.gguf");
  await expect(modelFiles(join(folder, "absent"))).rejects.toThrow(
    "No such model",
  );
});
