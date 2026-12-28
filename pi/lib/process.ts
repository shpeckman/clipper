// Runs external programs without a shell. Output stays binary, as frames come over stdout.

import { spawn } from "node:child_process";

export type RunOptions = {
  signal?: AbortSignal;
  onStderr?: (text: string) => void;
};

const ERROR_TAIL_LINES = 8;

/** Resolves with stdout; rejects with the end of stderr when the program fails. */
export function run(
  command: string,
  args: string[],
  { signal, onStderr }: RunOptions = {},
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      signal,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const stdout: Buffer[] = [];
    let stderr = "";
    let failure: Error | undefined;

    child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
    child.stderr.setEncoding("utf8").on("data", (text: string) => {
      stderr = (stderr + text).slice(-16_384);
      onStderr?.(text);
    });
    child.on("error", (error: NodeJS.ErrnoException) => {
      failure =
        error.code === "ENOENT"
          ? new Error(`${command} is not installed or not on PATH`)
          : error;
    });
    // "close" follows "error" too, so callers clean up only after the program is gone.
    child.on("close", (code, killedBy) => {
      if (failure) return reject(failure);
      if (code === 0) return resolve(Buffer.concat(stdout));
      const tail = stderr
        .trim()
        .split("\n")
        .slice(-ERROR_TAIL_LINES)
        .join("\n");
      reject(new Error(`${command} failed (${code ?? killedBy}):\n${tail}`));
    });
  });
}

export function ffmpeg(args: string[], options?: RunOptions): Promise<Buffer> {
  return run(
    "ffmpeg",
    ["-hide_banner", "-loglevel", "error", "-y", ...args],
    options,
  );
}

/** The `file:` prefix keeps names such as `a:b.mp4` or `-x.mp4` from being read as protocols or options. */
export function fileUrl(path: string): string {
  return `file:${path}`;
}
