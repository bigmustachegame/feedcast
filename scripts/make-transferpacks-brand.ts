// Derives the transparent logo files of @transferpacks from the official logo (brand/transferpacks/logo.jpeg, white shield monogram
// with a yellow-to-cyan arrow, TRANSFER white + PACKS amber, on black):
//   logo-full.png   emblem + wordmark          emblem.png   the shield with the arrow          wordmark.png   TRANSFERPACKS
//   profile-1080.png / profile-emblem-1080.png   1080x1080 profile pictures (Instagram, Threads), logo centred inside a circular crop
// The black background is keyed out by luminance (alpha = brightness of the brightest channel, colour divided by that alpha), so
// anti-aliased edges are clean with no dark fringe and the colours are exactly the logo's. The JPEG is upscaled 2x first (Lanczos).
//   npx tsx scripts/make-transferpacks-brand.ts

import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import sharp from "sharp";
import { REPO_ROOT } from "../src/config.js";

const dir = resolve(REPO_ROOT, "brand/transferpacks");
const SCALE = 2;
/** Below LOW the pixel is background (JPEG noise); from FULL up it is solid. In between it is an anti-aliased edge. */
const LOW = 12;
const FULL = 190;

const src = await sharp(resolve(dir, "logo.jpeg")).resize(1024 * SCALE, 1024 * SCALE, { kernel: "lanczos3" }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
const { width: W, height: H } = src.info;
const rgba = Buffer.alloc(W * H * 4);
for (let i = 0; i < W * H; i++) {
  const r = src.data[i * 3];
  const g = src.data[i * 3 + 1];
  const b = src.data[i * 3 + 2];
  const m = Math.max(r, g, b);
  const a = Math.min(1, Math.max(0, (m - LOW) / (FULL - LOW)));
  if (a <= 0) continue;
  // premultiplied-over-black colour divided by the alpha: the edge of a white shape stays white, a yellow one stays yellow
  rgba[i * 4] = Math.min(255, Math.round(r / a));
  rgba[i * 4 + 1] = Math.min(255, Math.round(g / a));
  rgba[i * 4 + 2] = Math.min(255, Math.round(b / a));
  rgba[i * 4 + 3] = Math.round(a * 255);
}
const keyed = await sharp(rgba, { raw: { width: W, height: H, channels: 4 } }).png().toBuffer();

/** Bounds of the opaque-ish pixels inside a rectangle of the 1x logo coordinates. */
const crop = async (x0: number, y0: number, x1: number, y1: number, pad: number) => {
  const left = x0 * SCALE;
  const top = y0 * SCALE;
  const piece = await sharp(keyed).extract({ left, top, width: (x1 - x0) * SCALE, height: (y1 - y0) * SCALE }).png().toBuffer();
  const { info } = await sharp(piece).trim({ threshold: 8 }).toBuffer({ resolveWithObject: true });
  const ox = left + Math.abs(info.trimOffsetLeft ?? 0);
  const oy = top + Math.abs(info.trimOffsetTop ?? 0);
  return sharp(keyed)
    .extract({ left: ox - pad, top: oy - pad, width: info.width + 2 * pad, height: info.height + 2 * pad })
    .png()
    .toBuffer();
};

// 1x coordinates of the source: the emblem is above y 660, the wordmark below y 670
const full = await crop(200, 250, 830, 780, 8);
const emblem = await crop(300, 250, 720, 660, 8);
const wordmark = await crop(200, 670, 830, 780, 8);
const out: Record<string, Buffer> = { "logo-full.png": full, "emblem.png": emblem, "wordmark.png": wordmark };

/** Profile picture: pure black square, the logo centred (by its box) and small enough for a circular crop (the whole box inside a 80 % circle). */
async function profile(logo: Buffer): Promise<Buffer> {
  const meta = await sharp(logo).metadata();
  const diag = Math.hypot(meta.width!, meta.height!);
  const scale = (1080 * 0.74) / diag;
  const w = Math.round(meta.width! * scale);
  const h = Math.round(meta.height! * scale);
  const img = await sharp(logo).resize(w, h, { kernel: "lanczos3" }).png().toBuffer();
  return sharp({ create: { width: 1080, height: 1080, channels: 3, background: "#000000" } })
    .composite([{ input: img, left: Math.round((1080 - w) / 2), top: Math.round((1080 - h) / 2) }])
    .png()
    .toBuffer();
}
out["profile-1080.png"] = await profile(full);
out["profile-emblem-1080.png"] = await profile(emblem);

for (const [name, buf] of Object.entries(out)) {
  writeFileSync(resolve(dir, name), buf);
  const m = await sharp(buf).metadata();
  console.log(`${name} ${m.width}x${m.height}`);
}
