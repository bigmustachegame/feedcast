// Background removal for photos (player cutouts on the transfer card). rembg (pip `rembg`, MIT) runs in src/render/cutout.py with a
// free, offline model (u2net_human_seg by default, isnet-general-use as the alternative). The models (~170 MB each) are downloaded
// once into .cache/rembg (gitignored). Results are cached per photo in .cache/cutouts, so a story renders the cutout only once.

import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import { KOKORO, REPO_ROOT } from "../config.js";
import type { Logger } from "../publish/http.js";
import { fileURLToPath } from "node:url";
import { sha } from "../util/text.js";

const here = fileURLToPath(new URL(".", import.meta.url));

export const CUTOUT = {
  /** Python with `rembg[cpu]`, numpy, scipy and pillow. Defaults to KOKORO_PYTHON, then python3. */
  python: process.env.CUTOUT_PYTHON || KOKORO.python,
  model: process.env.CUTOUT_MODEL || "u2net_human_seg",
  modelDir: process.env.U2NET_HOME || join(REPO_ROOT, ".cache/rembg"),
  cacheDir: join(REPO_ROOT, ".cache/cutouts"),
};

export interface CutoutResult {
  path: string;
  cached: boolean;
  ms: number;
}

/** Transparent PNG of the person in `photoPath`, cropped to the person. Throws when rembg is not available. */
export async function ensureCutout(photoPath: string, log: Logger, model = CUTOUT.model): Promise<CutoutResult> {
  const started = Date.now();
  mkdirSync(CUTOUT.cacheDir, { recursive: true });
  const out = join(CUTOUT.cacheDir, `${sha(readFileSync(photoPath).toString("base64") + model, 20)}.png`);
  if (existsSync(out)) return { path: out, cached: true, ms: Date.now() - started };
  const tmp = `${out}.part.png`;
  await new Promise<void>((resolveRun, reject) => {
    execFile(CUTOUT.python, [join(here, "cutout.py"), photoPath, tmp, model], { timeout: 300_000, env: { ...process.env, U2NET_HOME: CUTOUT.modelDir } }, (err, _o, stderr) => {
      if (err) reject(new Error(`cutout failed (is rembg installed for ${CUTOUT.python}?): ${String(stderr || err.message).trim().split("\n").slice(-3).join(" | ").slice(0, 300)}`));
      else resolveRun();
    });
  });
  renameSync(tmp, out);
  log.info(`cutout: ${model} ${((Date.now() - started) / 1000).toFixed(1)} s`);
  return { path: out, cached: false, ms: Date.now() - started };
}
