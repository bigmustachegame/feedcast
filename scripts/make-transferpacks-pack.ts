// Keys the white background out of the user's pack artwork (brand/transferpacks/pack-src.jpeg: dark foil pack with crimped zig-zag top
// and bottom on a plain white background) and writes brand/transferpacks/pack.png, a tight crop with a transparent background.
//
// A colour key would also eat the white logo, so the background is found by flood fill from the image border over near-white pixels:
// only white that touches the border is background, the white inside the pack (the logo) is never reached. The anti-aliased edge
// pixels (a 3 px band next to the background) are un-mixed from white: alpha = (255 - L) / (255 - L_inside), colour = (P - (1-alpha)*255) / alpha,
// so the zig-zag crimp keeps a clean edge with no white halo.
//   npx tsx scripts/make-transferpacks-pack.ts

import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import sharp from "sharp";
import { REPO_ROOT } from "../src/config.js";

const dir = resolve(REPO_ROOT, "brand/transferpacks");
const NEAR_WHITE = 232;
const BAND = 3;

const { data, info } = await sharp(resolve(dir, "pack-src.jpeg")).removeAlpha().raw().toBuffer({ resolveWithObject: true });
const { width: W, height: H } = info;
const N = W * H;
const lum = (i: number) => 0.299 * data[i * 3] + 0.587 * data[i * 3 + 1] + 0.114 * data[i * 3 + 2];
const white = (i: number) => Math.min(data[i * 3], data[i * 3 + 1], data[i * 3 + 2]) >= NEAR_WHITE;

// background = near-white pixels connected to the border
const bg = new Uint8Array(N);
const stack: number[] = [];
const push = (x: number, y: number) => {
  if (x < 0 || y < 0 || x >= W || y >= H) return;
  const i = y * W + x;
  if (bg[i] || !white(i)) return;
  bg[i] = 1;
  stack.push(i);
};
for (let x = 0; x < W; x++) {
  push(x, 0);
  push(x, H - 1);
}
for (let y = 0; y < H; y++) {
  push(0, y);
  push(W - 1, y);
}
while (stack.length) {
  const i = stack.pop()!;
  const x = i % W;
  const y = (i / W) | 0;
  push(x + 1, y);
  push(x - 1, y);
  push(x, y + 1);
  push(x, y - 1);
}

// distance (Chebyshev, up to BAND + 3) of every foreground pixel from the background
const dist = new Uint8Array(N).fill(255);
let frontier: number[] = [];
for (let i = 0; i < N; i++) if (bg[i]) {
  dist[i] = 0;
  frontier.push(i);
}
for (let d = 1; d <= BAND + 3; d++) {
  const next: number[] = [];
  for (const i of frontier) {
    const x = i % W;
    const y = (i / W) | 0;
    for (let dy = -1; dy <= 1; dy++)
      for (let dx = -1; dx <= 1; dx++) {
        const xx = x + dx;
        const yy = y + dy;
        if (xx < 0 || yy < 0 || xx >= W || yy >= H) continue;
        const j = yy * W + xx;
        if (dist[j] === 255) {
          dist[j] = d;
          next.push(j);
        }
      }
  }
  frontier = next;
}

// luminance of the pack just inside the edge: mean of the pixels BAND+1 .. BAND+3 px from the background, around each edge pixel (box 15x15)
const inside = new Float32Array(N);
const insideN = new Float32Array(N);
for (let i = 0; i < N; i++) if (dist[i] > BAND && dist[i] <= BAND + 3) {
  inside[i] = lum(i);
  insideN[i] = 1;
}
const integral = (a: Float32Array) => {
  const s = new Float64Array((W + 1) * (H + 1));
  for (let y = 0; y < H; y++) {
    let row = 0;
    for (let x = 0; x < W; x++) {
      row += a[y * W + x];
      s[(y + 1) * (W + 1) + x + 1] = s[y * (W + 1) + x + 1] + row;
    }
  }
  return s;
};
const sI = integral(inside);
const sN = integral(insideN);
const box = (s: Float64Array, x: number, y: number, r: number) => {
  const x0 = Math.max(0, x - r);
  const y0 = Math.max(0, y - r);
  const x1 = Math.min(W, x + r + 1);
  const y1 = Math.min(H, y + r + 1);
  return s[y1 * (W + 1) + x1] - s[y0 * (W + 1) + x1] - s[y1 * (W + 1) + x0] + s[y0 * (W + 1) + x0];
};

const out = Buffer.alloc(N * 4);
let x0 = W;
let x1 = 0;
let y0 = H;
let y1 = 0;
for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x++) {
    const i = y * W + x;
    if (bg[i]) continue;
    let a = 1;
    let r = data[i * 3];
    let g = data[i * 3 + 1];
    let b = data[i * 3 + 2];
    if (dist[i] <= BAND) {
      let r2 = 7;
      let n = box(sN, x, y, r2);
      while (n < 4 && r2 < 40) n = box(sN, x, y, (r2 += 6));
      const lin = n > 0 ? box(sI, x, y, r2) / n : 60;
      a = Math.min(1, Math.max(0, (255 - lum(i)) / Math.max(40, 255 - lin)));
      if (a < 0.02) continue;
      r = Math.min(255, Math.max(0, (r - (1 - a) * 255) / a));
      g = Math.min(255, Math.max(0, (g - (1 - a) * 255) / a));
      b = Math.min(255, Math.max(0, (b - (1 - a) * 255) / a));
    }
    out[i * 4] = Math.round(r);
    out[i * 4 + 1] = Math.round(g);
    out[i * 4 + 2] = Math.round(b);
    out[i * 4 + 3] = Math.round(a * 255);
    if (a > 0.5) {
      x0 = Math.min(x0, x);
      x1 = Math.max(x1, x);
      y0 = Math.min(y0, y);
      y1 = Math.max(y1, y);
    }
  }
}
const pad = 1;
const crop = { left: Math.max(0, x0 - pad), top: Math.max(0, y0 - pad), width: Math.min(W, x1 + pad + 1) - Math.max(0, x0 - pad), height: Math.min(H, y1 + pad + 1) - Math.max(0, y0 - pad) };
const buf = await sharp(out, { raw: { width: W, height: H, channels: 4 } }).extract(crop).png({ compressionLevel: 9 }).toBuffer();
writeFileSync(resolve(dir, "pack.png"), buf);
console.log(`pack.png ${crop.width}x${crop.height} (cut from ${W}x${H} at ${crop.left},${crop.top}); ${(buf.length / 1024).toFixed(0)} KB`);
