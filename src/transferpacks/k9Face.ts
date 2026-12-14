// Illustrated k9 portrait of a player: the FM face (private assets repo, copyrighted) is redrawn as an ink-style trading-card illustration by
// Cloudflare Workers AI (flux-2-klein-9b), the skin tone is checked in CIELAB against the FM face and corrected, the grey plate is keyed out.
// There is NO fallback face: a reel is only ever published with this illustration. When it cannot be made now (Cloudflare quota 429 / 4006, output
// flagged 3030, any error, the daily AI budget used up) the outcome is "defer": the pipeline keeps the rumour in the pool and tries again on a later
// run. A player with no FM face file at all is "skip".
// Only the GENERATED illustration is ever stored outside the private assets repo: in the local cache (.cache/k9faces) and in the public media repo
// under k9faces/<uid>.png (so a player is generated once, ever). The FM face itself is never written anywhere.
// Lookup order per uid: local cache -> media repo -> Cloudflare (within the daily budget).

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import sharp from "sharp";
import { REPO_ROOT } from "../config.js";
import type { Logger } from "../publish/http.js";
import { publicMediaUrl } from "../publish/mediaHost.js";

const MODEL = "@cf/black-forest-labs/flux-2-klein-9b";
const BASE_PROMPT =
  "Redraw the person in image 0 as a clean premium football trading-card illustration: bold confident ink outlines, flat cel shading with two tones per colour, smooth skin, keep the exact face shape, eyes, nose, smile, beard and hair. Plain light grey background. No text.";
const SKIN_PHRASE = " Keep the skin tone and the hair colour exactly identical to the photo, do not lighten, tan or add orange or yellow, and do not add or remove facial hair.";
const SKIN_PHRASE_STRONG = " IMPORTANT: skin colour and hair colour must match image 0 exactly, same hue and same brightness, no colour shift at all, natural undertone preserved, no added facial hair.";

/** Directory of the generated portraits: `<uid>.png` (TP_K9_CACHE overrides; .cache/ is git-ignored). */
export const k9CacheDir = (): string => (process.env.TP_K9_CACHE ? resolve(process.env.TP_K9_CACHE) : resolve(REPO_ROOT, ".cache/k9faces"));
/** Path of a generated portrait inside the media repo. */
export const k9RemotePath = (uid: string): string => `k9faces/${uid}.png`;

/**
 * Cloudflare calls per UTC day. The free allowance is 10,000 neurons a day; flux-2-klein-9b is billed per megapixel (developers.cloudflare.com/workers-ai/platform/pricing):
 * the first output megapixel 1363.64 neurons, each input megapixel 181.82. One call here = a 768x768 output (0.59 MP, billed as the first MP, worst case 1363.64) plus a
 * 512x512 input (0.26 MP, worst case 181.82 as one MP) = at most 1545.46 neurons, so 6 calls fit in 10,000 (about 3-6 new players a day; a player is generated once, ever).
 * TP_K9_AI_PER_DAY overrides it (a paid plan: raise it).
 */
export const NEURONS_PER_CALL = 1546;
export const FREE_NEURONS_PER_DAY = 10_000;
export const AI_CALLS_PER_DAY = Number(process.env.TP_K9_AI_PER_DAY || Math.floor(FREE_NEURONS_PER_DAY / NEURONS_PER_CALL));
/** Skin shift (dE76, after the correction) above which the illustration is not trusted and counts as a failed try. */
const DE_FALLBACK = 8;
/** Skin shift (dE76, before the correction) above which a second AI call with stronger wording is worth it. */
const DE_RETRY_LIMIT = 18;

class OutputFlagged extends Error {}
class QuotaError extends Error {}

// --- colour maths: CIELAB ---------------------------------------------------------------------------------------------------------
type Lab = [number, number, number];
function rgb2lab(r: number, g: number, b: number): Lab {
  const lin = (c: number) => ((c /= 255) <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
  const [R, G, B] = [lin(r), lin(g), lin(b)];
  const X = (R * 0.4124564 + G * 0.3575761 + B * 0.1804375) / 0.95047;
  const Y = R * 0.2126729 + G * 0.7151522 + B * 0.072175;
  const Z = (R * 0.0193339 + G * 0.119192 + B * 0.9503041) / 1.08883;
  const f = (t: number) => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116);
  const [fx, fy, fz] = [f(X), f(Y), f(Z)];
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}
function lab2rgb(L: number, a: number, b: number): [number, number, number] {
  const fy = (L + 16) / 116;
  const fx = fy + a / 500;
  const fz = fy - b / 200;
  const inv = (t: number) => (t ** 3 > 216 / 24389 ? t ** 3 : (116 * t - 16) / (24389 / 27));
  const X = inv(fx) * 0.95047;
  const Y = inv(fy);
  const Z = inv(fz) * 1.08883;
  const R = X * 3.2404542 + Y * -1.5371385 + Z * -0.4985314;
  const G = X * -0.969266 + Y * 1.8760108 + Z * 0.041556;
  const B = X * 0.0556434 + Y * -0.2040259 + Z * 1.0572252;
  const gam = (c: number) => Math.round(255 * Math.min(1, Math.max(0, c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055)));
  return [gam(R), gam(G), gam(B)];
}
const dE76 = (p: Lab, q: Lab) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);

/** Central-face region as shares of the face box (cheeks, nose, forehead; no ears, no mouth/beard). */
const SKIN_BOX = { x0: 0.3, x1: 0.7, y0: 0.33, y1: 0.62 };
/** Face box inside the 512 input canvas (and, scaled by 1.5, inside the 768 output). */
const FACE_BOX = { x: 36, y: 72, w: 440, h: 440 };

/** Mean CIELAB of the skin pixels (lightness p20-p90, so eyes, brows, shadows and speculars drop out) in the central face region. */
async function skinLab(img: Buffer, scale: number): Promise<Lab> {
  const { data, info } = await sharp(img).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const x0 = Math.round((FACE_BOX.x + SKIN_BOX.x0 * FACE_BOX.w) * scale);
  const x1 = Math.round((FACE_BOX.x + SKIN_BOX.x1 * FACE_BOX.w) * scale);
  const y0 = Math.round((FACE_BOX.y + SKIN_BOX.y0 * FACE_BOX.h) * scale);
  const y1 = Math.round((FACE_BOX.y + SKIN_BOX.y1 * FACE_BOX.h) * scale);
  const px: Lab[] = [];
  for (let y = y0; y < y1; y++)
    for (let x = x0; x < x1; x++) {
      const i = (y * info.width + x) * 4;
      if (data[i + 3] < 200) continue;
      px.push(rgb2lab(data[i], data[i + 1], data[i + 2]));
    }
  px.sort((p, q) => p[0] - q[0]);
  const kept = px.slice(Math.floor(px.length * 0.2), Math.ceil(px.length * 0.9));
  const m: Lab = [0, 0, 0];
  for (const p of kept) for (let k = 0; k < 3; k++) m[k] += p[k] / kept.length;
  return m;
}

// --- masks: grow / ink outline -----------------------------------------------------------------------------------------------------
/** sharp applies threshold() before blur() whatever the call order, so edges are cut by hand: blur a 1-channel buffer, then a linear ramp lo..hi -> 0..255. */
async function blurRamp(buf: Buffer, w: number, h: number, sigma: number, lo: number, hi: number): Promise<Buffer> {
  const blurred = await sharp(buf, { raw: { width: w, height: h, channels: 1 } }).blur(Math.max(0.3, sigma)).toColourspace("b-w").raw().toBuffer();
  const out = Buffer.alloc(w * h);
  for (let i = 0; i < out.length; i++) out[i] = Math.max(0, Math.min(255, ((blurred[i] - lo) * 255) / (hi - lo)));
  return out;
}
const soften = (buf: Buffer, w: number, h: number, sigma: number) => sharp(buf, { raw: { width: w, height: h, channels: 1 } }).blur(sigma).toColourspace("b-w").raw().toBuffer();

/** 512x512 head-and-shoulders input: the FM cutout on a light grey plate (what the prompt asks the model to keep), face box FACE_BOX. */
async function faceInput(file: string): Promise<Buffer> {
  const face = await sharp(file).ensureAlpha().resize(FACE_BOX.w, FACE_BOX.h, { kernel: "lanczos3" }).png().toBuffer();
  return sharp({ create: { width: 512, height: 512, channels: 3, background: "#D9D9D9" } }).composite([{ input: face, left: FACE_BOX.x, top: FACE_BOX.y }]).png().toBuffer();
}

/** Same grey plate but with the FM alpha kept, used for the skin reference (only person pixels count). */
async function faceInputRgba(file: string): Promise<Buffer> {
  const face = await sharp(file).ensureAlpha().resize(FACE_BOX.w, FACE_BOX.h, { kernel: "lanczos3" }).png().toBuffer();
  return sharp({ create: { width: 512, height: 512, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).composite([{ input: face, left: FACE_BOX.x, top: FACE_BOX.y }]).png().toBuffer();
}

/** Flood-fill the light grey background from the borders (stops at the ink outline) and return an RGBA cutout with a feathered edge. */
async function keyBackground(img: Buffer): Promise<Buffer> {
  const { data, info } = await sharp(img).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const { width: w, height: h } = info;
  const at = (x: number, y: number) => (y * w + x) * 3;
  // background colour = median of the border ring
  const ring: number[][] = [[], [], []];
  for (let x = 0; x < w; x++) for (const y of [0, h - 1]) for (let c = 0; c < 3; c++) ring[c].push(data[at(x, y) + c]);
  for (let y = 0; y < h; y++) for (const x of [0, w - 1]) for (let c = 0; c < 3; c++) ring[c].push(data[at(x, y) + c]);
  const bg = ring.map((r) => r.sort((a, b) => a - b)[r.length >> 1]);
  const near = (i: number, tol: number) => Math.max(Math.abs(data[i] - bg[0]), Math.abs(data[i + 1] - bg[1]), Math.abs(data[i + 2] - bg[2])) <= tol;
  const seen = new Uint8Array(w * h);
  const stack: number[] = [];
  const push = (x: number, y: number) => {
    if (x < 0 || y < 0 || x >= w || y >= h || seen[y * w + x] || !near(at(x, y), 34)) return;
    seen[y * w + x] = 1;
    stack.push(x, y);
  };
  for (let x = 0; x < w; x++) (push(x, 0), push(x, h - 1));
  for (let y = 0; y < h; y++) (push(0, y), push(w - 1, y));
  while (stack.length) {
    const y = stack.pop()!;
    const x = stack.pop()!;
    push(x + 1, y), push(x - 1, y), push(x, y + 1), push(x, y - 1);
  }
  // enclosed grey pockets between curls (hair region only, small, background-coloured): the flood fill cannot reach them
  const pocketSeen = new Uint8Array(w * h);
  for (let sy = 0; sy < h * 0.62; sy++)
    for (let sx = 0; sx < w; sx++) {
      const si = sy * w + sx;
      if (seen[si] || pocketSeen[si] || !near(at(sx, sy), 14)) continue;
      const comp: number[] = [];
      const st = [sx, sy];
      pocketSeen[si] = 1;
      let ok = true;
      while (st.length) {
        const y = st.pop()!;
        const x = st.pop()!;
        comp.push(y * w + x);
        if (y >= h * 0.62) ok = false;
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const nx = x + dx, ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
          const ni = ny * w + nx;
          if (seen[ni] || pocketSeen[ni] || !near(at(nx, ny), 14)) continue;
          pocketSeen[ni] = 1;
          st.push(nx, ny);
        }
      }
      if (ok && comp.length >= 12 && comp.length <= 6000) for (const i of comp) seen[i] = 1;
    }
  const alpha = Buffer.alloc(w * h, 255);
  for (let i = 0; i < w * h; i++) if (seen[i]) alpha[i] = 0;
  // feather by half a pixel and shave one pixel of the grey fringe
  const shrunk = await soften(await blurRamp(alpha, w, h, 1.2, 150, 190), w, h, 0.6);
  return sharp(await sharp(img).removeAlpha().raw().toBuffer(), { raw: { width: w, height: h, channels: 3 } }).joinChannel(shrunk, { raw: { width: w, height: h, channels: 1 } }).png().toBuffer();
}

/** Pull skin-like pixels (Lab distance to the current mean skin) toward the reference skin; hair, ink and clothes barely move. */
async function correctSkin(img: Buffer, ref: Lab, cur: Lab): Promise<Buffer> {
  const { data, info } = await sharp(img).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const out = Buffer.from(data);
  const shift = [ref[0] - cur[0], ref[1] - cur[1], ref[2] - cur[2]];
  for (let i = 0; i < info.width * info.height; i++) {
    const o = i * 4;
    const lab = rgb2lab(data[o], data[o + 1], data[o + 2]);
    const d = dE76(lab, cur);
    const wgt = Math.exp(-((d / 24) ** 2));
    if (wgt < 0.02) continue;
    const [r, g, b] = lab2rgb(lab[0] + shift[0] * wgt, lab[1] + shift[1] * wgt, lab[2] + shift[2] * wgt);
    out[o] = r;
    out[o + 1] = g;
    out[o + 2] = b;
  }
  return sharp(out, { raw: { width: info.width, height: info.height, channels: 4 } }).png().toBuffer();
}


// --- Cloudflare Workers AI ---------------------------------------------------------------------------------------------------------

const aiState = { calls: 0, budget: AI_CALLS_PER_DAY, off: false };
/** Starts a run: `budget` calls may still be made today (the pipeline subtracts the calls already recorded for this UTC day). */
export const resetK9Ai = (budget: number = AI_CALLS_PER_DAY): void => {
  aiState.calls = 0;
  aiState.budget = Math.max(0, budget);
  aiState.off = false;
};
/** Calls made since resetK9Ai (the pipeline adds them to the day's count in the state). */
export const k9AiCalls = (): number => aiState.calls;
export const k9AiCredentials = (env: NodeJS.ProcessEnv = process.env): boolean => !!env.CF_ACCOUNT_ID && !!env.CF_API_TOKEN;
export const k9AiAvailable = (env: NodeJS.ProcessEnv = process.env): boolean => k9AiCredentials(env) && !aiState.off && aiState.calls < aiState.budget;

/** What an AI response means: an image, or the error the call must be turned into. Exported for the tests. */
export function classifyAiError(status: number, errs: { code?: number; message?: string }[]): Error {
  const detail = errs.map((e) => `${e.code} ${String(e.message).slice(0, 120)}`).join("; ") || "no detail";
  if (errs.some((e) => e.code === 3030 || /flagged/i.test(String(e.message)))) return new OutputFlagged("3030 output flagged");
  if (status === 429 || errs.some((e) => e.code === 4006 || e.code === 3036 || /quota|neurons|rate limit|allocation/i.test(String(e.message)))) return new QuotaError(`quota or rate limit (HTTP ${status}: ${detail})`);
  return new Error(`AI HTTP ${status}: ${detail}`);
}

async function aiCall(input: Buffer, prompt: string): Promise<Buffer> {
  const id = process.env.CF_ACCOUNT_ID;
  const token = process.env.CF_API_TOKEN;
  if (!id || !token) throw new Error("CF_ACCOUNT_ID / CF_API_TOKEN not set");
  aiState.calls++;
  const form = new FormData();
  form.append("prompt", prompt);
  form.append("input_image_0", new Blob([new Uint8Array(input)], { type: "image/png" }), "face.png");
  form.append("width", "768");
  form.append("height", "768");
  const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${id}/ai/run/${MODEL}`, { method: "POST", headers: { Authorization: `Bearer ${token}` }, body: form, signal: AbortSignal.timeout(120_000) });
  const ctype = res.headers.get("content-type") ?? "";
  if (ctype.startsWith("image/")) {
    if (!res.ok) throw classifyAiError(res.status, []);
    return Buffer.from(await res.arrayBuffer());
  }
  const text = await res.text();
  let j: any;
  try {
    j = JSON.parse(text);
  } catch {
    throw classifyAiError(res.status, [{ message: `non-JSON answer, ${text.length} bytes, ${ctype}` }]);
  }
  const errs: { code?: number; message?: string }[] = j.errors ?? [];
  if (!res.ok || j.success === false || errs.length) throw classifyAiError(res.status, errs);
  const b64: unknown = j.result?.image ?? j.image ?? (typeof j.result === "string" ? j.result : undefined);
  if (typeof b64 !== "string") throw new Error(`AI response without image, keys: ${Object.keys(j.result ?? j).join(",")}`);
  return Buffer.from(b64.replace(/^data:image\/\w+;base64,/, ""), "base64");
}

// --- checking and finishing a generated portrait (shared by Cloudflare here and the Kaggle job, scripts/tp-faces-kaggle.ts) -----------------

/** Skin reference of an FM face (the person pixels only, on the 512 input canvas). */
export const fmSkinRef = async (fmFace: string): Promise<Lab> => skinLab(await faceInputRgba(fmFace), 1);

/** A raw 768 model output with its skin shift against the reference. */
async function scoreRawOutput(raw: Buffer, ref: Lab): Promise<{ out: Buffer; lab: Lab; dE: number }> {
  const out = await sharp(raw).resize(768, 768).png().toBuffer();
  const lab = await skinLab(out, 1.5);
  return { out, lab, dE: dE76(ref, lab) };
}

/** Skin correction when the shift is above 3, then the trust limit (DE_FALLBACK): accepted = the keyed transparent portrait, rejected = no file at all. */
async function finishPortrait(chosen: Buffer, chosenLab: Lab, best: number, ref: Lab): Promise<{ ok: true; png: Buffer; dE: number } | { ok: false; dE: number }> {
  let dEfinal = best;
  if (best > 3) {
    chosen = await correctSkin(chosen, ref, chosenLab);
    dEfinal = dE76(ref, await skinLab(chosen, 1.5));
  }
  if (dEfinal <= DE_FALLBACK) return { ok: true, png: await keyBackground(chosen), dE: +dEfinal.toFixed(1) };
  return { ok: false, dE: +dEfinal.toFixed(1) };
}

/**
 * A portrait generated elsewhere (the Kaggle job): `raws` are the raw model outputs of one player (first try, then the stronger-wording try), `fmFace` the FM face
 * PNG they were made from. Same check as the Cloudflare path: the first output within DE_RETRY_LIMIT wins, else the best one; skin correction; the DE_FALLBACK limit.
 * Accepted -> the keyed transparent PNG (the only thing that may leave the machine); rejected -> no image, the caller logs it and never seeds it.
 */
export async function acceptRawPortrait(raws: Buffer[], fmFace: string): Promise<{ ok: true; png: Buffer; dE: number; dERaw: number[] } | { ok: false; dE: number; dERaw: number[] }> {
  const ref = await fmSkinRef(fmFace);
  let chosen: Buffer | undefined;
  let chosenLab: Lab | undefined;
  let best = Infinity;
  const dERaw: number[] = [];
  for (const raw of raws) {
    const t = await scoreRawOutput(raw, ref);
    dERaw.push(+t.dE.toFixed(1));
    if (t.dE < best) {
      best = t.dE;
      chosen = t.out;
      chosenLab = t.lab;
    }
    if (t.dE <= DE_RETRY_LIMIT) break;
  }
  if (!chosen || !chosenLab) return { ok: false, dE: Infinity, dERaw };
  return { ...(await finishPortrait(chosen, chosenLab, best, ref)), dERaw };
}

/** Is the generated portrait of this uid in the public media repo? One HEAD request, no download. Never throws (an unreachable CDN answers false). */
export async function faceOnCdn(uid: string, fetchFn: typeof fetch = fetch): Promise<boolean> {
  if (!process.env.MEDIA_REPO) return false;
  try {
    const res = await fetchFn(publicMediaUrl(k9RemotePath(uid), false, "raw"), { method: "HEAD", signal: AbortSignal.timeout(15_000) });
    return res.ok;
  } catch {
    return false;
  }
}

// --- the face -----------------------------------------------------------------------------------------------------------------------

export interface K9Face {
  /** Transparent PNG of the portrait, ready for TransferCardInput.cutoutPath. */
  path: string;
  /** cached = local cache or media repo, ai = generated now. */
  mode: "cached" | "ai";
  reason?: string;
  /** Set for a portrait generated in this run (or found only in the local cache): push it to the media repo with the reel. */
  upload?: { localPath: string; remotePath: string };
  /** Skin shift for the log. */
  dE?: number;
}

/**
 * What the pipeline does with a rumour:
 *   ready  - the portrait exists, the card can be made;
 *   defer  - it could not be made now (`counts`: a real failure that counts as one try; false = quota / budget / no credentials, which says nothing about the player);
 *   skip   - never possible (no FM face file for this player).
 */
export type FaceOutcome = { status: "ready"; face: K9Face } | { status: "defer"; reason: string; counts: boolean } | { status: "skip"; reason: string };

/** A PNG that is really an image (the media repo answers 404 / HTML for a face that was never generated). */
async function validPng(b: Buffer): Promise<boolean> {
  try {
    const m = await sharp(b).metadata();
    return m.format === "png" && (m.width ?? 0) >= 256 && (m.height ?? 0) >= 256;
  } catch {
    return false;
  }
}

/** The generated portrait from the public media repo (raw URL: no CDN lag), or null. Never throws. */
export async function fetchRemoteFace(uid: string, fetchFn: typeof fetch = fetch): Promise<Buffer | null> {
  if (!process.env.MEDIA_REPO) return null;
  try {
    const url = publicMediaUrl(k9RemotePath(uid), false, "raw");
    const res = await fetchFn(url, { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) return null;
    const b = Buffer.from(await res.arrayBuffer());
    return (await validPng(b)) ? b : null;
  } catch {
    return null;
  }
}

/**
 * The portrait of one player. `fmFace` is the FM face PNG (private assets); null when there is none. `allowAi` false (tests) never calls Cloudflare.
 * Never throws: every failure is a "defer" or "skip" outcome.
 */
export async function k9Face(uid: string, fmFace: string | null, log: Logger, o: { cacheDir?: string; allowAi?: boolean; remote?: boolean } = {}): Promise<FaceOutcome> {
  const dir = o.cacheDir ?? k9CacheDir();
  mkdirSync(dir, { recursive: true });
  const cut = join(dir, `${uid}.png`);
  try {
    if (existsSync(cut)) return { status: "ready", face: { path: cut, mode: "cached", reason: "local cache" } };
    if (o.remote !== false) {
      const remote = await fetchRemoteFace(uid);
      if (remote) {
        writeFileSync(cut, remote);
        return { status: "ready", face: { path: cut, mode: "cached", reason: "media repo" } };
      }
    }
    if (!fmFace || !existsSync(fmFace)) return { status: "skip", reason: `no FM face file for uid ${uid}` };
    if (!(o.allowAi ?? true)) return { status: "defer", reason: "AI generation disabled", counts: false };
    if (!k9AiCredentials()) return { status: "defer", reason: "CF_ACCOUNT_ID / CF_API_TOKEN not set", counts: false };
    if (aiState.off) return { status: "defer", reason: "Cloudflare quota used up (answered earlier in this run)", counts: false };
    if (aiState.calls >= aiState.budget) return { status: "defer", reason: `daily AI budget used up (${aiState.budget} calls)`, counts: false };
    const input = await faceInput(fmFace);
    const ref = await fmSkinRef(fmFace);
    let chosen: Buffer | undefined;
    let chosenLab: Lab | undefined;
    let best = Infinity;
    let failure: { reason: string; counts: boolean } | null = null;
    for (const phrase of [SKIN_PHRASE, SKIN_PHRASE_STRONG]) {
      if (aiState.calls >= aiState.budget) break;
      let raw: Buffer;
      try {
        raw = await aiCall(input, BASE_PROMPT + phrase);
      } catch (e) {
        if (e instanceof QuotaError) aiState.off = true;
        failure = { reason: e instanceof OutputFlagged ? "3030 output flagged" : `AI error: ${(e as Error).message}`, counts: !(e instanceof QuotaError) };
        break;
      }
      const t = await scoreRawOutput(raw, ref);
      log.info(`k9 face ${uid}: AI try, skin dE76 ${t.dE.toFixed(1)}`);
      if (t.dE < best) {
        best = t.dE;
        chosen = t.out;
        chosenLab = t.lab;
      }
      if (t.dE <= DE_RETRY_LIMIT) break;
    }
    if (chosen && chosenLab) {
      const fin = await finishPortrait(chosen, chosenLab, best, ref);
      if (fin.ok) {
        writeFileSync(cut, fin.png);
        return { status: "ready", face: { path: cut, mode: "ai", dE: fin.dE, upload: { localPath: cut, remotePath: k9RemotePath(uid) } } };
      }
      return { status: "defer", reason: `skin tone still off after the correction (dE ${fin.dE.toFixed(1)})`, counts: true };
    }
    return { status: "defer", ...(failure ?? { reason: "daily AI budget used up mid-way", counts: false }) };
  } catch (e) {
    return { status: "defer", reason: `portrait failed: ${(e as Error).message}`, counts: true };
  }
}

/**
 * The generated portraits in a cache folder that may be seeded into the media repo: only `<uid>.png` (digits only) that are real PNG images.
 * `face_<uid>.png` (FM originals), `*.fallback.png`, `*.in.png` and anything else are never picked up. Returns what was found and what was refused, with the reason.
 */
export async function listSeedFaces(dir: string): Promise<{ ok: { uid: string; path: string; bytes: number }[]; refused: { file: string; why: string }[] }> {
  const ok: { uid: string; path: string; bytes: number }[] = [];
  const refused: { file: string; why: string }[] = [];
  if (!existsSync(dir)) return { ok, refused };
  for (const file of readdirSync(dir).sort()) {
    const m = /^(\d+)\.png$/.exec(file);
    if (!m) {
      if (/\.png$/i.test(file)) refused.push({ file, why: "not a generated portrait name (<uid>.png)" });
      continue;
    }
    const path = join(dir, file);
    const b = readFileSync(path);
    if (!(await validPng(b))) refused.push({ file, why: "not a PNG of at least 256x256" });
    else ok.push({ uid: m[1], path, bytes: b.length });
  }
  return { ok, refused };
}
