// Picture layers of the transfer card Reel for @transferpacks (see transferCard.ts for the animation; the pack and the card back are in
// transferCardPack.ts). The card front is designed here: a bold football-card look (amber burst with stripes and halftone, thick gold
// border, black name band, big type) in the colours of the logo. Everything is drawn ONCE as a transparent PNG (SVG through resvg for
// shapes and text, satori for the counter, sharp for the cutout) or as a short PNG sequence (counter, arrow, shimmer, stage effects), so
// ffmpeg only has to move and fade pictures. Stage effects stay around and behind the card. Club crests are the real ones when found
// (clubCrest.ts), else the original shield.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { Resvg } from "@resvg/resvg-js";
import satori from "satori";
import sharp from "sharp";
import { REPO_ROOT } from "../config.js";
import { fonts, h, type Brand, type El } from "./card.js";
import { DEAL_STAGES, STAGE_THEMES, stageIndex, type DealStage, type StageTheme } from "./dealStage.js";
import { BADGE, badgeSvg, clubBadge } from "./clubBadge.js";
import { LOGO_DIR, TP, logoImage } from "./transferPacksBrand.js";

export const W = 1080;
export const H = 1920;
/** Instagram keeps these areas for its own UI. */
export const SAFE = { top: 220, bottom: 420, right: 150 };

/**
 * Layout of the card. The card front is designed here (bold football-card look: amber burst, thick gold border, big type); the
 * card BACK is the user's artwork (brand/transferpacks/card-back.jpeg, 3:4), so the card is 3:4 too and fills the frame.
 * LAY holds the zones in card coordinates (card top-left = 0,0), top to bottom: photo area (the cutout is cut at its bottom edge by
 * the name band), name band, transfer row, stats row, stage meter.
 */
export const CARD = { x: 72, y: 226, w: 936, h: 1248 };
export const GLOW_PAD = 70;
/** Corner radius of the card silhouette (front and back). */
export const CORNER = 44;
export const BORDER = 22;
export const AXIS = CARD.w / 2;
export const LAY = {
  /** Photo area is y BORDER..band.top; the cutout may rise above the card top (break-out) but is cut at band.top. */
  band: { top: 632, bottom: 822, firstCy: 664, baseline: 812 },
  /** Stage badge and the position / flag stacked under it, top-left. */
  badge: { x: 44, y: 44 },
  pos: { x: 44, y: 178, h: 58 },
  flag: { x: 44, y: 250, w: 88, h: 64 },
  /** Transfer row: FROM cell, arrow, TO cell; cells are 330 wide, centred on leftCx / rightCx. */
  xfer: { y: 828, h: 196, cellW: 330, leftCx: 200, rightCx: 736, arrowCx: 468, crest: { w: 100, h: 120 }, crestTop: 32 },
  stats: { x: BORDER, y: 1048, w: CARD.w - 2 * BORDER, h: 114 },
  meter: { x: 46, y: 1180, w: 844, h: 36, cellW: 160, gap: 11 },
  /** Money plate: bottom of the photo area, just above the name band, centred (it is drawn only when the news states an amount). */
  money: { y: 520, h: 94 },
};

export interface Layer {
  path: string;
  x: number;
  y: number;
  w: number;
  h: number;
}
export type Drawn = Omit<Layer, "path"> & { buf: Buffer };

/** One piece of the money line: label in gold, amount in white, optional add-ons in light gold. */
export interface MoneySegment {
  label: string;
  value: string;
  addOns?: string;
}

export interface CardContent {
  /** "Rafael Leão" */
  name: string;
  /** Words of the name set big in the stage colour; default the last word. */
  surname?: string;
  position: string;
  nationality?: string;
  /** Preferred foot (k9 theme: the boot icon in the stats strip). */
  foot?: "right" | "left" | "both";
  /** flag-icons name of the nationality ("pt", "gb-eng"). */
  countryCode?: string;
  /** FROM = the player's current club (Wikipedia/Wikidata). `crestPath`: crest PNG from clubCrest.ts, else the shield badge is drawn. */
  from: { name: string; crestPath?: string };
  to: { name: string; crestPath?: string };
  /** Deal stage: colours, effects, stamp and heat meter follow it. */
  stage: DealStage;
  stats: { value: number; label: string }[];
  /** The money of the deal as one static line on the front ("BID", "€80M", "(+€10M)"); absent or empty = nothing is drawn. */
  money?: MoneySegment[];
  /** Short headline on the gold plate under the card (about 25 characters). */
  headline: string;
  brand: Brand;
}

// --- helpers ----------------------------------------------------------------------------------------------------------

export async function png(tree: El, width: number, height: number): Promise<Buffer> {
  const svg = await satori(tree as never, { width, height, fonts: fonts() });
  return new Resvg(svg, { fitTo: { mode: "width", value: width } }).render().asPng();
}

const FONT_FILES = ["BebasNeue-Regular.ttf", "Figtree-Bold.ttf"].map((f) => resolve(REPO_ROOT, "assets/fonts", f));
/** SVG text uses the same two font files as the satori text. */
export const svgPng = (svg: string) => new Resvg(svg, { font: { fontFiles: FONT_FILES, loadSystemFonts: false, defaultFontFamily: "Figtree" } }).render().asPng();

export const BEBAS_EM = 0.43;
export const TAU = Math.PI * 2;
const ease3 = (p: number) => 1 - Math.pow(1 - p, 3);
const txt = (extra: Record<string, string | number>) => ({ display: "flex", ...extra });

export async function inkWidth(buf: Buffer): Promise<number> {
  const { info } = await sharp(buf).trim().toBuffer({ resolveWithObject: true });
  return info.width;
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

/** Four-point sparkle centred on (x, y). */
export const star = (x: number, y: number, s: number, fill: string, o: number) =>
  `<path d="M${x},${y - s} Q${x},${y} ${x + s},${y} Q${x},${y} ${x},${y + s} Q${x},${y} ${x - s},${y} Q${x},${y} ${x},${y - s}Z" fill="${fill}" opacity="${o.toFixed(3)}"/>`;

// --- background -------------------------------------------------------------------------------------------------------

/** Stadium-dark backdrop with a soft stage-coloured spot behind the card, a low haze and fine grain. 1160x2000 so it can shake. */
export function backgroundPng(theme: StageTheme): Buffer {
  const bw = W + 80;
  const bh = H + 80;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${bw}" height="${bh}" viewBox="0 0 ${bw} ${bh}">
  <defs>
    <linearGradient id="base" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#060606"/><stop offset="0.35" stop-color="#0B0B0C"/><stop offset="0.7" stop-color="#0A0A0B"/><stop offset="1" stop-color="#050505"/></linearGradient>
    <radialGradient id="spot" cx="580" cy="800" r="780" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="${theme.main}" stop-opacity="0.2"/><stop offset="0.45" stop-color="${theme.main}" stop-opacity="0.06"/><stop offset="1" stop-color="#000" stop-opacity="0"/></radialGradient>
    <radialGradient id="haze" cx="580" cy="1720" r="640" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="${theme.main}" stop-opacity="0.09"/><stop offset="1" stop-color="${theme.main}" stop-opacity="0"/></radialGradient>
    <radialGradient id="vig" cx="580" cy="1000" r="1250" gradientUnits="userSpaceOnUse"><stop offset="0.55" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity="0.75"/></radialGradient>
    <filter id="grain" x="0" y="0" width="100%" height="100%"><feTurbulence type="fractalNoise" baseFrequency="0.85" numOctaves="2" seed="11"/><feColorMatrix type="matrix" values="0 0 0 0 1  0 0 0 0 1  0 0 0 0 1  0.9 0 0 0 -0.34"/></filter>
  </defs>
  <rect width="${bw}" height="${bh}" fill="url(#base)"/><rect width="${bw}" height="${bh}" fill="url(#spot)"/><rect width="${bw}" height="${bh}" fill="url(#haze)"/>
  <rect width="${bw}" height="${bh}" fill="url(#vig)"/><rect width="${bw}" height="${bh}" filter="url(#grain)" opacity="0.22"/>
</svg>`;
  return svgPng(svg);
}

/** Stadium floodlight beams (neutral, cool white). Separate layer so ffmpeg can drift it. 1400 wide, centred on the canvas. */
export function beamsPng(): Buffer {
  const bw = 1400;
  const cones = [
    { x: 210, sp: 190, tilt: 120, o: 0.17 },
    { x: 520, sp: 150, tilt: 60, o: 0.13 },
    { x: 880, sp: 150, tilt: -60, o: 0.13 },
    { x: 1190, sp: 190, tilt: -120, o: 0.17 },
  ];
  const poly = cones.map((c) => `<polygon points="${c.x - 14},-30 ${c.x + 14},-30 ${c.x + c.tilt + c.sp},1500 ${c.x + c.tilt - c.sp},1500" fill="url(#beam)" opacity="${c.o}"/>`).join("");
  const lamps = cones.map((c) => `<circle cx="${c.x}" cy="6" r="22" fill="#fff" opacity="0.85" filter="url(#b8)"/><circle cx="${c.x}" cy="6" r="64" fill="#fff0cf" opacity="0.28" filter="url(#b30)"/>`).join("");
  return svgPng(`<svg xmlns="http://www.w3.org/2000/svg" width="${bw}" height="${H}" viewBox="0 0 ${bw} ${H}">
  <defs>
    <linearGradient id="beam" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff6e0" stop-opacity="0.9"/><stop offset="0.55" stop-color="#e6ecff" stop-opacity="0.2"/><stop offset="1" stop-color="#e6ecff" stop-opacity="0"/></linearGradient>
    <filter id="blur" x="-30%" y="-10%" width="160%" height="120%"><feGaussianBlur stdDeviation="22"/></filter>
    <filter id="b8" x="-300%" y="-300%" width="700%" height="700%"><feGaussianBlur stdDeviation="8"/></filter>
    <filter id="b30" x="-300%" y="-300%" width="700%" height="700%"><feGaussianBlur stdDeviation="30"/></filter>
  </defs><g filter="url(#blur)">${poly}</g>${lamps}</svg>`);
}

/** Warm white radial flash. Full canvas. */
export function flashPng(cx: number, cy: number): Buffer {
  return svgPng(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><defs><radialGradient id="f" cx="${cx}" cy="${cy}" r="1000" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#fff" stop-opacity="0.8"/><stop offset="0.4" stop-color="#FFF1C9" stop-opacity="0.28"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient></defs><rect width="${W}" height="${H}" fill="url(#f)"/></svg>`);
}

/** Gold light rays bursting from the centre, fading outwards. 1400x1400. */
export function raysPng(color: string): Buffer {
  const n = 26;
  const c = 700;
  const tris = Array.from({ length: n }, (_, i) => {
    const a = (i / n) * TAU + 0.1;
    const w = 0.045 + 0.02 * ((i * 7) % 3);
    const r = 760;
    return `<polygon points="${c},${c} ${c + Math.cos(a - w) * r},${c + Math.sin(a - w) * r} ${c + Math.cos(a + w) * r},${c + Math.sin(a + w) * r}" fill="${color}" opacity="${i % 2 ? 0.55 : 0.85}"/>`;
  }).join("");
  return svgPng(`<svg xmlns="http://www.w3.org/2000/svg" width="1400" height="1400" viewBox="0 0 1400 1400">
  <defs><radialGradient id="m" cx="700" cy="700" r="700" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#fff"/><stop offset="0.6" stop-color="#fff" stop-opacity="0.35"/><stop offset="1" stop-color="#000"/></radialGradient><mask id="mk"><rect width="1400" height="1400" fill="url(#m)"/></mask><filter id="b"><feGaussianBlur stdDeviation="3"/></filter></defs>
  <g mask="url(#mk)" filter="url(#b)">${tris}</g></svg>`);
}

// --- the pack ---

/** Canvas of the pack layers (the pack itself is in transferCardPack.ts); tearY is where the top seal tears off. */
export const PACK = { canvasW: 760, canvasH: 1060, cx: 540, cy: 880, tearY: 194 };

// --- the card ---------------------------------------------------------------------------------------------------------------

/** Rounded-rectangle path at offset (ox, oy). */
export const roundRect = (w: number, hh: number, r: number, ox = 0, oy = 0) =>
  `M${ox + r},${oy} H${ox + w - r} Q${ox + w},${oy} ${ox + w},${oy + r} V${oy + hh - r} Q${ox + w},${oy + hh} ${ox + w - r},${oy + hh} H${ox + r} Q${ox},${oy + hh} ${ox},${oy + hh - r} V${oy + r} Q${ox},${oy} ${ox + r},${oy} Z`;
export const OUTER = roundRect(CARD.w, CARD.h, CORNER);
const INNER = roundRect(CARD.w - 2 * BORDER, CARD.h - 2 * BORDER, CORNER - 12, BORDER, BORDER);

export const BACK_ART = resolve(LOGO_DIR, "card-back.jpeg");

/**
 * An artwork card on its own canvas: drop shadow, a soft coloured glow around it, the picture itself (corners rounded to the card
 * silhouette) and, optionally, an overlay SVG (card-sized) drawn on top of the picture. Canvas = card + GLOW_PAD on every side.
 */
export async function artCard(artPath: string, glow: string, overlay?: string): Promise<Drawn> {
  const { w, h: hh } = CARD;
  const cw = w + 2 * GLOW_PAD;
  const ch = hh + 2 * GLOW_PAD;
  const under = svgPng(`<svg xmlns="http://www.w3.org/2000/svg" width="${cw}" height="${ch}" viewBox="0 0 ${cw} ${ch}">
  <defs><filter id="sh" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="36"/></filter><filter id="gl" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="14"/></filter></defs>
  <g transform="translate(${GLOW_PAD},${GLOW_PAD})"><path d="${OUTER}" fill="#000" opacity="0.8" filter="url(#sh)" transform="translate(0,38)"/>
  <path d="${OUTER}" fill="none" stroke="${glow}" stroke-width="8" opacity="0.6" filter="url(#gl)" stroke-linejoin="round"/></g></svg>`);
  const mask = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${hh}"><path d="${OUTER}" fill="#fff"/></svg>`);
  const parts: { input: Buffer; blend: "over" }[] = [];
  if (overlay) parts.push({ input: svgPng(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${hh}" viewBox="0 0 ${w} ${hh}">${overlay}</svg>`), blend: "over" });
  const art = await sharp(artPath)
    .resize(w, hh, { fit: "fill", kernel: "lanczos3" })
    .ensureAlpha()
    .composite(parts)
    .composite([{ input: mask, blend: "dest-in" }])
    .png()
    .toBuffer();
  const buf = await sharp(under).composite([{ input: art, left: GLOW_PAD, top: GLOW_PAD }]).png().toBuffer();
  return { buf, x: CARD.x - GLOW_PAD, y: CARD.y - GLOW_PAD, w: cw, h: ch };
}

/**
 * The card front, drawn once: dark gold-gradient border (thick, brushed), a bold amber burst with diagonal stripes, halftone dots, a
 * ghosted emblem and a wash in the FROM club's colour behind the player; below it a solid black band (name), the transfer row, the stats
 * row and the meter strip, separated by thick amber bars. Stage colour only as a light in the photo area and in the glow around the card.
 * Canvas = card + GLOW_PAD on every side (shadow and glow underneath).
 */
export function cardLayer(theme: StageTheme, fromClub: string, statCols: number): Drawn {
  const { w, h: hh } = CARD;
  const B = BORDER;
  const bt = LAY.band.top;
  const cw = w + 2 * GLOW_PAD;
  const ch = hh + 2 * GLOW_PAD;
  const wash = clubBadge(fromClub).primary;
  const emblem = logoImage("emblem");
  const ew = 640;
  const eh = (ew * emblem.h) / emblem.w;
  const colW = LAY.stats.w / statCols;
  const dividers = Array.from({ length: statCols - 1 }, (_v, i) => `<rect x="${B + colW * (i + 1) - 2}" y="${LAY.stats.y + 18}" width="4" height="${LAY.stats.h - 36}" fill="${TP.gold}" opacity="0.75"/>`).join("");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${cw}" height="${ch}" viewBox="0 0 ${cw} ${ch}">
  <defs>
    <linearGradient id="gold" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#8E5E06"/><stop offset="0.16" stop-color="#F6CE55"/><stop offset="0.36" stop-color="#F0A800"/><stop offset="0.52" stop-color="#FFE79E"/><stop offset="0.68" stop-color="#E09C0C"/><stop offset="0.86" stop-color="#F6CE55"/><stop offset="1" stop-color="#7A4C08"/></linearGradient>
    <linearGradient id="goldH" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#B07A10"/><stop offset="0.25" stop-color="#F6CE55"/><stop offset="0.5" stop-color="#F0A800"/><stop offset="0.75" stop-color="#F6CE55"/><stop offset="1" stop-color="#B07A10"/></linearGradient>
    <filter id="brush" x="0" y="0" width="100%" height="100%"><feTurbulence type="fractalNoise" baseFrequency="0.006 0.75" numOctaves="2" seed="2"/><feColorMatrix type="matrix" values="0 0 0 0 1  0 0 0 0 1  0 0 0 0 1  1.8 0 0 0 -0.78"/></filter>
    <filter id="sh" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="36"/></filter>
    <filter id="gl" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="14"/></filter>
    <filter id="ghost" x="-5%" y="-5%" width="110%" height="110%"><feColorMatrix type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 0.2 0"/></filter>
    <clipPath id="inner"><path d="${INNER}"/></clipPath>
    <clipPath id="ring"><path clip-rule="evenodd" d="${OUTER} ${INNER}"/></clipPath>
    <radialGradient id="burst" cx="${w * 0.6}" cy="${bt * 0.4}" r="${w * 0.9}" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#FFE06A"/><stop offset="0.24" stop-color="#F6C220"/><stop offset="0.55" stop-color="#F0A800"/><stop offset="0.85" stop-color="#B87400"/><stop offset="1" stop-color="#6E4504"/></radialGradient>
    <radialGradient id="wash" cx="${w * 0.22}" cy="${bt * 0.72}" r="${w * 0.62}" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="${wash}" stop-opacity="0.6"/><stop offset="1" stop-color="${wash}" stop-opacity="0"/></radialGradient>
    <radialGradient id="stagelight" cx="${w * 0.88}" cy="${bt * 0.2}" r="${w * 0.6}" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="${theme.main}" stop-opacity="0.42"/><stop offset="1" stop-color="${theme.main}" stop-opacity="0"/></radialGradient>
    <pattern id="stripes" width="150" height="150" patternUnits="userSpaceOnUse" patternTransform="rotate(-34)"><rect width="58" height="150" fill="#000" opacity="0.17"/></pattern>
    <pattern id="dots" width="18" height="18" patternUnits="userSpaceOnUse"><circle cx="9" cy="9" r="3.6" fill="#000"/></pattern>
    <linearGradient id="dotfade" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#000"/><stop offset="0.45" stop-color="#555"/><stop offset="1" stop-color="#fff"/></linearGradient>
    <mask id="dotmask"><rect x="${B}" y="${B}" width="${w - 2 * B}" height="${bt - B}" fill="url(#dotfade)"/></mask>
    <linearGradient id="shade" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity="0.5"/></linearGradient>
    <linearGradient id="topshade" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#000" stop-opacity="0.4"/><stop offset="1" stop-color="#000" stop-opacity="0"/></linearGradient>
    <linearGradient id="bandbg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#1A1A1A"/><stop offset="1" stop-color="#0A0A0A"/></linearGradient>
  </defs>
  <g transform="translate(${GLOW_PAD},${GLOW_PAD})">
    <path d="${OUTER}" fill="#000" opacity="0.8" filter="url(#sh)" transform="translate(0,38)"/>
    <path d="${OUTER}" fill="none" stroke="${theme.main}" stroke-width="8" opacity="0.6" filter="url(#gl)" stroke-linejoin="round"/>
    <path d="${OUTER}" fill="url(#gold)"/>
    <g clip-path="url(#ring)"><rect width="${w}" height="${hh}" filter="url(#brush)" opacity="0.35"/></g>
    <path d="${OUTER}" fill="none" stroke="#FFEDB8" stroke-width="2.5" opacity="0.9" stroke-linejoin="round"/>
    <path d="${INNER}" fill="#0A0A0A"/>
    <g clip-path="url(#inner)">
      <rect x="${B}" y="${B}" width="${w - 2 * B}" height="${bt - B}" fill="url(#burst)"/>
      <rect x="${B}" y="${B}" width="${w - 2 * B}" height="${bt - B}" fill="url(#stripes)"/>
      <rect x="${B}" y="${B}" width="${w - 2 * B}" height="${bt - B}" fill="url(#wash)"/>
      <rect x="${B}" y="${B}" width="${w - 2 * B}" height="${bt - B}" fill="url(#stagelight)"/>
      <g filter="url(#ghost)"><image x="${w * 0.5 - ew * 0.62}" y="${bt * 0.5 - eh * 0.5}" width="${ew}" height="${eh}" href="${emblem.uri}"/></g>
      <rect x="${B}" y="${B}" width="${w - 2 * B}" height="${bt - B}" fill="url(#dots)" opacity="0.26" mask="url(#dotmask)"/>
      <rect x="${B}" y="${B}" width="${w - 2 * B}" height="150" fill="url(#topshade)"/>
      <rect x="${B}" y="${bt - 170}" width="${w - 2 * B}" height="170" fill="url(#shade)"/>
      <rect x="${B}" y="${bt}" width="${w - 2 * B}" height="${hh - bt - B}" fill="url(#bandbg)"/>
      <rect x="${B}" y="${bt}" width="${w - 2 * B}" height="12" fill="url(#goldH)"/>
      <rect x="${B}" y="${bt + 12}" width="${w - 2 * B}" height="4" fill="#000" opacity="0.6"/>
      <rect x="${B + 40}" y="${LAY.band.bottom - 2}" width="${w - 2 * B - 80}" height="5" fill="${TP.gold}" opacity="0.85"/>
      ${dividers}
      <rect x="${B + 40}" y="${LAY.meter.y - 14}" width="${w - 2 * B - 80}" height="4" fill="${TP.gold}" opacity="0.6"/>
    </g>
    <path d="${INNER}" fill="none" stroke="#2A1B05" stroke-width="5" opacity="0.9" stroke-linejoin="round"/>
    <path d="${INNER}" fill="none" stroke="#FFE08A" stroke-width="1.6" opacity="0.5" stroke-linejoin="round" transform="translate(1.4,1.4)"/>
  </g>
</svg>`;
  return { buf: svgPng(svg), x: CARD.x - GLOW_PAD, y: CARD.y - GLOW_PAD, w: cw, h: ch };
}

/** Holographic foil sweep: a skewed band crossing the card, clipped to the card shape. */
export function shimmerFrames(theme: StageTheme, frames: number, strength = 1): Buffer[] {
  const { w, h: hh } = CARD;
  const out: Buffer[] = [];
  for (let k = 0; k < frames; k++) {
    const q = (k + 0.5) / frames;
    const cx = -260 + (ease3(q) * 0.35 + q * 0.65) * (w + 520);
    const bw = 210;
    const sk = 300;
    const pts = (a: number) => `${cx - a},0 ${cx + a},0 ${cx + a - sk},${hh} ${cx - a - sk},${hh}`;
    out.push(
      svgPng(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${hh}" viewBox="0 0 ${w} ${hh}">
  <defs><linearGradient id="band" gradientUnits="userSpaceOnUse" x1="${cx - bw}" y1="0" x2="${cx + bw}" y2="0"><stop offset="0" stop-color="${theme.main}" stop-opacity="0"/><stop offset="0.18" stop-color="${TP.cyan}" stop-opacity="0.12"/><stop offset="0.34" stop-color="#C77DFF" stop-opacity="0.12"/><stop offset="0.5" stop-color="#fff" stop-opacity="0.42"/><stop offset="0.66" stop-color="#FFD24A" stop-opacity="0.16"/><stop offset="0.82" stop-color="#5BFFB8" stop-opacity="0.12"/><stop offset="1" stop-color="${theme.main}" stop-opacity="0"/></linearGradient><clipPath id="c"><path d="${OUTER}"/></clipPath></defs>
  <g clip-path="url(#c)" opacity="${strength}"><polygon points="${pts(bw)}" fill="url(#band)"/><polygon points="${pts(14)}" fill="#fff" opacity="0.28"/></g></svg>`),
    );
  }
  return out;
}

/** Points along the card edge with outward normals (flames, sparkles), on the card layer's canvas. */
function edgePoints(step: number): { x: number; y: number; nx: number; ny: number }[] {
  const { w, h: hh } = CARD;
  const P = GLOW_PAD;
  const e = CORNER + 24;
  const pts: { x: number; y: number; nx: number; ny: number }[] = [];
  for (let x = e; x <= w - e; x += step) pts.push({ x: P + x, y: P + hh, nx: 0, ny: 1 });
  for (let y = e; y <= hh - e; y += step) pts.push({ x: P, y: P + y, nx: -1, ny: 0 });
  for (let y = e; y <= hh - e; y += step) pts.push({ x: P + w, y: P + y, nx: 1, ny: 0 });
  for (let x = e; x <= w - e; x += step * 1.3) pts.push({ x: P + x, y: P, nx: 0, ny: -1 });
  return pts;
}

/**
 * Looping stage effects around the card (same canvas as the card layer), `frames` frames that loop seamlessly. Everything is clipped
 * to the OUTSIDE of the card, so the artwork and its frame lines are never covered.
 *  cold: ice glints, warm: pulsing amber glow and embers, hot: flame tongues and heat glow, sealed: slow gold pulse and glints,
 *  packed: green and white sparkles all around.
 */
export function stageFxFrames(theme: StageTheme, frames: number): Buffer[] {
  const { w, h: hh } = CARD;
  const cw = w + 2 * GLOW_PAD;
  const ch = hh + 2 * GLOW_PAD;
  const edge = edgePoints(46);
  const outside = `M0,0 H${cw} V${ch} H0 Z ${roundRect(w, hh, CORNER, GLOW_PAD, GLOW_PAD)}`;
  const out: Buffer[] = [];
  for (let k = 0; k < frames; k++) {
    const ph = (k / frames) * TAU;
    const parts: string[] = [];
    const pulse = (base: number, amp: number) => base + amp * Math.sin(ph);
    const glowStroke = (o: number, sw = 8) => `<path d="${OUTER}" transform="translate(${GLOW_PAD},${GLOW_PAD})" fill="none" stroke="${theme.main}" stroke-width="${sw}" opacity="${o.toFixed(3)}" filter="url(#g)" stroke-linejoin="round"/>`;
    if (theme.stage === "hot") {
      parts.push(glowStroke(pulse(0.45, 0.2), 14));
      const r = rng(7);
      for (const p of edge) {
        for (let j = 0; j < 2; j++) {
          const seedPh = r() * TAU;
          const along = (r() - 0.5) * 34;
          const hgt = (30 + r() * 74) * (0.68 + 0.32 * Math.sin(ph * (j + 1) + seedPh)) * (p.ny !== 0 ? 0.4 : 0.62);
          const lean = 11 * Math.sin(ph + seedPh * 1.7);
          const ww = 11 + r() * 13;
          const tx = -p.ny;
          const ty = p.nx;
          const bx = p.x + tx * along;
          const by = p.y + ty * along;
          const tongue = (s2: number, fill: string, o: number) => {
            const H2 = hgt * s2;
            const W2 = ww * s2;
            const a0 = [bx - tx * W2, by - ty * W2];
            const b0 = [bx + tx * W2, by + ty * W2];
            const T = [bx + p.nx * H2 + tx * lean * s2, by + p.ny * H2 + ty * lean * s2];
            const c = (base: number[], n: number, tt: number) => `${(base[0] + p.nx * H2 * n + tx * tt).toFixed(1)},${(base[1] + p.ny * H2 * n + ty * tt).toFixed(1)}`;
            return `<path d="M${a0[0].toFixed(1)},${a0[1].toFixed(1)} C${c(a0, 0.4, -W2 * 0.2)} ${c(T, -0.32, -W2 * 0.1 - lean * 0.2 * s2)} ${T[0].toFixed(1)},${T[1].toFixed(1)} C${c(T, -0.28, W2 * 0.55)} ${c(b0, 0.45, W2 * 0.35)} ${b0[0].toFixed(1)},${b0[1].toFixed(1)}Z" fill="${fill}" opacity="${o}"/>`;
          };
          parts.push(`<g filter="url(#s2)">${tongue(1, theme.main, 0.8)}${tongue(0.66, "#FF8A1F", 0.9)}${tongue(0.34, "#FFE08A", 0.95)}</g>`);
        }
      }
    } else if (theme.stage === "warm") {
      parts.push(glowStroke(pulse(0.42, 0.18), 12));
      const r = rng(21);
      for (let i = 0; i < 16; i++) {
        const p = edge[Math.floor(r() * edge.length)];
        const life = (k / frames + r()) % 1;
        const o = Math.sin(Math.PI * life);
        parts.push(`<circle cx="${p.x + p.nx * life * 70 + (r() - 0.5) * 30}" cy="${p.y + p.ny * life * 70 - life * 60}" r="${(2 + r() * 2.2).toFixed(1)}" fill="${theme.light}" opacity="${(o * 0.9).toFixed(3)}" filter="url(#s2)"/>`);
      }
    } else if (theme.stage === "cold") {
      parts.push(glowStroke(pulse(0.3, 0.1), 10));
      const r = rng(5);
      for (let i = 0; i < 26; i++) {
        const p = edge[Math.floor(r() * edge.length)];
        const outward = 6 + r() * 40;
        const o = Math.max(0, Math.sin(ph + r() * TAU)) ** 2;
        parts.push(star(p.x + p.nx * outward + (r() - 0.5) * 20, p.y + p.ny * outward + (r() - 0.5) * 20, 6 + r() * 12, i % 3 ? theme.light : "#fff", o));
      }
    } else {
      const sealed = theme.stage === "sealed";
      parts.push(glowStroke(pulse(sealed ? 0.4 : 0.55, 0.18), sealed ? 10 : 14));
      const r = rng(sealed ? 31 : 41);
      const n = sealed ? 14 : 44;
      for (let i = 0; i < n; i++) {
        const p = edge[Math.floor(r() * edge.length)];
        const reach = 6 + r() * 54;
        const o = Math.max(0, Math.sin(ph + r() * TAU)) ** 3;
        parts.push(star(p.x + p.nx * reach + (r() - 0.5) * 16, p.y + p.ny * reach + (r() - 0.5) * 16, 7 + r() * (sealed ? 10 : 16), i % 2 ? theme.light : "#fff", o));
      }
    }
    out.push(svgPng(`<svg xmlns="http://www.w3.org/2000/svg" width="${cw}" height="${ch}" viewBox="0 0 ${cw} ${ch}"><defs><filter id="g" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="12"/></filter><filter id="s2" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="2.4"/></filter><clipPath id="out"><path clip-rule="evenodd" d="${outside}"/></clipPath></defs><g clip-path="url(#out)">${parts.join("")}</g></svg>`));
  }
  return out;
}

// --- stage badge and stage meter ----------------------------------------------------------------------------------------

const SVG_FONT = (family: string, size: number, extra = "") => `font-family="${family}" font-size="${size}" ${extra}`;

/** Ink width of a line of text in `family` at `size` (rendered, so exact). */
async function textWidth(text: string, family: string, size: number, ls: number, weight = 400): Promise<number> {
  const probe = svgPng(`<svg xmlns="http://www.w3.org/2000/svg" width="2000" height="${Math.ceil(size * 1.6)}"><text x="1000" y="${size * 1.1}" text-anchor="middle" font-family="${family}" font-weight="${weight}" font-size="${size}" letter-spacing="${ls}" fill="#fff">${text}</text></svg>`);
  return inkWidth(probe);
}

const BADGE_H = 124;
const BADGE_PAD = 26;

/** The stage badge, top-left of the photo: a skewed solid block in the stage colour (a gold gradient for SEALED, a green one for PACKED) with the stage word at 104 px. */
export async function stampLayer(theme: StageTheme): Promise<Drawn> {
  const size = 104;
  const ls = 4;
  const tw = await textWidth(theme.label, "Bebas Neue", size, ls);
  const bw = Math.round(tw + 76);
  const W2 = bw + 2 * BADGE_PAD;
  const H2 = BADGE_H + 2 * BADGE_PAD;
  const gold = theme.stage === "sealed" || theme.stage === "packed";
  const fill = gold ? "url(#bg)" : theme.main;
  const grad = theme.stage === "packed" ? [theme.light, theme.main, "#15803D"] : [TP.goldLight, TP.gold, "#B07A10"];
  const ink = theme.stage === "hot" ? "#FFFFFF" : "#0A0A0A";
  const sk = 16;
  const pts = `${BADGE_PAD + sk},${BADGE_PAD} ${BADGE_PAD + bw},${BADGE_PAD} ${BADGE_PAD + bw - sk},${BADGE_PAD + BADGE_H} ${BADGE_PAD},${BADGE_PAD + BADGE_H}`;
  const sparkle = gold ? `${star(BADGE_PAD + bw - 4, BADGE_PAD + 4, 22, "#FFF7D6", 1)}${star(BADGE_PAD + 6, BADGE_PAD + BADGE_H - 4, 16, "#FFF7D6", 0.95)}` : "";
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W2}" height="${H2}" viewBox="0 0 ${W2} ${H2}">
  <defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${grad[0]}"/><stop offset="0.5" stop-color="${grad[1]}"/><stop offset="1" stop-color="${grad[2]}"/></linearGradient>
  <filter id="drop" x="-20%" y="-20%" width="150%" height="170%"><feDropShadow dx="0" dy="8" stdDeviation="7" flood-color="#000" flood-opacity="0.7"/></filter></defs>
  <g filter="url(#drop)"><polygon points="${pts}" fill="${fill}" stroke="#0A0A0A" stroke-width="7" stroke-linejoin="round"/></g>
  <polygon points="${pts}" fill="none" stroke="#fff" stroke-opacity="0.35" stroke-width="2" stroke-linejoin="round" transform="translate(2,2) scale(0.985)"/>
  <text x="${BADGE_PAD + bw / 2 + 2 + ls / 2}" y="${BADGE_PAD + BADGE_H / 2 + size * 0.35}" text-anchor="middle" ${SVG_FONT("Bebas Neue", size, `letter-spacing="${ls}"`)} fill="${ink}">${theme.label}</text>${sparkle}</svg>`;
  return { buf: svgPng(svg), x: CARD.x + LAY.badge.x - BADGE_PAD, y: CARD.y + LAY.badge.y - BADGE_PAD, w: W2, h: H2 };
}

const MT = LAY.meter;
const segX = (i: number) => i * (MT.cellW + MT.gap);

/** Stage meter at the bottom of the card: 5 chunky cells COLD..PACKED, the label inside each. `base` has all cells dim; `lit[i]` is cell i lit with a glow. */
export function meterLayers(): { base: Drawn; lit: Drawn[] } {
  const sk = 14;
  const seg = (i: number, lit: boolean, ox: number, oy: number) => {
    const t = STAGE_THEMES[DEAL_STAGES[i]];
    const x = ox + segX(i);
    const pts = `${x + sk},${oy} ${x + MT.cellW},${oy} ${x + MT.cellW - sk},${oy + MT.h} ${x},${oy + MT.h}`;
    const label = `<text x="${x + MT.cellW / 2}" y="${oy + MT.h / 2 + 10}" text-anchor="middle" font-family="Bebas Neue" font-size="30" letter-spacing="4" fill="${lit ? "#0A0A0A" : t.main}" opacity="${lit ? 1 : 0.8}">${t.label}</text>`;
    if (lit) return `<polygon points="${pts}" fill="${t.main}" filter="url(#mg)" opacity="0.95"/><polygon points="${pts}" fill="url(#lg${i})" stroke="#0A0A0A" stroke-width="3"/>${label}`;
    return `<polygon points="${pts}" fill="${t.main}" fill-opacity="0.14" stroke="${t.main}" stroke-opacity="0.6" stroke-width="2.5"/>${label}`;
  };
  const defs = `<defs><filter id="mg" x="-40%" y="-120%" width="180%" height="340%"><feGaussianBlur stdDeviation="9"/></filter>${DEAL_STAGES.map((s, i) => `<linearGradient id="lg${i}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${STAGE_THEMES[s].light}"/><stop offset="1" stop-color="${STAGE_THEMES[s].main}"/></linearGradient>`).join("")}</defs>`;
  const x = CARD.x + MT.x;
  const y = CARD.y + MT.y;
  const base = svgPng(`<svg xmlns="http://www.w3.org/2000/svg" width="${MT.w}" height="${MT.h}">${defs}${DEAL_STAGES.map((_s, i) => seg(i, false, 0, 0)).join("")}</svg>`);
  const PAD = 26;
  const lit = DEAL_STAGES.map((_s, i) => ({
    buf: svgPng(`<svg xmlns="http://www.w3.org/2000/svg" width="${MT.cellW + 2 * PAD}" height="${MT.h + 2 * PAD}">${defs}${seg(i, true, PAD - segX(i), PAD)}</svg>`),
    x: x + segX(i) - PAD,
    y: y - PAD,
    w: MT.cellW + 2 * PAD,
    h: MT.h + 2 * PAD,
  }));
  return { base: { buf: base, x, y, w: MT.w, h: MT.h }, lit };
}

/** Which steps are lit in the final state: the active one, or all five at PACKED (meter full). */
export const litSteps = (stage: DealStage): number[] => (stage === "packed" ? [0, 1, 2, 3, 4] : [stageIndex(stage)]);

// --- cutout -----------------------------------------------------------------------------------------------------------

/**
 * The cutout is scaled so the figure is `targetW` wide, its head centre sits at card x `headX` and its hair top at card y `top` (above
 * the card edge: the break-out). It runs off the left, right and bottom of the photo area: cut at the inner border and at the name band.
 */
export const CUTOUT = { top: -30, targetW: 830, headX: 570 };

/** Face found in a cutout (face.ts, YuNet): eye midpoint and face box height, in pixels of an image `srcW` wide (the same picture at any size). */
export interface CutoutFace {
  eyeX: number;
  eyeY: number;
  h: number;
  srcW: number;
}

/**
 * Where a detected face goes on the card, in card coordinates: the eye midpoint at (eyeX, eyeY) and the face box `h` tall, so every player
 * sits at the same size and place whatever the photo. A small source is enlarged at most `maxUpscale` (more gets soft): the face is then
 * a little smaller, the eyes stay on the same line.
 */
export const FACE_SLOT = { eyeX: 560, eyeY: 236, h: 300, maxUpscale: 2.8 };

/** Distance (card px) from the eye line of the face slot down to the name band: the figure has to cover it, or its foot shows. */
const EYE_TO_BAND = LAY.band.top - FACE_SLOT.eyeY;
/** A photo that falls short of the name band may be enlarged up to this much beyond the face slot so it still reaches the band. */
export const FACE_FILL_MAX = 1.35;

/**
 * Scale (final px per cutout px) and destination offsets of a cutout whose face was detected, for the photo-area layer of cutoutLayer
 * (destination origin = card x BORDER, card y -70). `srcTop` is the first cutout row that is drawn. The face fills the face slot; a cutout
 * whose bottom edge would stop above the name band is enlarged around the eyes (at most FACE_FILL_MAX, never past maxUpscale) to reach it.
 * `reaches` says whether the figure covers the photo area down to the band at the plain face-slot scale.
 */
export function facePlacement(face: CutoutFace, cutoutW: number, srcTop: number, cutoutH = Infinity): { scale: number; left: number; top: number; reaches: boolean } {
  const k = cutoutW / face.srcW; // cutout px per face-measurement px
  const eyeX = face.eyeX * k;
  const eyeY = face.eyeY * k;
  const base = Math.min(FACE_SLOT.h / Math.max(1, face.h * k), FACE_SLOT.maxUpscale);
  const below = cutoutH - eyeY; // cutout px from the eyes down to the bottom edge
  const reaches = below * base >= EYE_TO_BAND - 2;
  const scale = reaches ? base : Math.min(Math.max(base, EYE_TO_BAND / Math.max(1, below)), base * FACE_FILL_MAX, FACE_SLOT.maxUpscale);
  return { scale, left: Math.round(FACE_SLOT.eyeX - BORDER - eyeX * scale), top: Math.round(70 + FACE_SLOT.eyeY - (eyeY - srcTop) * scale), reaches };
}

/** Whether the cutout at `path` covers the photo area down to the name band when its face sits in the face slot. */
export async function reachesNameBand(path: string, face: CutoutFace): Promise<boolean> {
  const m = await sharp(path).metadata();
  return facePlacement(face, m.width!, 0, m.height!).reaches;
}

/**
 * Player cutout: large head and shoulders anchored to the card (no fade: the chest is cut by the name band), a stage-coloured rim light
 * on the edges facing the light, a pale rim on the other side and a soft drop shadow so it stands off the amber. Only the part inside
 * the photo area (plus the break-out above the card top) is kept, so the layer is exactly that size.
 */
export async function cutoutLayer(cutoutPath: string, theme: StageTheme, zoom = 1, face?: CutoutFace): Promise<Drawn> {
  const B = BORDER;
  const BREAK = 70;
  const meta = await sharp(cutoutPath).metadata();
  // 1. where is the figure: bounding box and head centre, measured on a small copy
  const small = await sharp(cutoutPath).resize(480).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const sw = small.info.width;
  const sh = small.info.height;
  let minX = sw, maxX = 0, minY = sh, maxY = 0;
  for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) if (small.data[(y * sw + x) * 4 + 3] > 40) {
    minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y);
  }
  let hsum = 0, hn = 0;
  for (let y = minY; y < minY + Math.round((maxY - minY) * 0.14); y++) for (let x = minX; x <= maxX; x++) if (small.data[(y * sw + x) * 4 + 3] > 40) { hsum += x; hn++; }
  const headX = hn ? hsum / hn : (minX + maxX) / 2;
  const r = meta.width! / sw; // original px per small px
  const srcTop = Math.round(minY * r);
  // 2. scale and position: from the detected face (same size and place on every card), else from the figure width and head centre
  const place = face ? facePlacement(face, meta.width!, srcTop, meta.height!) : null;
  const k = (CUTOUT.targetW * zoom) / (maxX - minX + 1); // final px per small px
  const fscale = place ? place.scale : k / r; // final px per original px
  const figLeft = place ? place.left : Math.round(CUTOUT.headX - headX * k) - B; // destination x of the cutout's left edge
  const figTop = place ? place.top : BREAK + CUTOUT.top; // destination y of row srcTop
  // 3. the part of the original that ends up visible, scaled to final size
  const visH = BREAK + LAY.band.top - figTop;
  const srcH = Math.max(1, Math.min(meta.height! - srcTop, Math.ceil(visH / fscale)));
  const cw = Math.max(1, Math.round(meta.width! * fscale));
  const ch = Math.max(1, Math.round(srcH * fscale));
  const raw = await sharp(cutoutPath).extract({ left: 0, top: srcTop, width: meta.width!, height: srcH }).resize(cw, ch, { kernel: "lanczos3" }).ensureAlpha().raw().toBuffer();
  const px = cw * ch;
  const A = new Float32Array(px);
  for (let i = 0; i < px; i++) A[i] = raw[i * 4 + 3] / 255;
  // edges outside the picture count as "same as the nearest pixel", so the crop edges never get a rim light
  const at = (x: number, y: number) => A[Math.min(ch - 1, Math.max(0, y)) * cw + Math.min(cw - 1, Math.max(0, x))];
  const c = theme.main;
  const [lr, lg, lb] = [parseInt(c.slice(1, 3), 16), parseInt(c.slice(3, 5), 16), parseInt(c.slice(5, 7), 16)];
  const rim = Buffer.alloc(px * 4);
  for (let y = 0; y < ch; y++) {
    for (let x = 0; x < cw; x++) {
      const a = A[y * cw + x];
      if (a <= 0.01) continue;
      const lit = Math.max(0, a - at(x + 9, y + 7));
      const back = Math.max(0, a - at(x - 7, y - 4));
      const i = (y * cw + x) * 4;
      const la = Math.min(1, lit * 1.05);
      const ba = Math.min(1, back * 0.5);
      const al = la + ba * (1 - la);
      if (al <= 0) continue;
      rim[i] = Math.round((lr * la + 245 * ba * (1 - la)) / al);
      rim[i + 1] = Math.round((lg * la + 245 * ba * (1 - la)) / al);
      rim[i + 2] = Math.round((lb * la + 250 * ba * (1 - la)) / al);
      rim[i + 3] = Math.round(al * 255);
    }
  }
  const rimSoft = await sharp(rim, { raw: { width: cw, height: ch, channels: 4 } }).blur(1.6).raw().toBuffer();
  const body = await sharp(raw, { raw: { width: cw, height: ch, channels: 4 } }).linear(1.08, -4).modulate({ saturation: 1.06 }).png().toBuffer();
  const lit = await sharp(body).composite([{ input: await sharp(rimSoft, { raw: { width: cw, height: ch, channels: 4 } }).png().toBuffer(), blend: "over" }]).raw().toBuffer();
  // 4. crop to the photo area: x BORDER..card.w-BORDER, y -BREAK..band.top
  const dw = CARD.w - 2 * B;
  const dh = BREAK + LAY.band.top;
  const dest = Buffer.alloc(dw * dh * 4);
  for (let dy = 0; dy < dh; dy++) {
    const sy = dy - figTop;
    if (sy < 0 || sy >= ch) continue;
    for (let dx = 0; dx < dw; dx++) {
      const sx = dx - figLeft;
      if (sx < 0 || sx >= cw) continue;
      const s = (sy * cw + sx) * 4;
      const d = (dy * dw + dx) * 4;
      dest[d] = lit[s]; dest[d + 1] = lit[s + 1]; dest[d + 2] = lit[s + 2]; dest[d + 3] = lit[s + 3];
    }
  }
  const fig = await sharp(dest, { raw: { width: dw, height: dh, channels: 4 } }).png().toBuffer();
  const alpha = await sharp(dest, { raw: { width: dw, height: dh, channels: 4 } }).extractChannel(3).toBuffer();
  const shadowA = await sharp(alpha, { raw: { width: dw, height: dh, channels: 1 } }).blur(14).linear(0.55, 0).raw().toBuffer();
  const shadow = await sharp({ create: { width: dw, height: dh, channels: 3, background: "#000" } }).joinChannel(shadowA, { raw: { width: dw, height: dh, channels: 1 } }).png().toBuffer();
  const buf = await sharp({ create: { width: dw, height: dh, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite([
      { input: shadow, left: 10, top: 12 },
      { input: fig, left: 0, top: 0 },
    ])
    .png()
    .toBuffer();
  return { buf: await sharp(buf).extract({ left: 0, top: 0, width: dw, height: dh }).png().toBuffer(), x: CARD.x + B, y: CARD.y - BREAK, w: dw, h: dh };
}

// --- text on the card -------------------------------------------------------------------------------------------------------

const dataUri = (b: Buffer) => `data:image/png;base64,${b.toString("base64")}`;
const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;");

/**
 * The name band: given name ~46 px between two amber bars, SURNAME as big as fits (164 px max, 150 with an accent) in white with an amber outline and a
 * hard shadow, centred, baseline on LAY.band.baseline.
 */
export async function nameLayer(c: CardContent, _theme: StageTheme): Promise<Drawn> {
  const words = c.name.toUpperCase().split(/\s+/);
  const sur = esc((c.surname ?? words[words.length - 1]).toUpperCase());
  const first = esc(words.filter((x) => !sur.split(/\s+/).includes(x)).join(" "));
  const maxW = CARD.w - 2 * BORDER - 90;
  const ls = 3;
  const accent = /[ÀÁÂÃÄÅÈÉÊËÍÎÏÒÓÔÕÖÙÚÛÜÇÑ]/.test(sur);
  let size = accent ? 150 : 164;
  while (size > 70 && (await textWidth(sur, "Bebas Neue", size, ls)) + size * 0.1 > maxW) size -= 4;
  const hh = LAY.band.bottom - LAY.band.top;
  const cx = CARD.w / 2;
  const fs = 46;
  const fls = 12;
  const ftw = first ? await textWidth(first, "Bebas Neue", fs, fls) : 0;
  const fy = LAY.band.firstCy - LAY.band.top + fs * 0.35;
  const barY = LAY.band.firstCy - LAY.band.top - 3;
  const bars = first
    ? `<rect x="${cx - ftw / 2 - 28 - 110}" y="${barY}" width="110" height="6" fill="${TP.gold}"/><rect x="${cx + ftw / 2 + 28}" y="${barY}" width="110" height="6" fill="${TP.gold}"/>`
    : "";
  const by = LAY.band.baseline - LAY.band.top;
  const sw = Math.max(5, Math.round(size * 0.04));
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${CARD.w}" height="${hh}" viewBox="0 0 ${CARD.w} ${hh}">
  ${bars}
  ${first ? `<text x="${cx + fls / 2}" y="${fy}" text-anchor="middle" ${SVG_FONT("Bebas Neue", fs, `letter-spacing="${fls}"`)} fill="#FFFFFF">${first}</text>` : ""}
  <text x="${cx + ls / 2 + 3}" y="${by + 7}" text-anchor="middle" ${SVG_FONT("Bebas Neue", size, `letter-spacing="${ls}"`)} fill="#000" stroke="#000" stroke-width="${sw}" stroke-linejoin="round" opacity="0.8">${sur}</text>
  <text x="${cx + ls / 2}" y="${by}" text-anchor="middle" ${SVG_FONT("Bebas Neue", size, `letter-spacing="${ls}"`)} fill="#FFFFFF" stroke="${TP.gold}" stroke-width="${sw}" stroke-linejoin="round" paint-order="stroke">${sur}</text></svg>`;
  return { buf: svgPng(svg), x: CARD.x, y: CARD.y + LAY.band.top, w: CARD.w, h: hh };
}

/** Position (black on an amber block, 46 px), under the stage badge. */
export async function positionLayer(c: CardContent): Promise<Drawn> {
  const text = esc(c.position.toUpperCase());
  const size = 46;
  const ls = 3;
  const tw = await textWidth(text, "Bebas Neue", size, ls);
  const pw = Math.round(tw + 52);
  const P = 12;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${pw + 2 * P}" height="${LAY.pos.h + 2 * P}"><defs><filter id="d" x="-20%" y="-20%" width="150%" height="170%"><feDropShadow dx="0" dy="5" stdDeviation="4" flood-color="#000" flood-opacity="0.65"/></filter></defs>
  <g filter="url(#d)"><rect x="${P}" y="${P}" width="${pw}" height="${LAY.pos.h}" rx="12" fill="${TP.gold}" stroke="#0A0A0A" stroke-width="4"/></g>
  <text x="${P + pw / 2 + ls / 2}" y="${P + LAY.pos.h / 2 + size * 0.35}" text-anchor="middle" ${SVG_FONT("Bebas Neue", size, `letter-spacing="${ls}"`)} fill="#0A0A0A">${text}</text></svg>`;
  return { buf: svgPng(svg), x: CARD.x + LAY.pos.x - P, y: CARD.y + LAY.pos.y - P, w: pw + 2 * P, h: LAY.pos.h + 2 * P };
}

/**
 * The money line, one plate centred at the bottom of the photo area: "BID €80M  ·  ASKING €100M", or "FEE €80M (+€10M)". Bebas Neue, the
 * label in gold, the amount big in white, the separator a small lit diamond in the stage colour. It is a still layer (no count-up), so a
 * paused frame always shows the final figures. The text shrinks to fit the card; add-ons go first when even the smallest size is too wide.
 * Null when there is no amount: no plate, no gap.
 */
export async function moneyLayer(c: CardContent, theme: StageTheme): Promise<Drawn | null> {
  const segs = (c.money ?? []).filter((s) => s.value);
  if (!segs.length) return null;
  const M = LAY.money;
  const PAD_X = 44;
  const VALUE_SIZE = 72;
  const SHADOW = 14;
  const maxPlate = CARD.w - 2 * BORDER - 56;
  type Piece = { text: string; size: number; ls: number; fill: string; gap: number; w: number };
  const build = async (withAddOns: boolean, k: number): Promise<{ pieces: Piece[]; seps: number[]; total: number }> => {
    const pieces: Piece[] = [];
    const seps: number[] = [];
    const add = async (text: string, size: number, ls: number, fill: string, gap: number) => {
      const s = Math.round(size * k);
      pieces.push({ text: esc(text), size: s, ls, fill, gap: Math.round(gap * k), w: await textWidth(esc(text), "Bebas Neue", s, ls) });
    };
    for (let i = 0; i < segs.length; i++) {
      const g = segs[i];
      if (i > 0) seps.push(pieces.length);
      await add(g.label, 40, 5, TP.gold, i > 0 ? 64 : 0);
      await add(g.value, VALUE_SIZE, 1, "#FFFFFF", 16);
      if (withAddOns && g.addOns) await add(g.addOns, 46, 1, TP.goldLight, 12);
    }
    // separators sit in the gap before the first piece of every segment after the first (64 px wide)
    const total = pieces.reduce((n, p) => n + p.gap + p.w, 0);
    return { pieces, seps, total };
  };
  let withAdd = true;
  let k = 1;
  let b = await build(withAdd, k);
  while (b.total + 2 * PAD_X > maxPlate && k > 0.6) {
    k = +(k - 0.05).toFixed(2);
    b = await build(withAdd, k);
  }
  if (b.total + 2 * PAD_X > maxPlate && segs.some((g) => g.addOns)) {
    withAdd = false;
    k = 1;
    b = await build(withAdd, k);
    while (b.total + 2 * PAD_X > maxPlate && k > 0.6) {
      k = +(k - 0.05).toFixed(2);
      b = await build(withAdd, k);
    }
  }
  const pw = Math.round(b.total + 2 * PAD_X);
  const W2 = pw + 2 * SHADOW;
  const H2 = M.h + 2 * SHADOW;
  const baseY = SHADOW + M.h / 2 + VALUE_SIZE * k * 0.35;
  let x = SHADOW + PAD_X;
  const out: string[] = [];
  b.pieces.forEach((p, i) => {
    if (b.seps.includes(i)) {
      // diamond centred in the gap before this piece
      const cx = x + p.gap / 2;
      const cy = SHADOW + M.h / 2;
      const r = 10 * k;
      out.push(`<polygon points="${cx},${cy - r} ${cx + r},${cy} ${cx},${cy + r} ${cx - r},${cy}" fill="${theme.main}" stroke="#0A0A0A" stroke-width="2"/>`);
    }
    x += p.gap;
    out.push(`<text x="${x + p.w / 2 + p.ls / 2}" y="${baseY}" text-anchor="middle" ${SVG_FONT("Bebas Neue", p.size, `letter-spacing="${p.ls}"`)} fill="${p.fill}">${p.text}</text>`);
    x += p.w;
  });
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W2}" height="${H2}" viewBox="0 0 ${W2} ${H2}">
  <defs><linearGradient id="pl" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#1F1F1F"/><stop offset="1" stop-color="#0A0A0A"/></linearGradient>
  <filter id="d" x="-10%" y="-30%" width="120%" height="190%"><feDropShadow dx="0" dy="6" stdDeviation="6" flood-color="#000" flood-opacity="0.7"/></filter></defs>
  <g filter="url(#d)"><rect x="${SHADOW}" y="${SHADOW}" width="${pw}" height="${M.h}" rx="16" fill="url(#pl)" fill-opacity="0.94" stroke="${TP.gold}" stroke-width="5"/></g>
  <rect x="${SHADOW + 9}" y="${SHADOW + 9}" width="${pw - 18}" height="${M.h - 18}" rx="9" fill="none" stroke="${TP.gold}" stroke-opacity="0.35" stroke-width="2"/>
  ${out.join("\n  ")}</svg>`;
  return { buf: svgPng(svg), x: Math.round(CARD.x + AXIS - W2 / 2), y: CARD.y + M.y - SHADOW, w: W2, h: H2 };
}

const FLAG_DIR = resolve(REPO_ROOT, "node_modules/flag-icons/flags/4x3");

/** National flag (flag-icons, MIT, from SVG) with a white edge, under the position. Falls back to a code block. */
export async function flagLayer(code: string | undefined, nationality: string | undefined): Promise<Drawn> {
  const F = LAY.flag;
  const P = 12;
  const pos = { x: CARD.x + F.x - P, y: CARD.y + F.y - P, w: F.w + 2 * P, h: F.h + 2 * P };
  const file = code ? join(FLAG_DIR, `${code}.svg`) : "";
  const shadow = `<defs><filter id="d" x="-20%" y="-20%" width="150%" height="170%"><feDropShadow dx="0" dy="5" stdDeviation="4" flood-color="#000" flood-opacity="0.65"/></filter></defs>`;
  if (!file || !existsSync(file)) {
    const t = esc((nationality ?? "---").slice(0, 3).toUpperCase());
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${pos.w}" height="${pos.h}">${shadow}<g filter="url(#d)"><rect x="${P}" y="${P}" width="${F.w}" height="${F.h}" rx="9" fill="#151515" stroke="#fff" stroke-width="5"/></g><text x="${P + F.w / 2}" y="${P + F.h / 2 + 15}" text-anchor="middle" ${SVG_FONT("Bebas Neue", 42, 'letter-spacing="3"')} fill="#fff">${t}</text></svg>`;
    return { buf: svgPng(svg), ...pos };
  }
  const flag = await sharp(readFileSync(file), { density: 300 }).resize(F.w, F.h, { fit: "fill" }).png().toBuffer();
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${pos.w}" height="${pos.h}">${shadow}<defs><clipPath id="c"><rect x="${P}" y="${P}" width="${F.w}" height="${F.h}" rx="9"/></clipPath></defs>
  <g filter="url(#d)"><rect x="${P}" y="${P}" width="${F.w}" height="${F.h}" rx="9" fill="#fff"/></g>
  <image x="${P}" y="${P}" width="${F.w}" height="${F.h}" href="${dataUri(flag)}" clip-path="url(#c)"/>
  <rect x="${P + 2.5}" y="${P + 2.5}" width="${F.w - 5}" height="${F.h - 5}" rx="7" fill="none" stroke="#fff" stroke-width="5"/></svg>`;
  return { buf: svgPng(svg), ...pos };
}

/** FROM or TO cell: small label, big crest (100 x 120), club name at ~40 px in white with a shadow; one layer per side, centred on its axis. */
export async function clubCellLayer(club: string, side: "left" | "right", crest?: Buffer): Promise<Drawn> {
  const X = LAY.xfer;
  const cx = side === "left" ? X.leftCx : X.rightCx;
  const { w: bw, h: bh } = X.crest;
  const art = crest
    ? `<image x="${(X.cellW - bw) / 2}" y="${X.crestTop}" width="${bw}" height="${bh}" href="${dataUri(crest)}"/>`
    : `<svg x="${(X.cellW - bw) / 2}" y="${X.crestTop}" width="${bw}" height="${bh}" viewBox="0 0 ${BADGE.w} ${BADGE.h}">${badgeSvg(clubBadge(club), side)}</svg>`;
  const name = esc(club.toUpperCase());
  const ls = 2;
  let size = 42;
  while (size > 22 && (await textWidth(name, "Bebas Neue", size, ls)) > X.cellW - 14) size -= 2;
  const nameY = X.crestTop + bh + 12 + size * 0.7;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${X.cellW}" height="${X.h}" viewBox="0 0 ${X.cellW} ${X.h}">
  <defs><filter id="d" x="-30%" y="-20%" width="160%" height="150%"><feDropShadow dx="0" dy="6" stdDeviation="5" flood-color="#000" flood-opacity="0.7"/></filter></defs>
  <text x="${X.cellW / 2 + 4}" y="22" text-anchor="middle" ${SVG_FONT("Figtree", 24, 'font-weight="700" letter-spacing="8"')} fill="${TP.gold}">${side === "left" ? "FROM" : "TO"}</text>
  <g filter="url(#d)">${art}</g>
  <text x="${X.cellW / 2 + ls / 2}" y="${nameY}" text-anchor="middle" ${SVG_FONT("Bebas Neue", size, `letter-spacing="${ls}"`)} fill="#FFFFFF">${name}</text></svg>`;
  return { buf: svgPng(svg), x: CARD.x + cx - X.cellW / 2, y: CARD.y + X.y, w: X.cellW, h: X.h };
}

// --- arrow ------------------------------------------------------------------------------------------------------------

/** Arrow canvas between the two crests; it is centred on the crests' vertical centre. */
export const ARROW = { w: 200, h: 120, frames: 24, cx: CARD.x + LAY.xfer.arrowCx, y: Math.round(CARD.y + LAY.xfer.y + LAY.xfer.crestTop + LAY.xfer.crest.h / 2 - 60) };

/** Three bold amber chevrons chasing each other from FROM to TO, looped. */
export function arrowFrames(): Buffer[] {
  const out: Buffer[] = [];
  const chev = (x: number, o: number) => `<polyline points="${x},16 ${x + 46},${ARROW.h / 2} ${x},${ARROW.h - 16}" fill="none" stroke="${TP.gold}" stroke-width="24" stroke-linecap="round" stroke-linejoin="round" opacity="${o.toFixed(3)}"/>`;
  for (let k = 0; k < ARROW.frames; k++) {
    const ph = k / ARROW.frames;
    const parts = [0, 1, 2].map((i) => chev(18 + i * 60, 0.28 + 0.72 * Math.pow(0.5 + 0.5 * Math.cos(TAU * (ph - i / 3.6)), 2.2)));
    out.push(svgPng(`<svg xmlns="http://www.w3.org/2000/svg" width="${ARROW.w}" height="${ARROW.h}" viewBox="0 0 ${ARROW.w} ${ARROW.h}"><defs><filter id="g" x="-40%" y="-60%" width="180%" height="220%"><feGaussianBlur stdDeviation="8"/></filter></defs><g filter="url(#g)" opacity="0.85">${parts.join("")}</g>${parts.join("")}</svg>`));
  }
  return out;
}

// --- stats ------------------------------------------------------------------------------------------------------------

export const STATS = { x: CARD.x + LAY.stats.x, y: CARD.y + LAY.stats.y, w: LAY.stats.w, h: LAY.stats.h };

/**
 * Stats row: equal-width columns (the dividers are in the card), numbers 84 px and labels 22 px on shared baselines. MATCHES and GOALS
 * count up with an ease-out; AGE and CM show their real value from the first frame (a paused reel must never show a wrong age or
 * height). The last frame shows the final numbers.
 */
export async function statsFrames(stats: CardContent["stats"], frames: number): Promise<Buffer[]> {
  const col = STATS.w / stats.length;
  const numSize = 84;
  // reserve each number's final ink width, so the digits never shift while counting
  const boxW = await Promise.all(stats.map(async (s) => (await inkWidth(await png(h("div", txt({ width: 400, height: numSize + 20, fontFamily: "Bebas Neue", fontSize: numSize, letterSpacing: 1, color: "#fff" }), String(s.value)), 400, numSize + 20))) + 8));
  const out: Buffer[] = [];
  for (let k = 0; k < frames; k++) {
    const p = ease3(frames === 1 ? 1 : k / (frames - 1));
    const cells = stats.map((s, i) =>
      h("div", txt({ width: col, flexDirection: "column", alignItems: "center", justifyContent: "flex-end" }), [
        h("div", txt({ width: boxW[i], justifyContent: "flex-end", fontFamily: "Bebas Neue", fontSize: numSize, lineHeight: 1, letterSpacing: 1, color: "#FFFFFF", height: numSize }), String(s.label === "AGE" || s.label === "CM" ? s.value : Math.round(s.value * p))),
        h("div", txt({ fontFamily: "Figtree", fontWeight: 700, fontSize: 22, letterSpacing: 5, paddingLeft: 5, color: TP.gold, marginTop: 4, height: 26 }), s.label),
      ]),
    );
    out.push(await png(h("div", txt({ width: STATS.w, height: STATS.h, alignItems: "flex-end" }), cells), STATS.w, STATS.h));
  }
  return out;
}

export function writeFile(dir: string, name: string, buf: Buffer): string {
  mkdirSync(dir, { recursive: true });
  const p = join(dir, name);
  writeFileSync(p, buf);
  return p;
}
