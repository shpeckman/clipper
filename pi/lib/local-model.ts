// Serves a GGUF model with llama-server, in a systemd user unit that outlives Pi: loading takes
// seconds, and an idle server gives its GPU memory back by itself.

import { readdir, stat } from "node:fs/promises";
import { basename, dirname, extname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { run } from "./process";

export type LocalModel = {
  name: string;
  baseUrl: string;
  contextWindow: number;
};
export type ModelFiles = { weights: string; projector: string };

const UNIT = "clipper-llama";
const PORT = Number(process.env.CLIPPER_LOCAL_PORT) || 18473;
const SERVER = `http://127.0.0.1:${PORT}`;
const IDLE_SECONDS = 300;
const LOAD_SECONDS = 180;

// Tuned on Gemma 4 12B with 12 GB of GPU memory, leaving room for whisper. A variable of the same
// name in the environment wins; every other LLAMA_ARG_* variable is passed on too.
const SETTINGS: Record<string, string> = {
  LLAMA_ARG_CTX_SIZE: "49152",
  LLAMA_ARG_N_PARALLEL: "1",
  LLAMA_ARG_CACHE_TYPE_K: "q8_0",
  LLAMA_ARG_CACHE_TYPE_V: "q8_0",
  LLAMA_ARG_FLASH_ATTN: "on",
  // Contact sheets are unreadable at the usual 280 tokens. An image must fit in one batch.
  LLAMA_ARG_IMAGE_MIN_TOKENS: "1120",
  LLAMA_ARG_IMAGE_MAX_TOKENS: "1120",
  LLAMA_ARG_BATCH: "1120",
  LLAMA_ARG_UBATCH: "1120",
  // Thinking made searches several times slower and no better.
  LLAMA_ARG_THINK_BUDGET: "0",
};

/** Finds the weights and the image projector of a model, given its folder or its weights. */
export async function modelFiles(path: string): Promise<ModelFiles> {
  const info = await stat(path).catch(() => undefined);
  if (!info) throw new Error(`No such model: ${path}`);
  const folder = info.isDirectory() ? path : dirname(path);
  const names = (await readdir(folder))
    .filter((name) => name.toLowerCase().endsWith(".gguf"))
    .sort();

  const isProjector = (name: string) => name.toLowerCase().includes("mmproj");
  const projector = names.find(isProjector);
  if (!projector)
    throw new Error(
      `No mmproj*.gguf file in ${folder}. Without it the model cannot see video frames.`,
    );
  if (!info.isDirectory())
    return { weights: path, projector: join(folder, projector) };

  // llama-server finds the other parts of a split model from the first one.
  const weights = names.filter(
    (name) => !isProjector(name) && !/-(?!0*1-)\d+-of-\d+\.gguf$/i.test(name),
  );
  if (weights.length !== 1)
    throw new Error(
      weights.length === 0
        ? `No model file (.gguf) in ${folder}.`
        : `Several models in ${folder}; name one of them: ${weights.join(", ")}`,
    );
  return {
    weights: join(folder, weights[0]!),
    projector: join(folder, projector),
  };
}

async function isRunning(): Promise<boolean> {
  return run("systemctl", ["--user", "is-active", "--quiet", UNIT]).then(
    () => true,
    () => false,
  );
}

async function waitUntilLoaded(): Promise<void> {
  const deadline = Date.now() + LOAD_SECONDS * 1000;
  while (Date.now() < deadline) {
    const response = await fetch(`${SERVER}/health`).catch(() => undefined);
    if (response?.ok) return;
    if (!(await isRunning())) {
      const log = await run("journalctl", [
        "--user",
        "--unit",
        UNIT,
        "--lines",
        "6",
        "--output",
        "cat",
      ]);
      throw new Error(
        `llama-server stopped while loading the model:\n${log.toString().trim()}`,
      );
    }
    await sleep(100);
  }
  throw new Error(
    `The model was not loaded after ${LOAD_SECONDS} s. See: journalctl --user --unit ${UNIT}`,
  );
}

async function properties() {
  const response = await fetch(`${SERVER}/props`);
  if (!response.ok)
    throw new Error(`llama-server answered ${response.status} on port ${PORT}`);
  const { model_path, default_generation_settings } = await response.json();
  return {
    weights: model_path as string,
    contextWindow: default_generation_settings.n_ctx as number,
  };
}

async function start({ weights, projector }: ModelFiles): Promise<void> {
  const environment = Object.entries({ ...SETTINGS, ...process.env }).filter(
    ([name]) => name.startsWith("LLAMA_ARG_"),
  );
  await run("systemd-run", [
    "--user",
    "--quiet",
    "--collect",
    `--unit=${UNIT}`,
    ...environment.map(([name, value]) => `--setenv=${name}=${value}`),
    "llama-server",
    "--model",
    weights,
    "--mmproj",
    projector,
    "--host",
    "127.0.0.1",
    "--port",
    String(PORT),
    "--sleep-idle-seconds",
    String(IDLE_SECONDS),
  ]);
}

/** Serves the model in a folder or `.gguf` file, unless it is served already, and waits until it is loaded. */
export async function serveModel(path: string): Promise<LocalModel> {
  const files = await modelFiles(path);
  let served = undefined;
  if (await isRunning()) {
    // Another run may have started it just now.
    await waitUntilLoaded();
    served = await properties();
  }
  if (served?.weights !== files.weights) {
    // Two models rarely fit in GPU memory, so the new one takes the place of the old.
    if (served) await run("systemctl", ["--user", "stop", UNIT]);
    await start(files).catch(async (error) => {
      // Another run can have started it in the meantime.
      if (!(await isRunning())) throw error;
    });
    await waitUntilLoaded();
    served = await properties();
    if (served.weights !== files.weights)
      throw new Error(
        `Port ${PORT} is used by another server; set CLIPPER_LOCAL_PORT to a free one.`,
      );
  }
  return {
    name: basename(path, extname(path) === ".gguf" ? ".gguf" : ""),
    baseUrl: `${SERVER}/v1`,
    contextWindow: served.contextWindow,
  };
}
