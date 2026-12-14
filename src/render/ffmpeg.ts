// Locates and runs ffmpeg. Order: FFMPEG_PATH, the ffmpeg-static npm package (optional dependency), "ffmpeg" on PATH
// (preinstalled on ubuntu-latest, `brew install ffmpeg` on macOS).

import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

let cached: string | undefined;

export async function ffmpegPath(): Promise<string> {
  if (cached) return cached;
  const env = process.env.FFMPEG_PATH;
  if (env) return (cached = env);
  try {
    const mod = (await import("ffmpeg-static")) as { default: string | null };
    if (mod.default && existsSync(mod.default)) return (cached = mod.default);
  } catch {
    // optional dependency not installed: fall through to PATH
  }
  return (cached = "ffmpeg");
}

export interface RunResult {
  stderr: string;
}

/** Runs ffmpeg with the given arguments. Rejects with the tail of stderr on a non-zero exit or a timeout. */
export async function runFfmpeg(args: string[], timeoutMs = 120_000): Promise<RunResult> {
  const bin = await ffmpegPath();
  const { argv, cleanup } = fitCommandLine(args);
  return new Promise((resolveRun, reject) => {
    execFile(bin, ["-hide_banner", "-nostdin", "-y", ...argv], { timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 }, (err, _stdout, stderr) => {
      cleanup();
      if (err) reject(new Error(`ffmpeg failed: ${String(stderr || err.message).trim().split("\n").slice(-6).join(" | ").slice(0, 600)}`));
      else resolveRun({ stderr });
    });
  });
}

/** Windows allows about 32k characters per command line; the Reel's filter graph is longer. There it goes through -filter_complex_script. Other platforms: untouched. */
function fitCommandLine(args: string[]): { argv: string[]; cleanup: () => void } {
  const i = args.indexOf("-filter_complex");
  if (process.platform !== "win32" || i < 0 || args.join(" ").length < 24_000) return { argv: args, cleanup: () => {} };
  const dir = mkdtempSync(join(tmpdir(), "ffgraph-"));
  const file = join(dir, "graph.txt");
  writeFileSync(file, args[i + 1]);
  return { argv: [...args.slice(0, i), "-filter_complex_script", file, ...args.slice(i + 2)], cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

/** Duration in seconds, read from the "Duration:" line ffmpeg prints (ffprobe is not shipped with ffmpeg-static). */
export async function probeDuration(path: string): Promise<number> {
  const bin = await ffmpegPath();
  const stderr = await new Promise<string>((res) => {
    execFile(bin, ["-hide_banner", "-nostdin", "-i", path], { timeout: 30_000 }, (_e, _o, se) => res(String(se)));
  });
  const m = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(stderr);
  if (!m) throw new Error(`cannot read the duration of ${path}`);
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
}
