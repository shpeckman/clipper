// Offers the model in CLIPPER_LOCAL_MODEL, a folder or .gguf file, as `local/<that path>`. Not listed in
// package.json: only `clip` loads it, so that other Pi sessions do not start a server.

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import { serveModel } from "../lib/local-model";

export default async function (pi: ExtensionAPI) {
  const path = process.env.CLIPPER_LOCAL_MODEL;
  if (!path) throw new Error("CLIPPER_LOCAL_MODEL names no model.");
  const { name, baseUrl, contextWindow } = await serveModel(path);
  pi.registerProvider("local", {
    baseUrl,
    // Pi wants a key; llama-server ignores it.
    apiKey: "none",
    api: "openai-completions",
    models: [
      {
        id: path,
        name,
        reasoning: false,
        input: ["text", "image"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow,
        maxTokens: 8192,
        compat: {
          supportsStore: false,
          supportsStrictMode: false,
          maxTokensField: "max_tokens",
        },
      },
    ],
  });
}
