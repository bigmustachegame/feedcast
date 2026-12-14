// Colour treatment of the player cutout (cutout_style.py): one designed look for every card, whatever kit the photo shows.
// Deterministic filters only (OpenCV, numpy, scipy), no generative model: the person keeps their exact shape and likeness.
// TP_CUTOUT_STYLE = duotone | mono | natural | game selects the look. Unset (or anything unknown) is "game", the one look every card shares;
// "none" keeps the original cutout, untouched.

import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import { REPO_ROOT } from "../config.js";
import type { Logger } from "../publish/http.js";
import { fileURLToPath } from "node:url";
import { sha } from "../util/text.js";
import { CUTOUT } from "./cutout.js";

export type CutoutStyle = "duotone" | "mono" | "natural" | "game";
export const CUTOUT_STYLES: CutoutStyle[] = ["duotone", "mono", "natural", "game"];
/** Cutout scale of the styled looks: head and upper chest (the shirt badge falls out of frame), the card's photo window does the cropping. */
export const STYLED_ZOOM = 1.42;

const here = fileURLToPath(new URL(".", import.meta.url));
const styledDir = join(REPO_ROOT, ".cache/cutouts-styled");

export const DEFAULT_CUTOUT_STYLE: CutoutStyle = "game";

export function cutoutStyleFromEnv(env: NodeJS.ProcessEnv = process.env): CutoutStyle | null {
  const v = (env.TP_CUTOUT_STYLE ?? "").trim().toLowerCase();
  if (v === "none" || v === "original") return null;
  return (CUTOUT_STYLES as string[]).includes(v) ? (v as CutoutStyle) : DEFAULT_CUTOUT_STYLE;
}

export interface StyledCutout {
  path: string;
  cached: boolean;
  ms: number;
}

/** Writes the styled PNG next to the cache and returns its path (cached per cutout, style, colours and script version). */
export async function styleCutout(cutoutPath: string, style: CutoutStyle, colors: { dark: string; light: string }, stageHex: string, log: Logger): Promise<StyledCutout> {
  const started = Date.now();
  mkdirSync(styledDir, { recursive: true });
  const script = join(here, "cutout_style.py");
  const key = sha(`${readFileSync(cutoutPath).toString("base64")}|${style}|${colors.dark}|${colors.light}|${stageHex}|${readFileSync(script, "utf8")}`, 20);
  const out = join(styledDir, `${key}.png`);
  if (existsSync(out)) return { path: out, cached: true, ms: Date.now() - started };
  const tmp = `${out}.part.png`;
  await new Promise<void>((resolveRun, reject) => {
    execFile(CUTOUT.python, [script, cutoutPath, tmp, style, colors.dark, colors.light, stageHex], { timeout: 180_000 }, (err, _o, stderr) => {
      if (err) reject(new Error(`cutout style failed (needs opencv-python-headless for ${CUTOUT.python}): ${String(stderr || err.message).trim().split("\n").slice(-3).join(" | ").slice(0, 300)}`));
      else resolveRun();
    });
  });
  renameSync(tmp, out);
  log.info(`cutout style: ${style} ${((Date.now() - started) / 1000).toFixed(1)} s`);
  return { path: out, cached: false, ms: Date.now() - started };
}
