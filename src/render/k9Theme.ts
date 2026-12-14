// "k9-card" theme of the @transferpacks Reel: a red + black ink-illustration look (bold black outlines, flat two-tone shading, halftone dots, offset
// ink shadows, cream highlights) instead of the amber/gold theme of transferCardLayers.ts and transferCardPack.ts. It is switched on with the env
// variable TP_THEME=k9 (see isK9Theme); without it nothing in this file is used.
//
// Everything is drawn ONCE as transparent PNG layers (SVG through resvg, sharp for pictures), exactly like the default theme, so ffmpeg only moves
// and fades them (transferCard.ts: prepareK9Card builds the same TcAssets as the default theme). Card pieces are in CARD-LOCAL coordinates (the card's
// top-left is 0,0, size CARD.w x CARD.h); the Reel adds CARD.x / CARD.y. The same pieces are composed into one still by k9CardStill.
//
// Palette: red, deep red, black and a cream for highlights and readable text. Nothing else (no gold, no stage colours: the deal stage shows in the
// stage badge, the 5-box meter and how loud the light effects are).
//
// Portraits: the card shows an ink-style player portrait (transparent PNG). Where it comes from is k9FacePath: a cache directory keyed by the FM
// uid (TP_K9_ASSETS, default .k9-samples/cache). Club crests are passed in as files (never copied into the repo).

import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import sharp, { type OverlayOptions } from "sharp";
import { REPO_ROOT } from "../config.js";
import { badgeSvg, clubBadge } from "./clubBadge.js";
import { STAGE_THEMES, DEAL_STAGES, stageIndex, type DealStage } from "./dealStage.js";
import { CARD, CORNER, GLOW_PAD, H, PACK, TAU, W, roundRect, star, svgPng, type CardContent, type Drawn } from "./transferCardLayers.js";

/** True when the Reel is rendered in the k9 theme (env TP_THEME=k9). Read on every call, so a script may set it before rendering. */
export const isK9Theme = (): boolean => process.env.TP_THEME === "k9";

export const K9 = { red: "#E10600", deep: "#7A0000", black: "#0A0A0A", cream: "#F4EDE0", ink2: "#1C1C1C", mute: "#B9B09F" };

// --- portrait source ------------------------------------------------------------------------------------------------------------------

/** Directory of the ink-style portraits: `<uid>.cut.png` per FM uid. TP_K9_ASSETS points it at a private cache outside the repository. */
export const k9AssetsDir = (): string => (process.env.TP_K9_ASSETS ? resolve(process.env.TP_K9_ASSETS) : resolve(REPO_ROOT, ".k9-samples/cache"));

/** The cached k9 portrait (transparent PNG) of a player, or null when none was made yet. */
export function k9FacePath(uid: string | number, dir: string = k9AssetsDir()): string | null {
  const file = resolve(dir, `${uid}.cut.png`);
  return existsSync(file) ? file : null;
}

// --- text and shapes --------------------------------------------------------------------------------------------------------------------

const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const uri = (b: Buffer) => `data:image/png;base64,${b.toString("base64")}`;

interface TextOpts {
  size: number;
  fill?: string;
  stroke?: string;
  sw?: number;
  anchor?: "start" | "middle" | "end";
  family?: "Bebas Neue" | "Figtree";
  ls?: number;
  /** offset ink shadow */
  shadow?: { dx: number; dy: number; hex?: string };
  transform?: string;
}
/** SVG text with an optional black ink stroke (painted under the fill) and an offset ink shadow. */
export function T(x: number, y: number, text: string, o: TextOpts): string {
  const attrs = (fill: string, stroke?: string, sw?: number) =>
    `font-family="${o.family ?? "Bebas Neue"}" font-size="${o.size}" ${o.family === "Figtree" ? 'font-weight="700"' : ""} letter-spacing="${o.ls ?? 0}" text-anchor="${o.anchor ?? "middle"}" fill="${fill}" ${stroke ? `stroke="${stroke}" stroke-width="${sw}" stroke-linejoin="round" paint-order="stroke"` : ""}`;
  const sh = o.shadow ? `<text x="${x + o.shadow.dx}" y="${y + o.shadow.dy}" ${attrs(o.shadow.hex ?? K9.black, o.shadow.hex ?? K9.black, (o.sw ?? 0) || 2)}>${esc(text)}</text>` : "";
  const main = `<text x="${x}" y="${y}" ${attrs(o.fill ?? K9.cream, o.stroke, o.sw)}>${esc(text)}</text>`;
  return o.transform ? `<g transform="${o.transform}">${sh}${main}</g>` : sh + main;
}
/** Largest Bebas size (up to maxSize) at which `text` fits `maxW` px (Bebas is about 0.43 em per letter). */
export const bebasSize = (text: string, maxW: number, maxSize: number) => Math.min(maxSize, Math.floor(maxW / (text.length * 0.43 + 0.001)));

/** Rays from (cx, cy) as alternating wedges. */
function rays(cx: number, cy: number, n: number, r: number, fillA: string, fillB: string): string {
  const out: string[] = [];
  for (let i = 0; i < n; i++) {
    const a0 = (i / n) * TAU + 0.07;
    const a1 = ((i + 1) / n) * TAU + 0.07;
    out.push(`<path d="M${cx},${cy} L${(cx + Math.cos(a0) * r).toFixed(1)},${(cy + Math.sin(a0) * r).toFixed(1)} L${(cx + Math.cos(a1) * r).toFixed(1)},${(cy + Math.sin(a1) * r).toFixed(1)} Z" fill="${i % 2 ? fillA : fillB}"/>`);
  }
  return out.join("");
}

/** Halftone dots that fade toward the centre of a region: defs (pattern, gradient, mask). Draw it with htRect. */
const halftone = (id: string, w: number, h: number, cx: number, cy: number, r: number, hex: string, dot = 5.5, step = 22) =>
  `<pattern id="${id}p" width="${step}" height="${step}" patternUnits="userSpaceOnUse" patternTransform="rotate(30)"><circle cx="${step / 2}" cy="${step / 2}" r="${dot}" fill="${hex}"/></pattern>
   <radialGradient id="${id}g" cx="${cx}" cy="${cy}" r="${r}" gradientUnits="userSpaceOnUse"><stop offset="0.35" stop-color="#000"/><stop offset="1" stop-color="#fff"/></radialGradient>
   <mask id="${id}m"><rect width="${w}" height="${h}" fill="url(#${id}g)"/></mask>`;
const htRect = (id: string, w: number, h: number, opacity = 1) => `<rect width="${w}" height="${h}" fill="url(#${id}p)" mask="url(#${id}m)" opacity="${opacity}"/>`;

/** Thick brand frame of a card: black ink border with a cream hairline inside. */
const frame = (w: number, h: number) =>
  `<path d="${roundRect(w, h, CORNER)}" fill="none" stroke="${K9.black}" stroke-width="28"/>
   <path d="${roundRect(w - 44, h - 44, CORNER - 14, 22, 22)}" fill="none" stroke="${K9.cream}" stroke-width="3.5" opacity="0.9"/>`;

const chevronTile = (id: string, a: string, b: string, sw = 12) =>
  `<pattern id="${id}" width="80" height="100" patternUnits="userSpaceOnUse" patternTransform="rotate(-18)"><path d="M0,8 L40,48 L80,8" fill="none" stroke="${a}" stroke-width="${sw}"/><path d="M0,58 L40,98 L80,58" fill="none" stroke="${b}" stroke-width="${sw}"/></pattern>`;

/** Bold brand arrow (red, black ink, cream rim) centred on (cx, cy); `k` scales it. Returns the outline path too (for clipping). */
const arrowPath = (cx: number, cy: number, k: number) => `M${cx - 92 * k},${cy - 24 * k} H${cx + 14 * k} V${cy - 56 * k} L${cx + 96 * k},${cy} L${cx + 14 * k},${cy + 56 * k} V${cy + 24 * k} H${cx - 92 * k} Z`;
function bigArrow(cx: number, cy: number, k: number): string {
  const p = arrowPath(cx, cy, k);
  return `<path d="${p}" fill="${K9.black}" stroke="${K9.cream}" stroke-width="${22 * k}" stroke-linejoin="round"/><path d="${p}" fill="${K9.black}" stroke="${K9.black}" stroke-width="${12 * k}" stroke-linejoin="round"/><path d="${p}" fill="${K9.red}"/>`;
}

function starburst(cx: number, cy: number, n: number, ro: number, ri: number): string {
  const pts: string[] = [];
  for (let i = 0; i < n * 2; i++) {
    const a = (i / (n * 2)) * TAU - Math.PI / 2;
    const r = i % 2 ? ri : ro;
    pts.push(`${(cx + Math.cos(a) * r).toFixed(1)},${(cy + Math.sin(a) * r).toFixed(1)}`);
  }
  return pts.join(" ");
}

/** Slanted slab with an ink outline, an offset shadow and one line of Bebas text. */
function slab(x: number, y: number, w: number, h: number, fill: string, text: string, textFill: string, size: number, angle = -3, rim = K9.black): string {
  const sk = h * 0.18;
  const pts = `${x},${y + h} ${x + sk},${y} ${x + w + sk},${y} ${x + w},${y + h}`;
  return `<g transform="rotate(${angle} ${x + w / 2} ${y + h / 2})">
    <polygon points="${pts}" fill="${K9.black}" stroke="${K9.black}" stroke-width="16" stroke-linejoin="round" transform="translate(9,11)"/>
    <polygon points="${pts}" fill="${fill}" stroke="${rim}" stroke-width="14" stroke-linejoin="round"/>
    ${T(x + w / 2 + sk / 2, y + h * 0.5 + size * 0.34, text, { size, fill: textFill, stroke: K9.black, sw: 12, ls: 3, shadow: { dx: 6, dy: 7 } })}
  </g>`;
}

/** The brand wordmark plate, ONE word "TRANSFERPACKS": black slanted plate, cream rim and type. Same treatment on the pack and on the card back. Centred on `cx`, top at `y`. */
const wordmark = (cx: number, y: number, w: number, h: number, size: number) => slab(cx - w / 2 - (h * 0.18) / 2, y, w, h, K9.black, "TRANSFERPACKS", K9.cream, size, -3, K9.cream);

/** A card-local layer: `inner` is SVG in card coordinates, cut to the rectangle (x, y, w, h). */
function layerOf(x: number, y: number, w: number, h: number, inner: string, defs = ""): Drawn {
  return { buf: svgPng(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="${x} ${y} ${w} ${h}"><defs>${defs}</defs>${inner}</svg>`), x, y, w, h };
}

// --- ink stickers (picture + black outline) ---------------------------------------------------------------------------------------------

/** sharp applies threshold() before blur() whatever the call order, so edges are cut by hand: blur a 1-channel buffer, then a linear ramp lo..hi -> 0..255. */
async function blurRamp(buf: Buffer, w: number, h: number, sigma: number, lo: number, hi: number): Promise<Buffer> {
  const blurred = await sharp(buf, { raw: { width: w, height: h, channels: 1 } }).blur(Math.max(0.3, sigma)).toColourspace("b-w").raw().toBuffer();
  const out = Buffer.alloc(w * h);
  for (let i = 0; i < out.length; i++) out[i] = Math.max(0, Math.min(255, ((blurred[i] - lo) * 255) / (hi - lo)));
  return out;
}
const soften = (buf: Buffer, w: number, h: number, sigma: number) => sharp(buf, { raw: { width: w, height: h, channels: 1 } }).blur(sigma).toColourspace("b-w").raw().toBuffer();

/** Grey mask (255 inside) of `alpha` grown by about r px (gaussian blur + low cut-off, then a hair of blur for anti-aliasing). */
async function growMask(alpha: Buffer, w: number, h: number, r: number): Promise<Buffer> {
  if (r <= 0) return sharp(alpha, { raw: { width: w, height: h, channels: 1 } }).png().toBuffer();
  const mask = await blurRamp(alpha, w, h, r / 1.65, 6, 18);
  return sharp(await soften(mask, w, h, 0.7), { raw: { width: w, height: h, channels: 1 } }).png().toBuffer();
}
const solid = (w: number, h: number, hex: string, mask: Buffer) => sharp({ create: { width: w, height: h, channels: 3, background: hex } }).joinChannel(mask).png().toBuffer();

/**
 * Ink sticker of an RGBA picture: optional cream sticker rim, then a black ink outline, then the picture. Returns a PNG padded by the outline so
 * nothing is cut. `ink` and `rim` are widths in px.
 */
export async function inkSticker(src: Buffer, opts: { ink: number; rim?: number; inner?: number; shadow?: { dx: number; dy: number; hex: string } }): Promise<{ buf: Buffer; pad: number; w: number; h: number }> {
  const meta = await sharp(src).metadata();
  const inner = opts.inner ?? 0;
  const rim = (opts.rim ?? 0) + inner;
  const pad = opts.ink + rim + 4 + Math.max(Math.abs(opts.shadow?.dx ?? 0), Math.abs(opts.shadow?.dy ?? 0));
  const w = meta.width! + 2 * pad;
  const h = meta.height! + 2 * pad;
  const padded = await sharp(src).ensureAlpha().extend({ top: pad, bottom: pad, left: pad, right: pad, background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer();
  const alpha = await sharp(padded).extractChannel(3).raw().toBuffer();
  const layers: OverlayOptions[] = [];
  if (opts.shadow) {
    const m = await growMask(alpha, w, h, opts.ink + rim);
    layers.push({ input: await solid(w, h, opts.shadow.hex, m), left: opts.shadow.dx, top: opts.shadow.dy });
  }
  layers.push({ input: await solid(w, h, K9.black, await growMask(alpha, w, h, opts.ink + rim)) });
  if (rim > 0) layers.push({ input: await solid(w, h, K9.cream, await growMask(alpha, w, h, rim)) });
  // light-on-transparent crests: a black inner ring between the crest and the cream rim, so a white crest does not melt into the rim
  if (inner > 0) layers.push({ input: await solid(w, h, K9.black, await growMask(alpha, w, h, inner)) });
  layers.push({ input: padded });
  const buf = await sharp({ create: { width: w, height: h, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).composite(layers).png().toBuffer();
  return { buf, pad, w, h };
}

/** Bounding box of the pixels with alpha above `thr`, cut out. */
export async function cropToAlpha(buf: Buffer, thr = 12): Promise<Buffer> {
  const { data, info } = await sharp(buf).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  let x0 = info.width, y0 = info.height, x1 = -1, y1 = -1;
  for (let y = 0; y < info.height; y++)
    for (let x = 0; x < info.width; x++)
      if (data[(y * info.width + x) * 4 + 3] > thr) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
  if (x1 < 0) return buf;
  return sharp(buf).extract({ left: x0, top: y0, width: x1 - x0 + 1, height: y1 - y0 + 1 }).png().toBuffer();
}

/**
 * A club crest as an ink sticker (cream rim + black outline), fitted into a `box` px square. `src` is a crest PNG path (clubCrest.ts, or FM logos
 * in a local sample); without it the stand-in shield of clubBadge.ts is drawn. A light, one-coloured crest on a black badge (`onDark`) needs no
 * sticker, it already contrasts.
 */
export async function crestSticker(src: string | undefined, club: string, box: number, ink = 7, rim = 9, onDark = false): Promise<{ buf: Buffer; w: number; h: number }> {
  const raw =
    src && existsSync(src)
      ? readFileSync(src)
      : svgPng(`<svg xmlns="http://www.w3.org/2000/svg" width="288" height="344" viewBox="0 0 72 86">${badgeSvg(clubBadge(club), "k9", K9.cream)}</svg>`);
  const fit = await sharp(await cropToAlpha(raw)).resize(box, box, { fit: "inside", kernel: "lanczos3" }).png().toBuffer();
  const { data } = await sharp(fit).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  let n = 0, lum = 0, spread = 0;
  for (let i = 0; i < data.length; i += 4)
    if (data[i + 3] > 200) {
      n++;
      lum += (data[i] + data[i + 1] + data[i + 2]) / 3;
      spread += Math.max(data[i], data[i + 1], data[i + 2]) - Math.min(data[i], data[i + 1], data[i + 2]);
    }
  const lightMono = n > 0 && lum / n > 215 && spread / n < 18;
  if (onDark && lightMono) {
    const m = await sharp(fit).metadata();
    return { buf: fit, w: m.width!, h: m.height! };
  }
  const s = await inkSticker(fit, { ink, rim, inner: lightMono ? 10 : 0 });
  return { buf: s.buf, w: s.w, h: s.h };
}

// --- card geometry (card-local) -----------------------------------------------------------------------------------------------------------

const CW = CARD.w;
const CH = CARD.h;
/** The slanted name band: corners a (left top), b (right top), c (right bottom), d (left bottom). */
const BAND = { a: [-12, 716], b: [CW + 12, 658], c: [CW + 12, 800], d: [-12, 858] };
const BAND_ANGLE = (Math.atan2(BAND.b[1] - BAND.a[1], BAND.b[0] - BAND.a[0]) * 180) / Math.PI;
const BAND_MID_Y = (BAND.a[1] + BAND.b[1] + BAND.c[1] + BAND.d[1]) / 4;
/** Transfer row: crest centres and the row's vertical centre. */
const ROW = { cy: 956, lx: 196, rx: CW - 196, crest: 150 };
const STATS_Y = { numbers: 1184, labels: 1210 };

/** Card-local rectangles of the animated parts (the Reel adds CARD.x / CARD.y). */
export const K9_LAY = {
  arrow: { x: ROW.lx + 150, y: ROW.cy - 80, w: ROW.rx - ROW.lx - 300, h: 160 },
  stats: { x: 60, y: 1110, w: CW - 120, h: 120 },
};

// --- background, beams, effects -----------------------------------------------------------------------------------------------------------

/** Dark stage with a red spot behind the card, faint rays, halftone dots toward the edges and a vignette. 1160x2000 so it can shake. */
export function k9BackgroundPng(): Buffer {
  const bw = W + 80;
  const bh = H + 80;
  return svgPng(`<svg xmlns="http://www.w3.org/2000/svg" width="${bw}" height="${bh}" viewBox="0 0 ${bw} ${bh}"><defs>
    ${halftone("bg", bw, bh, 580, 980, 1250, K9.deep, 8, 30)}
    <radialGradient id="spot" cx="580" cy="860" r="860" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="${K9.red}" stop-opacity="0.5"/><stop offset="0.5" stop-color="${K9.deep}" stop-opacity="0.28"/><stop offset="1" stop-color="#000" stop-opacity="0"/></radialGradient>
    <radialGradient id="vig" cx="580" cy="1000" r="1250" gradientUnits="userSpaceOnUse"><stop offset="0.5" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity="0.8"/></radialGradient>
  </defs>
  <rect width="${bw}" height="${bh}" fill="${K9.black}"/>
  ${rays(580, 900, 26, 2400, "#160000", "#0A0A0A")}
  <rect width="${bw}" height="${bh}" fill="url(#spot)"/>
  ${htRect("bg", bw, bh, 0.55)}
  <rect width="${bw}" height="${bh}" fill="url(#vig)"/></svg>`);
}

/** Stage-light cones in red (the default theme's cool floodlights), separate so ffmpeg can drift it. 1400 wide. */
export function k9BeamsPng(): Buffer {
  const bw = 1400;
  const cones = [
    { x: 210, sp: 190, tilt: 120, o: 0.2 },
    { x: 520, sp: 150, tilt: 60, o: 0.15 },
    { x: 880, sp: 150, tilt: -60, o: 0.15 },
    { x: 1190, sp: 190, tilt: -120, o: 0.2 },
  ];
  const poly = cones.map((c) => `<polygon points="${c.x - 14},-30 ${c.x + 14},-30 ${c.x + c.tilt + c.sp},1500 ${c.x + c.tilt - c.sp},1500" fill="url(#beam)" opacity="${c.o}"/>`).join("");
  const lamps = cones.map((c) => `<circle cx="${c.x}" cy="6" r="22" fill="${K9.cream}" opacity="0.85" filter="url(#b8)"/><circle cx="${c.x}" cy="6" r="64" fill="${K9.red}" opacity="0.35" filter="url(#b30)"/>`).join("");
  return svgPng(`<svg xmlns="http://www.w3.org/2000/svg" width="${bw}" height="${H}" viewBox="0 0 ${bw} ${H}">
  <defs>
    <linearGradient id="beam" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${K9.cream}" stop-opacity="0.9"/><stop offset="0.5" stop-color="${K9.red}" stop-opacity="0.35"/><stop offset="1" stop-color="${K9.red}" stop-opacity="0"/></linearGradient>
    <filter id="blur" x="-30%" y="-10%" width="160%" height="120%"><feGaussianBlur stdDeviation="22"/></filter>
    <filter id="b8" x="-300%" y="-300%" width="700%" height="700%"><feGaussianBlur stdDeviation="8"/></filter>
    <filter id="b30" x="-300%" y="-300%" width="700%" height="700%"><feGaussianBlur stdDeviation="30"/></filter>
  </defs><g filter="url(#blur)">${poly}</g>${lamps}</svg>`);
}

/** Radial flash, cream in the middle and red at the edge. Full canvas. */
export function k9FlashPng(cx: number, cy: number): Buffer {
  return svgPng(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><defs><radialGradient id="f" cx="${cx}" cy="${cy}" r="1000" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#fff" stop-opacity="0.8"/><stop offset="0.35" stop-color="${K9.cream}" stop-opacity="0.3"/><stop offset="0.7" stop-color="${K9.red}" stop-opacity="0.1"/><stop offset="1" stop-color="${K9.red}" stop-opacity="0"/></radialGradient></defs><rect width="${W}" height="${H}" fill="url(#f)"/></svg>`);
}

/** Points along the card edge with outward normals, on a canvas padded by GLOW_PAD. */
function edgePoints(step: number): { x: number; y: number; nx: number; ny: number }[] {
  const e = CORNER + 24;
  const pts: { x: number; y: number; nx: number; ny: number }[] = [];
  for (let x = e; x <= CW - e; x += step) pts.push({ x: GLOW_PAD + x, y: GLOW_PAD + CH, nx: 0, ny: 1 });
  for (let y = e; y <= CH - e; y += step) pts.push({ x: GLOW_PAD, y: GLOW_PAD + y, nx: -1, ny: 0 });
  for (let y = e; y <= CH - e; y += step) pts.push({ x: GLOW_PAD + CW, y: GLOW_PAD + y, nx: 1, ny: 0 });
  for (let x = e; x <= CW - e; x += step * 1.3) pts.push({ x: GLOW_PAD + x, y: GLOW_PAD, nx: 0, ny: -1 });
  return pts;
}

function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Looping light effects around the card (same canvas as the card layer), `frames` frames that loop seamlessly, clipped to the OUTSIDE of the card.
 * Red glow plus cream and red sparkles; the hotter the stage, the stronger the glow and the more sparks (a few rising ink "flames" at HOT).
 */
export function k9StageFxFrames(stage: DealStage, frames: number): Buffer[] {
  const cw = CW + 2 * GLOW_PAD;
  const ch = CH + 2 * GLOW_PAD;
  const s = stageIndex(stage);
  const edge = edgePoints(46);
  const outside = `M0,0 H${cw} V${ch} H0 Z ${roundRect(CW, CH, CORNER, GLOW_PAD, GLOW_PAD)}`;
  const nSparks = [8, 12, 22, 16, 40][s];
  const out: Buffer[] = [];
  for (let k = 0; k < frames; k++) {
    const ph = (k / frames) * TAU;
    const parts: string[] = [];
    const glowO = 0.22 + 0.1 * s + (0.1 + 0.02 * s) * Math.sin(ph);
    parts.push(`<path d="${roundRect(CW, CH, CORNER)}" transform="translate(${GLOW_PAD},${GLOW_PAD})" fill="none" stroke="${K9.red}" stroke-width="${10 + 2 * s}" opacity="${glowO.toFixed(3)}" filter="url(#g)" stroke-linejoin="round"/>`);
    const r = rng(11 + s);
    for (let i = 0; i < nSparks; i++) {
      const p = edge[Math.floor(r() * edge.length)];
      const reach = 6 + r() * 54;
      const o = Math.max(0, Math.sin(ph + r() * TAU)) ** 2;
      parts.push(star(p.x + p.nx * reach + (r() - 0.5) * 16, p.y + p.ny * reach + (r() - 0.5) * 16, 7 + r() * (s >= 3 ? 16 : 11), i % 3 ? K9.cream : K9.red, o));
    }
    if (stage === "hot") {
      const rf = rng(77);
      for (let i = 0; i < 18; i++) {
        const p = edge[Math.floor(rf() * edge.length)];
        const life = (k / frames + rf()) % 1;
        const hgt = 26 + rf() * 38;
        const bx = p.x + p.nx * life * 40;
        const by = p.y + p.ny * life * 40 - life * 50;
        parts.push(`<path d="M${bx - 9},${by} Q${bx - 4},${by - hgt * 0.6} ${bx},${by - hgt} Q${bx + 4},${by - hgt * 0.6} ${bx + 9},${by} Z" fill="${i % 2 ? K9.red : K9.deep}" stroke="${K9.black}" stroke-width="3" opacity="${(Math.sin(Math.PI * life) * 0.95).toFixed(3)}"/>`);
      }
    }
    out.push(svgPng(`<svg xmlns="http://www.w3.org/2000/svg" width="${cw}" height="${ch}" viewBox="0 0 ${cw} ${ch}"><defs><filter id="g" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="12"/></filter><clipPath id="out"><path clip-rule="evenodd" d="${outside}"/></clipPath></defs><g clip-path="url(#out)">${parts.join("")}</g></svg>`));
  }
  return out;
}

/** Light sweep across the card (cream band with a red fringe), clipped to the card shape; `frames` frames, left to right. */
export function k9ShimmerFrames(frames: number, strength = 1): Buffer[] {
  const out: Buffer[] = [];
  for (let k = 0; k < frames; k++) {
    const q = (k + 0.5) / frames;
    const e = 1 - Math.pow(1 - q, 3);
    const cx = -260 + (e * 0.35 + q * 0.65) * (CW + 520);
    const bw = 210;
    const sk = 300;
    const pts = (a: number) => `${cx - a},0 ${cx + a},0 ${cx + a - sk},${CH} ${cx - a - sk},${CH}`;
    out.push(
      svgPng(`<svg xmlns="http://www.w3.org/2000/svg" width="${CW}" height="${CH}" viewBox="0 0 ${CW} ${CH}">
  <defs><linearGradient id="band" gradientUnits="userSpaceOnUse" x1="${cx - bw}" y1="0" x2="${cx + bw}" y2="0"><stop offset="0" stop-color="${K9.red}" stop-opacity="0"/><stop offset="0.3" stop-color="${K9.red}" stop-opacity="0.18"/><stop offset="0.5" stop-color="${K9.cream}" stop-opacity="0.5"/><stop offset="0.7" stop-color="${K9.red}" stop-opacity="0.18"/><stop offset="1" stop-color="${K9.red}" stop-opacity="0"/></linearGradient><clipPath id="c"><path d="${roundRect(CW, CH, CORNER)}"/></clipPath></defs>
  <g clip-path="url(#c)" opacity="${strength}"><polygon points="${pts(bw)}" fill="url(#band)"/><polygon points="${pts(14)}" fill="#fff" opacity="0.3"/></g></svg>`),
    );
  }
  return out;
}

// --- the card ------------------------------------------------------------------------------------------------------------------------------

/**
 * The static card front (card-local, CARD.w x CARD.h): red rays and halftone above, the black lower part, the slanted red name band with its ink
 * shadow, a deep-red slash at the bottom and the thick frame. The figure, name, money and so on are
 * separate layers on top.
 */
export function k9CardBase(): Buffer {
  const bandPoly = `${BAND.a} ${BAND.b} ${BAND.c} ${BAND.d}`;
  return svgPng(`<svg xmlns="http://www.w3.org/2000/svg" width="${CW}" height="${CH}" viewBox="0 0 ${CW} ${CH}"><defs>
    <clipPath id="card"><path d="${roundRect(CW, CH, CORNER)}"/></clipPath>
    ${halftone("a", CW, CH, 468, 360, 620, K9.deep, 6, 24)}
    ${halftone("b", CW, CH, 468, 1100, 520, K9.red, 5, 20)}
  </defs>
  <g clip-path="url(#card)">
    <rect width="${CW}" height="${CH}" fill="${K9.black}"/>
    <rect width="${CW}" height="800" fill="${K9.red}"/>
    ${rays(468, 440, 28, 1400, "#C40400", K9.red)}
    ${htRect("a", CW, 820, 0.8)}
    <rect y="700" width="${CW}" height="${CH - 700}" fill="${K9.black}"/>
    ${htRect("b", CW, CH, 0.75)}
    <path d="M0,1226 L${CW},1130 V${CH} H0 Z" fill="${K9.deep}" opacity="0.55"/>
    <polygon points="${bandPoly}" fill="${K9.black}" stroke="${K9.black}" stroke-width="16" stroke-linejoin="round" transform="translate(10,12)"/>
    <polygon points="${bandPoly}" fill="${K9.red}" stroke="${K9.black}" stroke-width="14" stroke-linejoin="round"/>
    <polygon points="${BAND.a} ${BAND.b} ${BAND.b[0]},${BAND.b[1] + 14} ${BAND.a[0]},${BAND.a[1] + 14}" fill="${K9.cream}" opacity="0.9"/>
    <polygon points="${BAND.d} ${BAND.c} ${BAND.c[0]},${BAND.c[1] - 12} ${BAND.d[0]},${BAND.d[1] - 12}" fill="${K9.deep}" opacity="0.75"/>
    ${frame(CW, CH)}
  </g></svg>`);
}

/** Portrait box in the photo area: fixed height from FIG_TOP, width up to FIG_MAX_W (the sticker outline and shadow come on top of that). */
const FIG_TOP = 50;
const FIG_H = 640;
const FIG_MAX_W = 760;

/** The y of the band's top edge at x, minus `lift` px: the figure is cut along this line so its bottom never shows over the band. */
const bandTop = (x: number, lift: number) => BAND.a[1] + ((x - BAND.a[0]) * (BAND.b[1] - BAND.a[1])) / (BAND.b[0] - BAND.a[0]) - lift;

/**
 * The player portrait as an ink sticker (black outline, offset deep-red shadow) in the photo area. `silhouette` paints it solid ink black, plain (no question mark, no text). Cut along the top edge of the name band, so the
 * layer can lie over the card base without touching the band. Card-local: x 0, y 0, 936 x 720.
 */
export async function k9FigureLayer(face: Buffer, silhouette = false): Promise<Drawn> {
  const fig = await cropToAlpha(face);
  // Height decides the size, so every portrait reaches the name band: a wide portrait (long hair, broad shoulders) fitted by width came out
  // shorter and left a gap between the neck and the band. Only a portrait wider than FIG_MAX_W is fitted by width, and then it is bottom-anchored.
  let figR = await sharp(fig).resize({ height: FIG_H, width: FIG_MAX_W, fit: "inside", kernel: "lanczos3" }).png().toBuffer();
  const figTop = FIG_TOP + FIG_H - ((await sharp(figR).metadata()).height ?? FIG_H);
  if (silhouette) {
    // the reveal's "before" state: the same shape, painted solid ink black. Nothing else (no mark, no text) until the finale shows the face.
    const m = await sharp(figR).metadata();
    const [fw, fh] = [m.width ?? 520, m.height ?? 640];
    figR = await sharp({ create: { width: fw, height: fh, channels: 4, background: { r: 10, g: 10, b: 10, alpha: 1 } } })
      .composite([{ input: figR, blend: "dest-in" }])
      .png()
      .toBuffer();
  }
  const sticker = await inkSticker(figR, { ink: 9, shadow: { dx: 16, dy: 14, hex: K9.deep } });
  const h = 720;
  const cut = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${CW}" height="${h}"><polygon points="0,0 ${CW},0 ${CW},${bandTop(CW, 5)} 0,${bandTop(0, 5)}" fill="#fff"/></svg>`);
  const buf = await sharp({ create: { width: CW, height: h, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite([{ input: sticker.buf, left: Math.round(CW / 2 - sticker.w / 2 - 14), top: figTop - sticker.pad },{ input: await sharp(cut).png().toBuffer(), blend: "dest-in" }])
    .png()
    .toBuffer();
  return { buf, x: 0, y: 0, w: CW, h };
}

/** Surname on the band (rotated with it) and the given name on a small black tag above it. Card-local. */
export function k9NameLayer(c: Pick<CardContent, "name" | "surname">): Drawn {
  const words = c.name.toUpperCase().split(/\s+/);
  const sur = (c.surname ?? words[words.length - 1]).toUpperCase();
  const first = words.filter((x) => !sur.split(/\s+/).includes(x)).join(" ");
  const sz = bebasSize(sur, 800, 208);
  const rot = `rotate(${BAND_ANGLE.toFixed(2)} 468 ${BAND_MID_Y})`;
  const tagW = 36 + first.length * 24;
  const inner = `<g transform="${rot}">${T(468, BAND_MID_Y + sz * 0.31, sur, { size: sz, fill: K9.cream, stroke: K9.black, sw: 12, ls: 2, shadow: { dx: 8, dy: 9 } })}</g>
    ${first ? `<g transform="${rot}"><polygon points="58,${BAND_MID_Y - 112} 74,${BAND_MID_Y - 156} ${58 + tagW},${BAND_MID_Y - 156} ${42 + tagW},${BAND_MID_Y - 112}" fill="${K9.black}" stroke="${K9.black}" stroke-width="6" stroke-linejoin="round"/>${T(72 + (first.length * 24) / 2 + 6, BAND_MID_Y - 121, first, { family: "Figtree", size: 29, fill: K9.cream, ls: 6 })}</g>` : ""}`;
  return layerOf(0, 540, CW, 380, inner);
}

const flagFile = (iso?: string) => {
  const f = iso ? resolve(REPO_ROOT, "node_modules/flag-icons/flags/4x3", `${iso.toLowerCase()}.svg`) : "";
  return f && existsSync(f) ? f : undefined;
};

/** The nation chip, top-right of the photo: the flag alone in an ink frame on a cream plate. Card-local. */
export async function k9NationChipLayer(c: Pick<CardContent, "countryCode" | "nationality">): Promise<Drawn> {
  const file = flagFile(c.countryCode);
  const fw = 84;
  const fh = 63;
  const w = 20 + fw + 20;
  const h = 86;
  const rx = CW - 54;
  const x = rx - w;
  const y = 44;
  const fx = x + 20;
  let inner = `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="14" fill="${K9.black}" stroke="${K9.black}" stroke-width="8" transform="translate(7,8)"/>
    <rect x="${x}" y="${y}" width="${w}" height="${h}" rx="14" fill="${K9.cream}" stroke="${K9.black}" stroke-width="8"/>`;
  if (file) {
    const png = await sharp(readFileSync(file), { density: 300 }).resize(fw, fh, { fit: "fill" }).png().toBuffer();
    const fy = y + (h - fh) / 2;
    inner += `<clipPath id="nf"><rect x="${fx}" y="${fy}" width="${fw}" height="${fh}" rx="7"/></clipPath>
      <image x="${fx}" y="${fy}" width="${fw}" height="${fh}" href="${uri(png)}" clip-path="url(#nf)"/>
      <rect x="${fx}" y="${fy}" width="${fw}" height="${fh}" rx="7" fill="none" stroke="${K9.black}" stroke-width="6"/>`;
  }
  return layerOf(x - 14, y - 14, w + 40, h + 40, inner);
}

/** A 1x1 transparent layer: the card has no separate flag piece in this theme (the nation sits in the stats strip), but the Reel always has a flag slot. */
export async function k9BlankLayer(): Promise<Drawn> {
  return { buf: await sharp({ create: { width: 1, height: 1, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toBuffer(), x: 0, y: 0, w: 1, h: 1 };
}

/** Price tag on the right edge of the photo: label slab on top, amount below (narrow, so it never covers the face). Card-local. */
export function k9MoneyLayer(seg: { label: string; value: string } | undefined): Drawn | null {
  if (!seg || !seg.value) return null;
  const w = 212;
  const h = 164;
  const right = CW - 46;
  const y = 400;
  const x = right - w;
  const valSize = bebasSize(seg.value, w - 30, 104);
  const inner = `<g transform="rotate(4 ${x + w / 2} ${y + h / 2})">
    <rect x="${x}" y="${y}" width="${w}" height="${h}" rx="16" fill="${K9.black}" stroke="${K9.black}" stroke-width="10" transform="translate(9,10)"/>
    <rect x="${x}" y="${y}" width="${w}" height="${h}" rx="16" fill="${K9.cream}" stroke="${K9.black}" stroke-width="9"/>
    <path d="M${x + 6},${y + 6} H${x + w - 6} V${y + 56} L${x + 6},${y + 68} Z" fill="${K9.black}"/>
    ${T(x + w / 2, y + 48, seg.label, { size: bebasSize(seg.label, w - 36, 46), fill: K9.cream, ls: seg.label.length > 8 ? 2 : 5 })}
    ${T(x + w / 2, y + h - 26, seg.value, { size: valSize, fill: K9.red, stroke: K9.black, sw: 9 })}
  </g>`;
  return layerOf(x - 24, y - 24, w + 70, h + 76, inner);
}

// --- stage badge and 5-box meter ---------------------------------------------------------------------------------------------------------

const STAGE_BADGE: Record<DealStage, { fill: string; text: string; inner?: string }> = {
  cold: { fill: "#262626", text: "#CFC8BA" },
  warm: { fill: K9.cream, text: K9.black },
  hot: { fill: K9.red, text: K9.cream },
  sealed: { fill: K9.black, text: K9.cream, inner: K9.red },
  // PACKED = done: a deep muted green with white type (no neon, so it does not fight the red card)
  packed: { fill: "#1F6B3A", text: "#FFFFFF" },
};
const BADGE = { x: 54, y: 50, h: 72 };

/** The stage word on a slanted ink slab, top-left of the photo (the stamp that slams on). Card-local. */
export function k9BadgeLayer(stage: DealStage): Drawn {
  const label = STAGE_THEMES[stage].label;
  const st = STAGE_BADGE[stage];
  const { x, y, h } = BADGE;
  const w = 70 + label.length * 30 + (stage === "packed" ? 46 : 0);
  const poly = (x0: number, y0: number, ww: number, hh: number) => `${x0},${y0 + hh} ${x0 + hh * 0.2},${y0} ${x0 + ww + hh * 0.2},${y0} ${x0 + ww},${y0 + hh}`;
  const check = stage === "packed" ? `<path d="M${x + 36},${y + 38} l12,13 l24,-28" fill="none" stroke="#FFFFFF" stroke-width="10" stroke-linecap="round" stroke-linejoin="round"/>` : "";
  const tx = x + w / 2 + 7 + (stage === "packed" ? 24 : 0);
  const inner = `<polygon points="${poly(x, y, w, h)}" fill="${K9.black}" stroke="${K9.black}" stroke-width="22" stroke-linejoin="round" transform="translate(7,8)"/>
    <polygon points="${poly(x, y, w, h)}" fill="${K9.cream}" stroke="${K9.cream}" stroke-width="20" stroke-linejoin="round"/>
    <polygon points="${poly(x, y, w, h)}" fill="${st.fill}" stroke="${K9.black}" stroke-width="8" stroke-linejoin="round"/>
    ${st.inner ? `<polygon points="${poly(x + 6, y + 6, w - 12, h - 12)}" fill="none" stroke="${st.inner}" stroke-width="4"/>` : ""}
    ${check}
    ${T(tx, y + 57, label, { size: 58, fill: st.text, ls: 3 })}`;
  return layerOf(x - 20, y - 20, w + 64, h + 46, inner);
}

/** One row of five meter boxes under the badge, boxes 0..`lit` on (cream), the rest off (black); `lit` -1 = all off. Card-local. */
export function k9MeterLayer(lit: number): Drawn {
  const { x, y, h } = BADGE;
  const boxes = DEAL_STAGES.map((_, i) => {
    const on = i <= lit;
    const px = x + 10 + i * 38;
    const py = y + h + 22;
    const pts = `${px},${py + 20} ${px + 8},${py} ${px + 38},${py} ${px + 30},${py + 20}`;
    return `<polygon points="${pts}" fill="${K9.black}" stroke="${K9.black}" stroke-width="8" stroke-linejoin="round" transform="translate(4,5)"/><polygon points="${pts}" fill="${on ? K9.cream : K9.black}" stroke="${on ? K9.black : K9.cream}" stroke-width="${on ? 6 : 3}" stroke-linejoin="round"/>`;
  }).join("");
  return layerOf(x, y + h + 8, 5 * 38 + 40, 70, boxes);
}

// --- transfer row ---------------------------------------------------------------------------------------------------------------------------

/** One side of the transfer row: the club crest as an ink sticker with the club name centred under it, both on the column axis. One layer per side. Card-local. */
export async function k9ClubCellLayer(club: string, side: "left" | "right", crestPath?: string): Promise<Drawn> {
  const cx = side === "left" ? ROW.lx : ROW.rx;
  const crest = await crestSticker(crestPath, club, ROW.crest, 6, 8);
  const nm = club.toUpperCase();
  const sz = bebasSize(nm, 290, 46);
  const cellW = 330;
  const y0 = ROW.cy - 130;
  const inner = `<image x="${Math.round(cx - crest.w / 2)}" y="${Math.round(ROW.cy - crest.h / 2)}" width="${crest.w}" height="${crest.h}" href="${uri(crest.buf)}"/>
    ${T(cx + 1, 1100, nm, { size: sz, fill: K9.cream, ls: 2 })}`;
  return layerOf(cx - cellW / 2, y0, cellW, 1130 - y0, inner);
}

/** The arrow between the crests, `frames` looping frames: a cream light runs through the red arrow from FROM to TO. Canvas = K9_LAY.arrow. */
export function k9ArrowFrames(frames: number): Buffer[] {
  const { x, y, w, h } = K9_LAY.arrow;
  const cx = x + w / 2 - 2; // the arrow path spans cx-92..cx+96: -2 puts its middle on the axis
  const cy = ROW.cy;
  const out: Buffer[] = [];
  for (let k = 0; k < frames; k++) {
    const ph = k / frames;
    const sweepX = cx - 150 + ph * 300;
    const pulse = 1 + 0.045 * Math.sin(ph * TAU);
    out.push(
      svgPng(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="${x} ${y} ${w} ${h}"><defs><clipPath id="ar"><path d="${arrowPath(cx, cy, 1.0 * pulse)}"/></clipPath></defs>
      <g transform="translate(${cx} ${cy}) scale(${pulse.toFixed(3)}) translate(${-cx} ${-cy})">${bigArrow(cx, cy, 1)}
      <g clip-path="url(#ar)"><polygon points="${sweepX - 30},${cy - 70} ${sweepX + 14},${cy - 70} ${sweepX - 6},${cy + 70} ${sweepX - 50},${cy + 70}" fill="${K9.cream}" opacity="0.85"/></g></g></svg>`),
    );
  }
  return out;
}

// --- stats --------------------------------------------------------------------------------------------------------------------------------------

/** One column of the stats strip: a figure or letters over a small muted label. */
export type K9StatCol = { value: string; label: string };

/** The columns of the stats strip: AGE, CM, POS and FOOT (R, L or RL), in that order; a column is left out when the data is missing. */
export function k9StatColumns(c: Pick<CardContent, "stats" | "position" | "foot">): K9StatCol[] {
  const cols: K9StatCol[] = [];
  for (const label of ["AGE", "CM"]) {
    const s = c.stats.find((x) => x.label === label);
    if (s) cols.push({ value: String(s.value), label });
  }
  if (c.position) cols.push({ value: c.position.toUpperCase(), label: "POS" });
  if (c.foot) cols.push({ value: c.foot === "both" ? "RL" : c.foot === "left" ? "L" : "R", label: "FOOT" });
  return cols;
}

/**
 * SVG of each stats column (strip-local, K9_LAY.stats canvas): the big cream value over the small muted label, plus the red slash that separates
 * it from the column before it (every column but the first). The slash belongs to the column that follows it, so it shows up together with that
 * stat in the reveal and never stands alone.
 */
function statColumnSvgs(c: Pick<CardContent, "stats" | "position" | "foot">): string[] {
  const { y, w } = K9_LAY.stats;
  const cols = k9StatColumns(c);
  const colW = w / Math.max(1, cols.length);
  return cols.map((col, i) => {
    const cx = colW * (i + 0.5);
    const sx = colW * i;
    const top = 1138 - y;
    const bot = 1210 - y;
    const slash = i > 0 ? `<polygon points="${sx - 6},${bot} ${sx + 8},${top} ${sx + 15},${top} ${sx + 1},${bot}" fill="${K9.red}"/>` : "";
    return slash + T(cx, STATS_Y.numbers - y, col.value, { size: 66, fill: K9.cream, ls: 1 }) + T(cx, STATS_Y.labels - y, col.label, { family: "Figtree", size: 20, fill: K9.mute, ls: 6 });
  });
}

const statsSvg = (inner: string) => `<svg xmlns="http://www.w3.org/2000/svg" width="${K9_LAY.stats.w}" height="${K9_LAY.stats.h}" viewBox="0 0 ${K9_LAY.stats.w} ${K9_LAY.stats.h}">${inner}</svg>`;

/**
 * Stats strip as one picture: AGE, CM, POS and FOOT in equal columns, red slashes between them. Nothing counts: the figures are facts, so every
 * frame shows the true value. `frames` identical frames, so the sequence plugs into the same slot as the default counter. Canvas = K9_LAY.stats.
 */
export async function k9StatsFrames(c: Pick<CardContent, "stats" | "position" | "foot">, frames: number): Promise<Buffer[]> {
  const frame = svgPng(statsSvg(statColumnSvgs(c).join("")));
  return Array.from({ length: frames }, () => frame);
}

/** One full-strip-size layer per column (same canvas and position as the whole strip), each with its own slash, for the one-by-one reveal. */
export function k9StatItemLayers(c: Pick<CardContent, "stats" | "position" | "foot">): Buffer[] {
  return statColumnSvgs(c).map((svg) => svgPng(statsSvg(svg)));
}

// --- the finished card front as one picture -----------------------------------------------------------------------------------------------------

export type K9CardInput = Pick<CardContent, "name" | "surname" | "position" | "foot" | "countryCode" | "nationality" | "from" | "to" | "stage" | "stats" | "money">;

/** The finished card front (CARD.w x CARD.h PNG, final state, stats counted) composed from the same layers the Reel animates. */
export async function k9CardStill(c: K9CardInput, face: Buffer): Promise<Buffer> {
  const [figure, from, to, chip] = await Promise.all([k9FigureLayer(face), k9ClubCellLayer(c.from.name, "left", c.from.crestPath), k9ClubCellLayer(c.to.name, "right", c.to.crestPath), k9NationChipLayer(c)]);
  const money = k9MoneyLayer(c.money?.[0]);
  const stats = (await k9StatsFrames(c, 1))[0];
  const arrow = k9ArrowFrames(24)[4];
  const at = (l: { buf: Buffer; x: number; y: number }): OverlayOptions => ({ input: l.buf, left: Math.round(l.x), top: Math.round(l.y) });
  const parts: OverlayOptions[] = [at(figure), at(k9NameLayer(c)), ...(money ? [at(money)] : []), at(k9BadgeLayer(c.stage)), at(k9MeterLayer(stageIndex(c.stage))), at(chip), at(from), at(to), { input: arrow, left: K9_LAY.arrow.x, top: K9_LAY.arrow.y }, { input: stats, left: K9_LAY.stats.x, top: K9_LAY.stats.y }];
  return sharp(k9CardBase()).composite(parts).png().toBuffer();
}

// --- card canvas with shadow and glow; card back -----------------------------------------------------------------------------------------------

/** A finished card picture (CARD.w x CARD.h) on the Reel's card canvas: drop shadow and a red glow around it, padded by GLOW_PAD. Same position as the default theme's card layer. */
export async function k9CardCanvas(art: Buffer): Promise<Drawn> {
  const cw = CW + 2 * GLOW_PAD;
  const ch = CH + 2 * GLOW_PAD;
  const outer = roundRect(CW, CH, CORNER);
  const under = svgPng(`<svg xmlns="http://www.w3.org/2000/svg" width="${cw}" height="${ch}" viewBox="0 0 ${cw} ${ch}">
  <defs><filter id="sh" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="36"/></filter><filter id="gl" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="14"/></filter></defs>
  <g transform="translate(${GLOW_PAD},${GLOW_PAD})"><path d="${outer}" fill="#000" opacity="0.8" filter="url(#sh)" transform="translate(0,38)"/>
  <path d="${outer}" fill="none" stroke="${K9.red}" stroke-width="8" opacity="0.6" filter="url(#gl)" stroke-linejoin="round"/></g></svg>`);
  const buf = await sharp(under).composite([{ input: art, left: GLOW_PAD, top: GLOW_PAD }]).png().toBuffer();
  return { buf, x: CARD.x - GLOW_PAD, y: CARD.y - GLOW_PAD, w: cw, h: ch };
}

/**
 * The @transferpacks mark (brand/TPlogo: a shield outline, the letters TP and a diagonal arrow through the gap between them) redrawn in the ink style:
 * black shield with a cream rim and a black ink shadow, cream TP with black outline, the arrow in red with a cream rim instead of yellow and cyan.
 * Drawn around (cx, cy), `k` scales it (k = 1: 242 wide, 330 tall).
 */
function tpMark(cx: number, cy: number, k: number): string {
  const shield = "-121,-165 121,-165 121,90 0,165 -121,90";
  // arrow: from the lower left, between the letters, out of the top of the shield
  const A = [-72, 152];
  const C = [72, -196];
  const dx = C[0] - A[0];
  const dy = C[1] - A[1];
  const len = Math.hypot(dx, dy);
  const u = [dx / len, dy / len];
  const n = [-u[1], u[0]];
  const H = [C[0] - u[0] * 84, C[1] - u[1] * 84];
  const pt = (b: number[], t: number, m: number[] = n) => `${(b[0] + m[0] * t).toFixed(1)},${(b[1] + m[1] * t).toFixed(1)}`;
  const arrow = `M${pt(A, -10)} L${pt(H, -10)} L${pt(H, -42)} L${C[0]},${C[1]} L${pt(H, 42)} L${pt(H, 10)} L${pt(A, 10)} Z`;
  const letter = (ch: string, x: number) => `<text x="${x}" y="78" text-anchor="middle" font-family="Bebas Neue" font-size="236" letter-spacing="0" fill="${K9.cream}" stroke="${K9.black}" stroke-width="12" stroke-linejoin="round" paint-order="stroke" transform="skewX(-8)">${ch}</text>`;
  return `<g transform="translate(${cx} ${cy}) scale(${k})">
    <polygon points="${shield}" fill="${K9.black}" stroke="${K9.black}" stroke-width="44" stroke-linejoin="round" transform="translate(12,14)"/>
    <polygon points="${shield}" fill="${K9.black}" stroke="${K9.black}" stroke-width="44" stroke-linejoin="round"/>
    <polygon points="${shield}" fill="${K9.black}" stroke="${K9.cream}" stroke-width="22" stroke-linejoin="round"/>
    <polygon points="${shield}" fill="none" stroke="${K9.deep}" stroke-width="6" stroke-linejoin="round" transform="scale(0.9)"/>
    ${letter("T", -58)}${letter("P", 60)}
    <path d="${arrow}" fill="${K9.black}" stroke="${K9.black}" stroke-width="36" stroke-linejoin="round"/>
    <path d="${arrow}" fill="${K9.cream}" stroke="${K9.cream}" stroke-width="20" stroke-linejoin="round"/>
    <path d="${arrow}" fill="${K9.red}"/>
  </g>`;
}

/** The back of the card: chevrons, a red starburst around the TP shield mark, TRANSFER / PACKS slabs and the handle. CARD.w x CARD.h. */
export function k9CardBack(): Buffer {
  const cx = CW / 2;
  return svgPng(`<svg xmlns="http://www.w3.org/2000/svg" width="${CW}" height="${CH}" viewBox="0 0 ${CW} ${CH}"><defs>
    <clipPath id="card"><path d="${roundRect(CW, CH, CORNER)}"/></clipPath>
    ${chevronTile("chev", K9.red, K9.deep)}
    <radialGradient id="fade" cx="${cx}" cy="520" r="640" gradientUnits="userSpaceOnUse"><stop offset="0.2" stop-color="#000"/><stop offset="1" stop-color="#fff"/></radialGradient>
    <mask id="cm"><rect width="${CW}" height="${CH}" fill="url(#fade)"/></mask>
    ${halftone("c", CW, CH, cx, 520, 560, K9.red, 5, 22)}
  </defs>
  <g clip-path="url(#card)">
    <rect width="${CW}" height="${CH}" fill="${K9.black}"/>
    <rect width="${CW}" height="${CH}" fill="url(#chev)" mask="url(#cm)"/>
    ${rays(cx, 520, 24, 900, "#1A0000", "#000")}
    ${htRect("c", CW, CH, 0.55)}
    <polygon points="${starburst(cx, 500, 16, 352, 300)}" fill="${K9.black}" stroke="${K9.black}" stroke-width="22" stroke-linejoin="round" transform="translate(12,14)"/>
    <polygon points="${starburst(cx, 500, 16, 352, 300)}" fill="${K9.red}" stroke="${K9.black}" stroke-width="18" stroke-linejoin="round"/>
    ${tpMark(cx, 470, 1.5)}
    ${wordmark(cx, 940, 760, 150, 118)}
    ${T(cx, 1216, "@TRANSFERPACKS", { family: "Figtree", size: 22, fill: K9.cream, ls: 9 })}
    ${frame(CW, CH)}
  </g></svg>`);
}

// --- sealed pack ---------------------------------------------------------------------------------------------------------------------------------

const PK = { w: 640, h: 930, crimp: 92, bulge: 16 };
/** Where the pack sits on the Reel's pack canvas (PACK.canvasW x PACK.canvasH). */
const PK_OFF = { x: 52, y: 60 };

function packPath(): string {
  const { w, h, crimp, bulge } = PK;
  const top: string[] = [];
  const bot: string[] = [];
  for (let x = 0, k = 0; x <= w; x += 10, k++) {
    top.push(`${x},${k % 2 ? 9 : 0}`);
    bot.push(`${x},${h - (k % 2 ? 9 : 0)}`);
  }
  return `M${top.join(" L")} L${w},${crimp} Q${w + bulge},${h / 2} ${w},${h - crimp} L${bot.reverse().join(" L")} L0,${h - crimp} Q${-bulge},${h / 2} 0,${crimp} Z`;
}

/** The pack art in its own coordinates (0..640 x 0..930); `id` keeps the defs unique when it is embedded twice. */
function packArt(crest: { buf: Buffer; w: number; h: number }, boxPx: number, id: string, cards = 1): { defs: string; body: string } {
  const { w, h, crimp } = PK;
  const d = packPath();
  const ccx = w / 2;
  const ccy = 384;
  const defs = `<clipPath id="${id}clip"><path d="${d}"/></clipPath>
    ${chevronTile(`${id}chev`, K9.deep, "#9A0000", 9)}
    ${halftone(`${id}h`, w, h, w / 2, 420, 520, K9.deep, 5, 20)}
    <pattern id="${id}rib" width="14" height="10" patternUnits="userSpaceOnUse"><rect width="5" height="10" fill="${K9.cream}" opacity="0.28"/></pattern>
    <pattern id="${id}dots" width="16" height="16" patternUnits="userSpaceOnUse" patternTransform="rotate(30)"><circle cx="8" cy="8" r="3.2" fill="${K9.red}"/></pattern>`;
  const scale = crest.w > crest.h ? boxPx / crest.w : boxPx / crest.h;
  const cw = crest.w * scale;
  const ch = crest.h * scale;
  const body = `
    <path d="${d}" fill="${K9.black}" stroke="${K9.black}" stroke-width="16" stroke-linejoin="round" transform="translate(14,16)"/>
    <g clip-path="url(#${id}clip)">
      <rect width="${w}" height="${h}" fill="${K9.red}"/>
      <polygon points="${w * 0.6},0 ${w},0 ${w},${h} ${w * 0.34},${h}" fill="#B50400"/>
      <rect width="${w}" height="${h}" fill="url(#${id}chev)" opacity="0.5"/>
      ${htRect(`${id}h`, w, h, 0.6)}
      <polygon points="96,0 150,0 40,${h} -14,${h}" fill="${K9.cream}" opacity="0.22"/>
      <polygon points="168,0 192,0 82,${h} 58,${h}" fill="${K9.cream}" opacity="0.5"/>
      <rect y="0" width="${w}" height="${crimp}" fill="${K9.black}"/>
      <rect y="0" width="${w}" height="${crimp}" fill="url(#${id}rib)"/>
      <rect y="${h - crimp}" width="${w}" height="${crimp}" fill="${K9.black}"/>
      <rect y="${h - crimp}" width="${w}" height="${crimp}" fill="url(#${id}rib)"/>
      <rect y="${crimp - 2}" width="${w}" height="10" fill="${K9.cream}" opacity="0.9"/><rect y="${crimp - 2}" width="${w}" height="3" fill="${K9.black}"/>
      <rect y="${h - crimp - 8}" width="${w}" height="10" fill="${K9.cream}" opacity="0.9"/><rect y="${h - crimp + 5}" width="${w}" height="3" fill="${K9.black}"/>
      <circle cx="${ccx}" cy="${ccy}" r="212" fill="${K9.black}"/>
      <circle cx="${ccx}" cy="${ccy}" r="201" fill="${K9.cream}"/>
      <circle cx="${ccx}" cy="${ccy}" r="187" fill="${K9.black}"/>
      <circle cx="${ccx}" cy="${ccy}" r="187" fill="url(#${id}dots)" opacity="0.5"/>
      <image x="${ccx - cw / 2}" y="${ccy - ch / 2}" width="${cw}" height="${ch}" href="${uri(crest.buf)}"/>
      ${wordmark(ccx, 646, 560, 118, 92)}
      ${T(ccx, 136, `${cards} CARD${cards > 1 ? "S" : ""} INSIDE`, { family: "Figtree", size: 25, fill: K9.cream, stroke: K9.black, sw: 7, ls: 8 })}
    </g>
    <path d="${d}" fill="none" stroke="${K9.black}" stroke-width="14" stroke-linejoin="round"/>`;
  return { defs, body };
}

/** The pack's crest: the BUYING club's, as the black-badge sticker. */
const PACK_CREST_BOX = 264;
const packCrest = (crestPath: string | undefined, club: string) => crestSticker(crestPath, club, PACK_CREST_BOX, 8, 10, true);

/** Pack on its transparent Reel canvas (PACK.canvasW x PACK.canvasH), optionally clipped to the part above or below the tear line. */
function packCanvasSvg(crest: { buf: Buffer; w: number; h: number }, cards: number, clip?: { id: string; path: string }): string {
  const a = packArt(crest, PACK_CREST_BOX, "r", cards);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${PACK.canvasW}" height="${PACK.canvasH}" viewBox="0 0 ${PACK.canvasW} ${PACK.canvasH}"><defs>${a.defs}${clip ? `<clipPath id="${clip.id}"><path d="${clip.path}"/></clipPath>` : ""}</defs>
    <g ${clip ? `clip-path="url(#${clip.id})"` : ""}><g transform="translate(${PK_OFF.x},${PK_OFF.y})">${a.body}</g></g></svg>`;
}

export interface K9PackLayers {
  body: Drawn;
  strip: Drawn;
  aura: Drawn;
  glare: Buffer[];
}

/**
 * The sealed red pack for the Reel: same canvas, position, split (torn-off top seal `strip`, rest `body`) and light frames as the default pack.
 * The crest on it is the buying club's.
 */
export async function k9PackLayers(crestPath: string | undefined, club: string, cards = 1): Promise<K9PackLayers> {
  const crest = await packCrest(crestPath, club);
  const cw = PACK.canvasW;
  const ch = PACK.canvasH;
  const tearY = PK_OFF.y + PK.crimp + 58; // between the "N CARDS INSIDE" line and the crest disc
  const tear: string[] = [];
  for (let x = -10, k = 0; x <= cw + 10; x += 14, k++) tear.push(`${x},${tearY + (k % 2 ? 6 : -6)}`);
  const rev = tear.slice().reverse().join(" L");
  const stripClip = `M-10,-10 L${cw + 10},-10 L${rev} Z`;
  const bodyClip = `M-10,${ch + 10} L${cw + 10},${ch + 10} L${rev} Z`;
  const pos = { x: PACK.cx - cw / 2, y: PACK.cy - ch / 2, w: cw, h: ch };
  const whole = svgPng(packCanvasSvg(crest, cards));
  const glare: Buffer[] = [];
  const frames = 18;
  for (let k = 0; k < frames; k++) {
    const q = (k + 0.5) / frames;
    const cx = -200 + q * (cw + 400);
    const sk = 360;
    const poly = (a: number) => `${cx - a},0 ${cx + a},0 ${cx + a - sk},${ch} ${cx - a - sk},${ch}`;
    const band = svgPng(`<svg xmlns="http://www.w3.org/2000/svg" width="${cw}" height="${ch}" viewBox="0 0 ${cw} ${ch}"><defs><linearGradient id="b" gradientUnits="userSpaceOnUse" x1="${cx - 130}" y1="0" x2="${cx + 130}" y2="0"><stop offset="0" stop-color="${K9.cream}" stop-opacity="0"/><stop offset="0.42" stop-color="${K9.cream}" stop-opacity="0.34"/><stop offset="0.5" stop-color="#fff" stop-opacity="0.66"/><stop offset="0.58" stop-color="${K9.cream}" stop-opacity="0.3"/><stop offset="1" stop-color="${K9.cream}" stop-opacity="0"/></linearGradient><filter id="bl"><feGaussianBlur stdDeviation="2"/></filter></defs><g filter="url(#bl)"><polygon points="${poly(130)}" fill="url(#b)"/><polygon points="${poly(7)}" fill="#fff" opacity="0.5"/></g></svg>`);
    glare.push(await sharp(band).composite([{ input: whole, blend: "dest-in" }]).png().toBuffer());
  }
  const aura = svgPng(`<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="1200"><defs><radialGradient id="a" cx="500" cy="600" r="520" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="${K9.red}" stop-opacity="0.6"/><stop offset="0.5" stop-color="${K9.deep}" stop-opacity="0.22"/><stop offset="1" stop-color="${K9.deep}" stop-opacity="0"/></radialGradient></defs><rect width="1000" height="1200" fill="url(#a)"/></svg>`);
  return {
    body: { ...pos, buf: svgPng(packCanvasSvg(crest, cards, { id: "tearBody", path: bodyClip })) },
    strip: { ...pos, buf: svgPng(packCanvasSvg(crest, cards, { id: "tearTop", path: stripClip })) },
    aura: { x: PACK.cx - 500, y: PACK.cy - 600, w: 1000, h: 1200, buf: aura },
    glare,
  };
}

/** The pack alone on a transparent 760x1060 canvas (a still of what the Reel shows, no tear). */
export async function k9PackReelPng(crestPath: string | undefined, club: string, cards = 1): Promise<Buffer> {
  return svgPng(packCanvasSvg(await packCrest(crestPath, club), cards));
}

/**
 * The profile-grid cover: red rays and halftone, the sealed pack large in the middle with the buying club's crest, no player (no spoiler). `height`
 * 1920 is the Reel cover (Instagram crops the grid to the 3:4 centre, y 240..1680); 1440 is the plain 3:4 sample.
 */
export async function k9PackCover(crestPath: string | undefined, club: string, height = 1920, cards = 1): Promise<Buffer> {
  const a = packArt(await packCrest(crestPath, club), PACK_CREST_BOX, "c", cards);
  const cx = 540;
  const cy = height / 2;
  const k = 1.3;
  return svgPng(`<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="${height}" viewBox="0 0 1080 ${height}"><defs>
    ${a.defs}
    ${halftone("cv", 1080, height, cx, cy, 800, K9.deep, 7, 26)}
    <radialGradient id="vig" cx="${cx}" cy="${cy}" r="900" gradientUnits="userSpaceOnUse"><stop offset="0.5" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity="0.85"/></radialGradient>
  </defs>
  <rect width="1080" height="${height}" fill="${K9.red}"/>
  ${rays(cx, cy, 28, 2200, "#C40400", K9.red)}
  ${htRect("cv", 1080, height, 0.9)}
  <rect width="1080" height="${height}" fill="url(#vig)"/>
  <g transform="translate(${cx - (PK.w * k) / 2} ${cy - (PK.h * k) / 2}) scale(${k})">${a.body}</g>
  </svg>`);
}
