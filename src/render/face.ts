// Face-aware framing of the Reel photo: find the main face (OpenCV YuNet via src/render/face_detect.py), then place the photo in the
// 1080x1920 frame so that the face is centred, the eyes sit at 30-34 % of the height, the whole head has headroom below the logo row and
// the chin stays above the headline block. A photo without enough headroom is scaled down and the gap is filled with a blurred, darkened
// extension of the same photo. No face found (or the detector unavailable): the old attention crop.

import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import sharp from "sharp";
import { KOKORO, REPO_ROOT } from "../config.js";
import type { Logger } from "../publish/http.js";

export const FRAME_W = 1080;
export const FRAME_H = 1920;
/** Eye line, as a share of the frame height: between 30 and 34 %. */
export const EYE_LINE = { min: 0.3 * FRAME_H, max: 0.34 * FRAME_H, ideal: 0.32 * FRAME_H };
/** The top of the hair stays at least this far from the top edge (the logo / tag row sits at about y 244-300). */
export const HAIR_MIN_Y = 265;
/** Gap kept between the chin and the first line of the headline block. */
export const CHIN_MARGIN = 24;
/** Source pixels may be enlarged at most this much at the end of the zoom (more gets blurry). */
export const MAX_UPSCALE = 1.6;
/**
 * The face box (brow to chin) is never rendered smaller than this many frame px, even when a tall headline block would ask for it:
 * then the chin may overlap the top of the headline block a little, the hair margin is never given up.
 */
export const FACE_MIN_H = 250;
/** Face centre may sit this far (px) from the frame centre: 3 % of the width. */
const X_TOLERANCE = 0.03 * FRAME_W;

export interface Face {
  /** Box and eye line in pixels of the upright photo. */
  x: number;
  y: number;
  w: number;
  h: number;
  eyeX: number;
  eyeY: number;
  score: number;
}

const MODEL = resolve(REPO_ROOT, "assets/models/face_detection_yunet_2023mar.onnx");
const python = () => process.env.FACE_PYTHON || KOKORO.python;
const DETECT_MAX_SIDE = 1600;

interface RawFace {
  x: number;
  y: number;
  w: number;
  h: number;
  score: number;
  eyes: [number, number][];
}

/** The main face of a detector result: large and near the middle wins. */
export function pickMainFace(faces: Face[], photoW: number, photoH: number): Face | null {
  let best: Face | null = null;
  let bestScore = 0;
  for (const f of faces) {
    const dx = (f.x + f.w / 2 - photoW / 2) / photoW;
    const dy = (f.y + f.h / 2 - photoH / 2) / photoH;
    const central = 1 - Math.min(1, Math.hypot(dx, dy) * 1.2);
    // area first, centrality as a tie-breaker that also demotes big crowd faces at the edge
    const value = f.w * f.h * (0.35 + 0.65 * central) * f.score;
    if (value > bestScore) {
      best = f;
      bestScore = value;
    }
  }
  return best;
}

/** Detects the main face. Returns null when there is none or the detector cannot run (logged); never throws. */
export async function detectFace(photoPath: string, workDir: string, log: Logger): Promise<Face | null> {
  try {
    if (!existsSync(MODEL)) throw new Error(`model missing: ${MODEL}`);
    const meta = await sharp(photoPath).metadata();
    const rotated = (meta.orientation ?? 1) >= 5;
    const photoW = rotated ? meta.height! : meta.width!;
    const photoH = rotated ? meta.width! : meta.height!;
    const scale = Math.min(1, DETECT_MAX_SIDE / Math.max(photoW, photoH));
    const small = join(workDir, "detect.jpg");
    await sharp(photoPath).rotate().resize({ width: Math.round(photoW * scale), height: Math.round(photoH * scale) }).jpeg({ quality: 92 }).toFile(small);
    const out = await new Promise<string>((res, rej) => {
      execFile(python(), [join(REPO_ROOT, "src/render/face_detect.py"), MODEL, small], { timeout: 30_000, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
        if (err) rej(new Error(String(stderr || err.message).trim().split("\n").slice(-2).join(" | ").slice(0, 200)));
        else res(stdout);
      });
    });
    const json = JSON.parse(out.trim().split("\n").pop()!) as { faces: RawFace[] };
    const inv = 1 / scale;
    const faces: Face[] = json.faces.map((f) => ({
      x: f.x * inv,
      y: f.y * inv,
      w: f.w * inv,
      h: f.h * inv,
      eyeX: ((f.eyes[0][0] + f.eyes[1][0]) / 2) * inv,
      eyeY: ((f.eyes[0][1] + f.eyes[1][1]) / 2) * inv,
      score: f.score,
    }));
    const main = pickMainFace(faces, photoW, photoH);
    log.info(main ? `reel framing: face found (${faces.length} in photo, main ${Math.round(main.w)}x${Math.round(main.h)} px, score ${main.score.toFixed(2)})` : "reel framing: no face found, using the attention crop");
    return main;
  } catch (err) {
    log.warn(`reel framing: face detection unavailable (${(err as Error).message}); using the attention crop`);
    return null;
  }
}

export interface Composition {
  mode: "face" | "cover";
  /** Frame pixels per photo pixel at zoom 1.0. */
  s: number;
  /** Where the photo's top-left corner sits in the frame at zoom 1.0 (may be negative or positive; positive = a gap to fill). */
  ox: number;
  oy: number;
  /** The point the Ken Burns zoom is anchored on (frame px): the middle of the face. */
  anchorX: number;
  anchorY: number;
  /** For the report: where the face centre and the eye line ended up (frame px), face mode only. */
  faceCx?: number;
  eyeLine?: number;
}

/**
 * Pure framing maths. `headlineTop` is the y of the first headline element: the chin must end above it.
 * Face mode: biggest scale that keeps hair top >= HAIR_MIN_Y, chin <= headlineTop - CHIN_MARGIN and the source upscale <= MAX_UPSCALE
 * at the end of the zoom, with the eye line anywhere in 30-34 % of the frame height (the best one is chosen).
 */
export function composeFrame(face: Face | null, photoW: number, photoH: number, headlineTop: number, zoom: number): Composition {
  if (!face) {
    // cover the frame like before: scale to fill, anchor the zoom 30 % down
    const s = Math.max(FRAME_W / photoW, FRAME_H / photoH);
    return { mode: "cover", s, ox: (FRAME_W - photoW * s) / 2, oy: (FRAME_H - photoH * s) * 0.3, anchorX: FRAME_W / 2, anchorY: FRAME_H * 0.3 };
  }
  const hairTop = face.y - 0.45 * face.h;
  const chin = face.y + face.h;
  const above = Math.max(1, face.eyeY - hairTop);
  const below = Math.max(1, chin - face.eyeY);
  const cap = MAX_UPSCALE / (1 + zoom);
  let bestS = 0;
  let bestE: number = EYE_LINE.ideal;
  for (let e = EYE_LINE.min; e <= EYE_LINE.max + 0.5; e += 2) {
    const s = Math.min((e - HAIR_MIN_Y) / above, (headlineTop - CHIN_MARGIN - e) / below, cap);
    if (s > bestS + 1e-6 || (Math.abs(s - bestS) <= 1e-6 && Math.abs(e - EYE_LINE.ideal) < Math.abs(bestE - EYE_LINE.ideal))) {
      bestS = s;
      bestE = e;
    }
  }
  // never a tiny face: the chin overlaps the headline block before that, but the hair margin is a hard limit
  const sHairMax = (EYE_LINE.max - HAIR_MIN_Y) / above;
  const s = Math.max(0.02, Math.min(Math.max(bestS, FACE_MIN_H / face.h), sHairMax, cap));
  // Eye line: the allowed interval at this scale; inside it prefer the position that leaves no gap at the top or bottom.
  const eMin = Math.max(EYE_LINE.min, HAIR_MIN_Y + above * s);
  const eMax = Math.min(EYE_LINE.max, headlineTop - CHIN_MARGIN - below * s);
  const lo = eMin;
  const hi = Math.max(eMin, eMax);
  const gapFree = [FRAME_H - photoH * s + face.eyeY * s, face.eyeY * s]; // eye line values for which the photo covers top and bottom
  const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
  let E = clamp(EYE_LINE.ideal, lo, hi);
  if (gapFree[0] <= gapFree[1]) {
    const a = Math.max(lo, gapFree[0]);
    const b = Math.min(hi, gapFree[1]);
    if (a <= b) E = clamp(EYE_LINE.ideal, a, b);
  }
  const oy = E - face.eyeY * s;

  const faceCx = face.x + face.w / 2;
  const ox0 = FRAME_W / 2 - faceCx * s;
  let ox = ox0;
  if (photoW * s >= FRAME_W) {
    const lo2 = FRAME_W - photoW * s;
    const covered = clamp(ox0, lo2, 0);
    ox = clamp(covered, ox0 - X_TOLERANCE, ox0 + X_TOLERANCE);
  }
  const faceMidY = oy + (face.y + face.h * 0.6) * s; // between eyes and chin: the zoom stays on the face
  return { mode: "face", s, ox, oy, anchorX: ox + faceCx * s, anchorY: faceMidY, faceCx: ox + faceCx * s, eyeLine: E };
}

const FEATHER = 90;

/**
 * Renders the plate the Reel zooms into: the composition at zoom 1 + `zoom`, so ffmpeg only ever scales it down (sharp).
 * Gaps beside or above the photo show a blurred, darkened copy of it; the photo edge facing a gap is feathered.
 */
export async function renderPlate(photoPath: string, comp: Composition, zoom: number, outPath: string): Promise<void> {
  const k = 1 + zoom;
  const PW = Math.round(FRAME_W * k);
  const PH = Math.round(FRAME_H * k);
  const upright = sharp(photoPath).rotate();
  const { data: photoBuf, info } = await upright.clone().toBuffer({ resolveWithObject: true });
  const sp = comp.s * k; // plate pixels per photo pixel
  const ox = comp.ox * k;
  const oy = comp.oy * k;

  // visible part of the photo, in photo pixels, then scaled
  const srcL = Math.max(0, Math.floor(-ox / sp));
  const srcT = Math.max(0, Math.floor(-oy / sp));
  const srcR = Math.min(info.width, Math.ceil((PW - ox) / sp));
  const srcB = Math.min(info.height, Math.ceil((PH - oy) / sp));
  const left = Math.round(ox + srcL * sp);
  const top = Math.round(oy + srcT * sp);
  const fw = Math.max(1, Math.min(Math.round((srcR - srcL) * sp), PW - Math.max(0, left)));
  const fh = Math.max(1, Math.min(Math.round((srcB - srcT) * sp), PH - Math.max(0, top)));
  const fgRaw = await sharp(photoBuf)
    .extract({ left: srcL, top: srcT, width: srcR - srcL, height: srcB - srcT })
    .resize(fw, fh, { kernel: "lanczos3" })
    .removeAlpha()
    .raw()
    .toBuffer();

  // Gaps next to the photo: its edge pixels smeared outwards, blurred and darkened (no mirrored heads, no second face).
  const gl = Math.max(0, left), gt = Math.max(0, top);
  const gr = Math.max(0, PW - (gl + fw)), gb = Math.max(0, PH - (gt + fh));
  const hasGap = gl > 0 || gt > 0 || gr > 0 || gb > 0;
  const q = 6; // work at 1/6 size: the blur is strong anyway
  let bg: Buffer | undefined;
  if (hasGap) {
    // two steps: sharp runs resize before extend inside one pipeline
    const small = await sharp(fgRaw, { raw: { width: fw, height: fh, channels: 3 } })
      .resize(Math.max(1, Math.round(fw / q)), Math.max(1, Math.round(fh / q)))
      .extend({ top: Math.round(gt / q), bottom: Math.round(gb / q), left: Math.round(gl / q), right: Math.round(gr / q), extendWith: "copy" })
      .raw()
      .toBuffer({ resolveWithObject: true });
    bg = await sharp(small.data, { raw: { width: small.info.width, height: small.info.height, channels: 3 } })
      .blur(10)
      .modulate({ brightness: 0.6, saturation: 0.9 })
      .resize(PW, PH, { fit: "fill", kernel: "cubic" })
      .jpeg({ quality: 90 })
      .toBuffer();
  }

  // alpha: 1 inside, a ramp towards each photo edge that lies inside the plate (those are the edges next to a gap)
  const rampL = left > 0, rampR = left + fw < PW, rampT = top > 0, rampB = top + fh < PH;
  let fg: Buffer;
  if (rampL || rampR || rampT || rampB) {
    const rgba = Buffer.alloc(fw * fh * 4);
    for (let y = 0; y < fh; y++) {
      const ay = Math.min(rampT ? y / FEATHER : 1, rampB ? (fh - 1 - y) / FEATHER : 1);
      for (let x = 0; x < fw; x++) {
        const a = Math.max(0, Math.min(1, ay, rampL ? x / FEATHER : 1, rampR ? (fw - 1 - x) / FEATHER : 1));
        const i = (y * fw + x) * 4;
        const j = (y * fw + x) * 3;
        rgba[i] = fgRaw[j];
        rgba[i + 1] = fgRaw[j + 1];
        rgba[i + 2] = fgRaw[j + 2];
        rgba[i + 3] = Math.round(a * 255);
      }
    }
    fg = await sharp(rgba, { raw: { width: fw, height: fh, channels: 4 } }).png().toBuffer();
  } else {
    fg = await sharp(fgRaw, { raw: { width: fw, height: fh, channels: 3 } }).png().toBuffer();
  }
  const base = bg ? sharp(bg) : sharp({ create: { width: PW, height: PH, channels: 3, background: "#000" } });
  await base
    .composite([{ input: fg, left: Math.max(0, left), top: Math.max(0, top) }])
    .jpeg({ quality: 92 })
    .toFile(outPath);
}
