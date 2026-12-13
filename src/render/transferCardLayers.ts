// Picture layers of the transfer card Reel for @transferpacks (see transferCard.ts for the animation; the pack, card back and headline
// plate are in transferCardPack.ts). The card is the page owner's artwork (brand/transferpacks/card-front.jpeg); the live parts (cutout,
// name, position and flag, club crests and names, stats, stage chip and meter) are drawn ONCE as transparent PNGs (satori + resvg for text,
// resvg for shapes, sharp for the cutout) or as short PNG sequences (counter, swap glow, shimmer, stage effects) and laid into the slots of
// the artwork, so ffmpeg only has to move and fade pictures. Stage effects stay around and behind the card, never over the frame lines.
// Club crests are the real ones when found (clubCrest.ts), else the original shield.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { Resvg } from "@resvg/resvg-js";
import satori from "satori";
import sharp from "sharp";
import { REPO_ROOT } from "../config.js";
import { fonts, h, type Brand, type El } from "./card.js";
import { DEAL_STAGES, STAGE_THEMES, stageIndex, type DealStage, type StageTheme } from "./dealStage.js";
import { BADGE, badgeSvg, clubBadge } from "./clubBadge.js";
import { LOGO_DIR, TP } from "./transferPacksBrand.js";

export const W = 1080;
export const H = 1920;
/** Instagram keeps these areas for its own UI. */
export const SAFE = { top: 220, bottom: 420, right: 150 };

/**
 * Layout of the card. The card is the user's artwork (brand/transferpacks/card-front.jpeg) at its native 864x1152, centred on the
 * frame; every live part is laid into a slot of that artwork. SLOT holds the slots in card coordinates (card top-left = 0,0), measured
 * from the artwork's frame lines (see the measurements in notes.txt / debug-grid.png).
 */
export const CARD = { x: 108, y: 224, w: 864, h: 1152 };
export const GLOW_PAD = 90;
/** Corner radius of the card silhouette (the artwork is a full-bleed rectangle; its outer frame line is 37 px in). */
export const CORNER = 26;
export const AXIS = CARD.w / 2;
export const SLOT = {
  /** Photo window: the dark area inside the four corner brackets (frame lines at x 101-104 / 760-762, y 211-214 / 708-711). */
  window: { x: 105, y: 215, w: 655, h: 493 },
  /** The only place the cutout may leave the window: above its top edge, right of the emblem (which ends at x 480 there). */
  breakout: { x: 484, y: 172, w: 236, h: 43 },
  /** Stage chip: top-left of the window, right of the corner bracket. */
  chip: { cx: 275, cy: 282 },
  /** Name plate (outline y 737-740 / 795-798, x 180-684): safe text box and its vertical centre. */
  name: { x: 205, w: 454, cy: 767.5 },
  /** Sub plate (outline x 290-293 / 570-573, y 814-816 / 850-852): position and flag, centred on cx. */
  sub: { cx: 431.5, cy: 833 },
  flagGap: 12,
  /** Hexagon slot (outline x 315-318 / 383-386, y 877-881 / 956-960) and shield slot (x 478-481 / 544-548, same y): crest box and centre. */
  from: { cx: 350.5, cy: 918.5, dy: 0, crest: { w: 54, h: 65 } },
  to: { cx: 512.5, cy: 918.5, dy: -4, crest: { w: 50, h: 60 } },
  /** Text areas on the two side plates (y 902-944); `x + w` is the edge next to the slot. */
  fromText: { x: 135, w: 168, cy: 923 },
  toText: { x: 558, w: 170, cy: 923 },
  /** The two-arrow glyph (pixels x 406-457, y 895-941). */
  swap: { cx: 431.5, cy: 918 },
  /** Hexagonal plate at the bottom (outline x 306-309 / 554-557, y 986-988 / 1043-1045): the 5-cell meter fits its straight middle part. */
  meter: { x: 330, y: 1006, w: 204 },
  /** Stats row: bottom of the photo window, between the lower corner brackets. */
  stats: { x: 152, y: 612, w: 560, h: 96, colW: 118 },
};

export interface Layer {
  path: string;
  x: number;
  y: number;
  w: number;
  h: number;
}
export type Drawn = Omit<Layer, "path"> & { buf: Buffer };

export interface CardContent {
  /** "Rafael Leão" */
  name: string;
  /** Words of the name set big in the stage colour; default the last word. */
  surname?: string;
  position: string;
  nationality?: string;
  /** flag-icons name of the nationality ("pt", "gb-eng"). */
  countryCode?: string;
  /** FROM = the player's current club (Wikipedia/Wikidata). `crestPath`: crest PNG from clubCrest.ts, else the shield badge is drawn. */
  from: { name: string; crestPath?: string };
  to: { name: string; crestPath?: string };
  /** Deal stage: colours, effects, stamp and heat meter follow it. */
  stage: DealStage;
  stats: { value: number; label: string }[];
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

// --- the card: the user's artwork (brand/transferpacks/card-front.jpeg, native 864x1152) with the live parts laid into its slots -------

/** Rounded-rectangle path at offset (ox, oy). */
export const roundRect = (w: number, hh: number, r: number, ox = 0, oy = 0) =>
  `M${ox + r},${oy} H${ox + w - r} Q${ox + w},${oy} ${ox + w},${oy + r} V${oy + hh - r} Q${ox + w},${oy + hh} ${ox + w - r},${oy + hh} H${ox + r} Q${ox},${oy + hh} ${ox},${oy + hh - r} V${oy + r} Q${ox},${oy} ${ox + r},${oy} Z`;
export const OUTER = roundRect(CARD.w, CARD.h, CORNER);

const FRONT_ART = resolve(LOGO_DIR, "card-front.jpeg");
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
 * The card front: the artwork as it is, plus a subtle stage tint inside the photo window only (the frame lines are not touched), the
 * stage glow and shadow around it.
 */
export async function cardLayer(theme: StageTheme): Promise<Drawn> {
  const W0 = SLOT.window;
  const tint = `<defs>
    <radialGradient id="t1" cx="${W0.x + W0.w * 0.62}" cy="${W0.y + W0.h * 0.3}" r="${W0.w * 0.75}" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="${theme.main}" stop-opacity="0.26"/><stop offset="0.6" stop-color="${theme.main}" stop-opacity="0.08"/><stop offset="1" stop-color="${theme.main}" stop-opacity="0"/></radialGradient>
    <linearGradient id="t2" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${theme.main}" stop-opacity="0"/><stop offset="1" stop-color="${theme.main}" stop-opacity="0.16"/></linearGradient></defs>
    <rect x="${W0.x}" y="${W0.y}" width="${W0.w}" height="${W0.h}" fill="url(#t1)"/><rect x="${W0.x}" y="${W0.y + W0.h * 0.55}" width="${W0.w}" height="${W0.h * 0.45}" fill="url(#t2)"/>`;
  return artCard(FRONT_ART, theme.main, tint);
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
 *  packed: gold sparkles all around.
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

// --- stage chip and heat meter ----------------------------------------------------------------------------------------

export const STAMP = { w: 200, h: 170 };
const STAMP_SCALE = 0.82;

/** The stage chip in the top-left of the photo window: inked plate for COLD/WARM/HOT, gold seal for SEALED, gold plate for PACKED. */
export function stampLayer(theme: StageTheme): Drawn {
  const cx = STAMP.w / 2;
  const cy = STAMP.h / 2;
  let body: string;
  if (theme.stage === "sealed") {
    const bumps = Array.from({ length: 28 }, (_v, i) => {
      const a = (i / 28) * TAU;
      return `<circle cx="${cx + Math.cos(a) * 62}" cy="${cy + Math.sin(a) * 62}" r="7" fill="url(#gold)"/>`;
    }).join("");
    body = `<g filter="url(#drop)">${bumps}<circle cx="${cx}" cy="${cy}" r="62" fill="url(#gold)"/>
      <circle cx="${cx}" cy="${cy}" r="50" fill="none" stroke="#5A4510" stroke-width="2.5"/><circle cx="${cx}" cy="${cy}" r="45" fill="none" stroke="#5A4510" stroke-width="1.2"/>
      <text x="${cx}" y="${cy + 14}" text-anchor="middle" font-family="Bebas Neue" font-size="42" letter-spacing="2" fill="#2A1B05">SEALED</text>
      ${star(cx, cy - 27, 8, "#2A1B05", 0.9)}${star(cx, cy + 32, 6, "#2A1B05", 0.8)}</g>`;
  } else if (theme.stage === "packed") {
    body = `<g filter="url(#drop)"><rect x="${cx - 74}" y="${cy - 42}" width="148" height="84" rx="9" fill="url(#gold)"/>
      <rect x="${cx - 67}" y="${cy - 35}" width="134" height="70" rx="5" fill="none" stroke="#5A4510" stroke-width="2"/>
      <text x="${cx}" y="${cy + 18}" text-anchor="middle" font-family="Bebas Neue" font-size="50" letter-spacing="2" fill="#1B1405">PACKED</text>
      ${star(cx - 80, cy - 46, 13, "#FFF7D6", 1)}${star(cx + 82, cy - 34, 9, "#FFF7D6", 0.95)}${star(cx + 76, cy + 48, 14, "#FFF7D6", 1)}${star(cx - 74, cy + 40, 8, "#FFF7D6", 0.9)}</g>`;
  } else {
    body = `<g filter="url(#drop)"><rect x="${cx - 74}" y="${cy - 42}" width="148" height="84" rx="9" fill="#0A0A0A" fill-opacity="0.82" stroke="${theme.main}" stroke-width="5"/>
      <rect x="${cx - 66}" y="${cy - 34}" width="132" height="68" rx="5" fill="none" stroke="${theme.main}" stroke-width="1.8" opacity="0.75"/>
      <text x="${cx}" y="${cy + 25}" text-anchor="middle" font-family="Bebas Neue" font-size="72" letter-spacing="5" fill="${theme.main}">${theme.label}</text></g>`;
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${STAMP.w}" height="${STAMP.h}" viewBox="0 0 ${STAMP.w} ${STAMP.h}">
  <defs><linearGradient id="gold" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${TP.goldLight}"/><stop offset="0.45" stop-color="${TP.gold}"/><stop offset="1" stop-color="#B07A10"/></linearGradient>
  <filter id="drop" x="-30%" y="-30%" width="160%" height="170%"><feDropShadow dx="0" dy="6" stdDeviation="6" flood-color="#000" flood-opacity="0.65"/></filter></defs><g transform="translate(${cx},${cy}) scale(${STAMP_SCALE}) translate(${-cx},${-cy})">${body}</g></svg>`;
  return { buf: svgPng(svg), x: CARD.x + SLOT.chip.cx - STAMP.w / 2, y: CARD.y + SLOT.chip.cy - STAMP.h / 2, w: STAMP.w, h: STAMP.h };
}

const SEG = { w: 36, h: 20, gap: 6, skew: 6 };
const segX = (i: number) => i * (SEG.w + SEG.gap);

/** Heat meter inside the hexagonal plate at the bottom of the card: 5 cells COLD..PACKED. `base` has all cells dim; `lit[i]` is cell i lit (with glow). */
export function meterLayers(): { base: Drawn; lit: Drawn[] } {
  const M0 = SLOT.meter;
  const seg = (i: number, lit: boolean, ox: number, oy: number) => {
    const t = STAGE_THEMES[DEAL_STAGES[i]];
    const x = ox + segX(i);
    const pts = `${x + SEG.skew},${oy} ${x + SEG.w},${oy} ${x + SEG.w - SEG.skew},${oy + SEG.h} ${x},${oy + SEG.h}`;
    if (lit) return `<polygon points="${pts}" fill="${t.main}" filter="url(#mg)" opacity="0.9"/><polygon points="${pts}" fill="url(#lg${i})"/><rect x="${x + SEG.skew + 2}" y="${oy + 2}" width="${SEG.w - 2 * SEG.skew - 4}" height="2" rx="1" fill="#fff" opacity="0.55"/>`;
    return `<polygon points="${pts}" fill="${t.main}" fill-opacity="0.14" stroke="${t.main}" stroke-opacity="0.5" stroke-width="1.5"/>`;
  };
  const defs = `<defs><filter id="mg" x="-40%" y="-120%" width="180%" height="340%"><feGaussianBlur stdDeviation="6"/></filter>${DEAL_STAGES.map((s, i) => `<linearGradient id="lg${i}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${STAGE_THEMES[s].light}"/><stop offset="1" stop-color="${STAGE_THEMES[s].main}"/></linearGradient>`).join("")}</defs>`;
  const x = CARD.x + M0.x;
  const y = CARD.y + M0.y;
  const base = svgPng(`<svg xmlns="http://www.w3.org/2000/svg" width="${M0.w}" height="${SEG.h}">${defs}${DEAL_STAGES.map((_s, i) => seg(i, false, 0, 0)).join("")}</svg>`);
  const PAD = 16;
  const lit = DEAL_STAGES.map((_s, i) => ({
    buf: svgPng(`<svg xmlns="http://www.w3.org/2000/svg" width="${SEG.w + 2 * PAD}" height="${SEG.h + 2 * PAD}">${defs}${seg(i, true, PAD - segX(i), PAD)}</svg>`),
    x: x + segX(i) - PAD,
    y: y - PAD,
    w: SEG.w + 2 * PAD,
    h: SEG.h + 2 * PAD,
  }));
  return { base: { buf: base, x, y, w: M0.w, h: SEG.h }, lit };
}

/** Which steps are lit in the final state: the active one, or all five at PACKED (meter full). */
export const litSteps = (stage: DealStage): number[] => (stage === "packed" ? [0, 1, 2, 3, 4] : [stageIndex(stage)]);

// --- cutout -----------------------------------------------------------------------------------------------------------

/**
 * Where the cutout stands in the photo window (card coordinates): head top `top` (a little above the window top, to the right of the
 * emblem), the figure fades out by `fadeEnd` (above the stats row), centre `cx`, never wider than `maxW`.
 */
export const CUTOUT = { top: 206, fadeEnd: 650, cx: 566, maxW: 600 };

/**
 * Player cutout for the card: head and shoulders (the kit crest and sponsor are faded out below the collar), a stage-coloured rim
 * light on the edges facing the light, a pale rim on the other side and a soft glow behind. It is clipped to the photo window, except
 * for a small area above the window top to the right of the emblem (the head may break out there but never covers the emblem).
 */
export async function cutoutLayer(cutoutPath: string, theme: StageTheme): Promise<Drawn> {
  const meta = await sharp(cutoutPath).metadata();
  const cropH = Math.round(meta.height! * 0.55);
  const cw = Math.min(CUTOUT.maxW, Math.round(((CUTOUT.fadeEnd - CUTOUT.top) * meta.width!) / cropH));
  const ch = Math.round((cropH * cw) / meta.width!);
  const raw = await sharp(cutoutPath).extract({ left: 0, top: 0, width: meta.width!, height: cropH }).resize(cw, ch, { kernel: "lanczos3" }).ensureAlpha().raw().toBuffer();
  const px = cw * ch;
  const A = new Float32Array(px);
  for (let i = 0; i < px; i++) A[i] = raw[i * 4 + 3] / 255;
  const at = (x: number, y: number) => (x < 0 || y < 0 || x >= cw || y >= ch ? 0 : A[y * cw + x]);

  const c = theme.main;
  const [lr, lg, lb] = [parseInt(c.slice(1, 3), 16), parseInt(c.slice(3, 5), 16), parseInt(c.slice(5, 7), 16)];
  const rim = Buffer.alloc(px * 4);
  for (let y = 0; y < ch; y++) {
    for (let x = 0; x < cw; x++) {
      const a = A[y * cw + x];
      if (a <= 0.01) continue;
      const lit = Math.max(0, a - at(x + 8, y + 6));
      const back = Math.max(0, a - at(x - 6, y - 3));
      const i = (y * cw + x) * 4;
      const la = Math.min(1, lit * 1.05);
      const ba = Math.min(1, back * 0.5);
      const al = la + ba * (1 - la);
      if (al <= 0) continue;
      rim[i] = Math.round((lr * la + 235 * ba * (1 - la)) / al);
      rim[i + 1] = Math.round((lg * la + 235 * ba * (1 - la)) / al);
      rim[i + 2] = Math.round((lb * la + 240 * ba * (1 - la)) / al);
      rim[i + 3] = Math.round(al * 255);
    }
  }
  const rimSoft = await sharp(rim, { raw: { width: cw, height: ch, channels: 4 } }).blur(1.4).raw().toBuffer();
  const body = await sharp(raw, { raw: { width: cw, height: ch, channels: 4 } }).linear(1.07, -4).modulate({ saturation: 1.05 }).png().toBuffer();
  const lit = await sharp(body)
    .composite([{ input: await sharp(rimSoft, { raw: { width: cw, height: ch, channels: 4 } }).png().toBuffer(), blend: "over" }])
    .raw()
    .toBuffer();
  for (let y = 0; y < ch; y++) {
    const fy = y < ch * 0.5 ? 1 : Math.pow(Math.max(0, 1 - (y - ch * 0.5) / (ch * 0.5)), 1.4);
    for (let x = 0; x < cw; x++) {
      const e = Math.min(x, cw - 1 - x) / (cw * 0.1);
      const fx = e >= 1 ? 1 : Math.sin((Math.max(e, 0) * Math.PI) / 2);
      const i = (y * cw + x) * 4 + 3;
      lit[i] = Math.round(lit[i] * fy * fx);
    }
  }
  const PADG = 70;
  const fig = await sharp(lit, { raw: { width: cw, height: ch, channels: 4 } }).png().toBuffer();
  const alpha = await sharp(lit, { raw: { width: cw, height: ch, channels: 4 } }).extractChannel(3).toBuffer();
  const glow = await sharp({ create: { width: cw, height: ch, channels: 3, background: c } })
    .joinChannel(alpha, { raw: { width: cw, height: ch, channels: 1 } })
    .extend({ top: PADG, bottom: PADG, left: PADG, right: PADG, background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .blur(26)
    .linear([1, 1, 1, 0.5], [0, 0, 0, 0])
    .png()
    .toBuffer();
  const free = await sharp(glow).composite([{ input: fig, left: PADG, top: PADG }]).png().toBuffer();
  // layer origin in card coordinates; the figure is kept inside the window's right edge
  const left = Math.round(Math.min(CUTOUT.cx - cw / 2, SLOT.window.x + SLOT.window.w - 6 - cw / 2.2) - PADG);
  const top = CUTOUT.top - PADG;
  const lw = cw + 2 * PADG;
  const lh = ch + 2 * PADG;
  const Wn = SLOT.window;
  const brk = SLOT.breakout;
  const clip = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${lw}" height="${lh}"><defs><filter id="b" x="-5%" y="-5%" width="110%" height="110%"><feGaussianBlur stdDeviation="5"/></filter></defs>
    <g filter="url(#b)" fill="#fff"><rect x="${Wn.x + 7 - left}" y="${Wn.y + 2 - top}" width="${Wn.w - 14}" height="${Wn.h - 8}"/><rect x="${brk.x - left}" y="${brk.y - top}" width="${brk.w}" height="${brk.h + 8}"/></g></svg>`);
  const buf = await sharp(free).composite([{ input: await sharp(clip).png().toBuffer(), blend: "dest-in" }]).png().toBuffer();
  return { buf, x: CARD.x + left, y: CARD.y + top, w: lw, h: lh };
}

// --- text in the plates -----------------------------------------------------------------------------------------------

const dataUri = (b: Buffer) => `data:image/png;base64,${b.toString("base64")}`;

const capCache = new Map<string, { top: number; bottom: number }>();
/** Where the capitals sit inside a line box of height `size` (line-height 1): measured by rendering an "H". */
async function capBox(family: string, weight: number, size: number): Promise<{ top: number; bottom: number }> {
  const key = `${family}/${weight}/${size}`;
  const hit = capCache.get(key);
  if (hit) return hit;
  const hh = Math.ceil(size * 1.6);
  const buf = await png(h("div", txt({ width: size * 2, height: hh, fontFamily: family, fontWeight: weight, fontSize: size, lineHeight: 1, color: "#fff" }), "H"), size * 2, hh);
  const { info } = await sharp(buf).trim({ threshold: 40 }).toBuffer({ resolveWithObject: true });
  const top = Math.abs(info.trimOffsetTop ?? 0);
  const v = { top, bottom: top + info.height };
  capCache.set(key, v);
  return v;
}

/**
 * One line of text placed in a plate: `box` is the plate's text area (x, width), `cy` the vertical centre the CAPITALS are centred on
 * (card coordinates), `align` the anchor inside the box.
 */
async function plateText(opts: { children: unknown; family: string; weight?: number; size: number; box: { x: number; w: number }; cy: number; align: "center" | "left" | "right"; style?: Record<string, string | number> }): Promise<Drawn> {
  const { family, size, box, align } = opts;
  const weight = opts.weight ?? 400;
  const cap = await capBox(family, weight, size);
  const hh = Math.ceil(size * 1.6);
  const justify = align === "center" ? "center" : align === "left" ? "flex-start" : "flex-end";
  const tree = h("div", txt({ width: box.w, height: hh, alignItems: "flex-start", justifyContent: justify, fontFamily: family, fontWeight: weight, fontSize: size, lineHeight: 1, ...(opts.style ?? {}) }), opts.children as never);
  return { buf: await png(tree, box.w, hh), x: CARD.x + box.x, y: Math.round(CARD.y + opts.cy - (cap.top + cap.bottom) / 2), w: box.w, h: hh };
}

/** Full name on the name plate: given name smaller in white, surname big in the stage colour, one line, shrunk to fit the plate. */
export async function nameLayer(c: CardContent, theme: StageTheme): Promise<Drawn> {
  const words = c.name.toUpperCase().split(/\s+/);
  const sur = (c.surname ?? words[words.length - 1]).toUpperCase();
  const first = words.filter((x) => !sur.split(/\s+/).includes(x)).join(" ");
  const N = SLOT.name;
  const ls = 3;
  const gap = 16;
  let size = 50;
  const est = (s: number) => {
    const sf = Math.round(s * 0.62);
    return sur.length * (BEBAS_EM * s + ls) + (first ? first.length * (BEBAS_EM * sf + ls + 3) + gap : 0);
  };
  while (size > 26 && est(size) > N.w) size -= 2;
  const small = Math.round(size * 0.62);
  const kids = [
    ...(first ? [h("div", txt({ fontSize: small, letterSpacing: ls + 3, color: "#FFFFFF", marginRight: gap }), first)] : []),
    h("div", txt({ fontSize: size, letterSpacing: ls, color: theme.text }), sur),
  ];
  return plateText({ children: kids, family: "Bebas Neue", size, box: { x: N.x, w: N.w }, cy: N.cy, align: "center", style: { alignItems: "baseline", paddingLeft: ls } });
}

/** Position (gold, letter-spaced) on the sub plate, left of the flag; the pair is centred on the plate axis. */
export async function positionLayer(c: CardContent): Promise<Drawn> {
  const S = SLOT.sub;
  const size = 25;
  const text = c.position.toUpperCase();
  const tw = text.length * (size * 0.62 + 5);
  const right = S.cx - (tw + SLOT.flagGap + FLAG.w) / 2 + tw + 6; // right edge of the text (+4: the trailing letter-spacing)
  return plateText({ children: text, family: "Figtree", weight: 700, size, box: { x: right - 120, w: 120 }, cy: S.cy, align: "right", style: { letterSpacing: 5, color: TP.gold } });
}

const FLAG_DIR = resolve(REPO_ROOT, "node_modules/flag-icons/flags/4x3");
export const FLAG = { w: 38, h: 28 };

/** National flag (flag-icons, MIT, rendered from SVG) with a thin gold border, right of the position on the sub plate. Falls back to a code pill. */
export async function flagLayer(code: string | undefined, nationality: string | undefined, position: string): Promise<Drawn> {
  const S = SLOT.sub;
  const size = 25;
  const tw = position.length * (size * 0.62 + 5);
  const x0 = S.cx - (tw + SLOT.flagGap + FLAG.w) / 2 + tw + SLOT.flagGap;
  const file = code ? join(FLAG_DIR, `${code}.svg`) : "";
  const pos = { x: Math.round(CARD.x + x0), y: Math.round(CARD.y + S.cy - FLAG.h / 2), w: FLAG.w, h: FLAG.h };
  if (!file || !existsSync(file)) {
    const t = (nationality ?? "---").slice(0, 3).toUpperCase();
    const buf = await png(h("div", txt({ width: FLAG.w, height: FLAG.h, alignItems: "center", justifyContent: "center", border: `2px solid ${TP.gold}`, borderRadius: 4, fontFamily: "Bebas Neue", fontSize: 22, letterSpacing: 2, color: "#fff", backgroundColor: "#1a1a1a" }), t), FLAG.w, FLAG.h);
    return { buf, ...pos };
  }
  const K = 3;
  const flag = await sharp(readFileSync(file), { density: 300 }).resize(FLAG.w * K, FLAG.h * K, { fit: "fill" }).png().toBuffer();
  const rr = (extra: string) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${FLAG.w * K}" height="${FLAG.h * K}">${extra}</svg>`);
  const rounded = await sharp(flag).composite([{ input: rr(`<rect width="${FLAG.w * K}" height="${FLAG.h * K}" rx="${4 * K}" fill="#fff"/>`), blend: "dest-in" }]).png().toBuffer();
  const trim = rr(`<defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity="0.3"/><stop offset="0.5" stop-color="#fff" stop-opacity="0"/></linearGradient></defs><rect width="${FLAG.w * K}" height="${FLAG.h * K}" rx="${4 * K}" fill="url(#g)"/><rect x="${K}" y="${K}" width="${(FLAG.w - 2) * K}" height="${(FLAG.h - 2) * K}" rx="${3 * K}" fill="none" stroke="${TP.gold}" stroke-width="${2 * K}"/>`);
  const big = await sharp(rounded).composite([{ input: trim }]).png().toBuffer();
  const buf = await sharp(big).resize(FLAG.w, FLAG.h, { kernel: "lanczos3" }).png().toBuffer();
  return { buf, ...pos };
}

/**
 * FROM or TO: the club crest inside its slot (hexagon for FROM, shield for TO) and the club name on the plate beside it (right-aligned
 * next to the hexagon on the left, left-aligned next to the shield on the right). One layer per side.
 */
export async function clubCellLayer(club: string, side: "left" | "right", crest?: Buffer): Promise<Drawn> {
  const slot = side === "left" ? SLOT.from : SLOT.to;
  const T = side === "left" ? SLOT.fromText : SLOT.toText;
  const { w: bw, h: bh } = slot.crest;
  const art = crest ?? svgPng(`<svg xmlns="http://www.w3.org/2000/svg" width="${bw}" height="${bh}" viewBox="0 0 ${BADGE.w} ${BADGE.h}">${badgeSvg(clubBadge(club), side)}</svg>`);
  const name = club.toUpperCase();
  const ls = 2;
  let size = 36;
  while (size > 18 && name.length * (BEBAS_EM * size + ls) > T.w) size -= 1;
  const left = Math.min(T.x, slot.cx - bw / 2);
  const right = Math.max(T.x + T.w, slot.cx + bw / 2);
  const lw = Math.ceil(right - left);
  const lh = 92;
  const top = Math.round(slot.cy - lh / 2);
  const cap = await capBox("Bebas Neue", 400, size);
  const textY = T.cy - top - (cap.top + cap.bottom) / 2;
  const nameTree = h("div", txt({ width: T.w, height: Math.ceil(size * 1.6), justifyContent: side === "left" ? "flex-end" : "flex-start", fontFamily: "Bebas Neue", fontSize: size, lineHeight: 1, letterSpacing: ls, paddingLeft: side === "left" ? 0 : 0, color: "#FFFFFF", textShadow: "0 3px 14px rgba(0,0,0,0.7)" }), name);
  const nameBuf = await png(nameTree, T.w, Math.ceil(size * 1.6));
  const buf = await sharp({ create: { width: lw, height: lh, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite([
      { input: nameBuf, left: Math.round(T.x - left), top: Math.round(textY) },
      { input: art, left: Math.round(slot.cx - bw / 2 - left), top: Math.round(slot.cy + slot.dy - bh / 2 - top) },
    ])
    .png()
    .toBuffer();
  return { buf, x: CARD.x + Math.round(left), y: CARD.y + top, w: lw, h: lh };
}

// --- the swap glyph in the artwork, lit up ----------------------------------------------------------------------------

/** The two-arrow glyph between the FROM and TO slots (part of the artwork); the animation runs over it, so its canvas is the glyph's box plus a glow margin. */
export const ARROW = { w: 92, h: 90, frames: 24, cx: CARD.x + SLOT.swap.cx, y: Math.round(CARD.y + SLOT.swap.cy - 45) };

/**
 * A cyan light running left to right over the glyph: its own pixels are lifted out of the artwork (luminance -> alpha), tinted cyan and
 * brightened where the wave is, with a soft glow. Pixel-exact on the artwork, nothing new is drawn on the card.
 */
export async function arrowFrames(): Promise<Buffer[]> {
  const gx = Math.round(SLOT.swap.cx - ARROW.w / 2);
  const gy = Math.round(SLOT.swap.cy - ARROW.h / 2);
  const { data } = await sharp(FRONT_ART).extract({ left: gx, top: gy, width: ARROW.w, height: ARROW.h }).greyscale().raw().toBuffer({ resolveWithObject: true });
  const bgL = 48;
  const g = new Float32Array(ARROW.w * ARROW.h);
  for (let i = 0; i < g.length; i++) {
    // glyph pixels: lifted well above the plate grey; the hexagon / shield outlines at the box edges are masked out
    const x = i % ARROW.w;
    const inBox = Math.abs(x - ARROW.w / 2) <= 28 && Math.abs(((i / ARROW.w) | 0) - ARROW.h / 2) <= 26;
    g[i] = inBox ? Math.min(1, Math.max(0, (data[i] - (bgL + 12)) / 70)) : 0;
  }
  const out: Buffer[] = [];
  const [cr, cg, cb] = [24, 240, 240];
  for (let k = 0; k < ARROW.frames; k++) {
    const ph = k / ARROW.frames;
    const sharpA = Buffer.alloc(ARROW.w * ARROW.h * 4);
    for (let y = 0; y < ARROW.h; y++)
      for (let x = 0; x < ARROW.w; x++) {
        const gl = g[y * ARROW.w + x];
        if (gl <= 0) continue;
        const u = (x - (ARROW.w / 2 - 28)) / 56; // 0..1 across the glyph
        const wave = Math.pow(0.5 + 0.5 * Math.cos(TAU * (ph - u * 0.45)), 2.4);
        const i = (y * ARROW.w + x) * 4;
        sharpA[i] = cr;
        sharpA[i + 1] = cg;
        sharpA[i + 2] = cb;
        sharpA[i + 3] = Math.round(255 * gl * (0.3 + 0.7 * wave));
      }
    const sharpPng = await sharp(sharpA, { raw: { width: ARROW.w, height: ARROW.h, channels: 4 } }).png().toBuffer();
    const glow = await sharp(sharpPng).blur(5).linear([1, 1, 1, 1.6], [0, 0, 0, 0]).png().toBuffer();
    out.push(await sharp(glow).composite([{ input: sharpPng }]).png().toBuffer());
  }
  return out;
}

// --- stats ------------------------------------------------------------------------------------------------------------

export const STATS = { x: CARD.x + SLOT.stats.x, y: CARD.y + SLOT.stats.y, w: SLOT.stats.w, h: SLOT.stats.h };

/**
 * Stats row at the bottom of the photo window (over a soft dark gradient so it reads over the figure): equal-width columns, numbers and
 * labels on shared baselines, numbers counting up with an ease-out. The last frame shows the final numbers.
 */
export async function statsFrames(stats: CardContent["stats"], frames: number): Promise<Buffer[]> {
  const S = SLOT.stats;
  const col = S.colW * (4 / Math.max(4, stats.length)) ;
  const rowW = col * stats.length;
  const numSize = 54;
  const scrim = svgPng(`<svg xmlns="http://www.w3.org/2000/svg" width="${S.w}" height="${S.h}"><defs><linearGradient id="v" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#05080B" stop-opacity="0"/><stop offset="0.55" stop-color="#05080B" stop-opacity="0.55"/><stop offset="1" stop-color="#05080B" stop-opacity="0.78"/></linearGradient><linearGradient id="hx" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset="0.12" stop-color="#fff"/><stop offset="0.88" stop-color="#fff"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient><mask id="m"><rect width="${S.w}" height="${S.h}" fill="url(#hx)"/></mask></defs><rect width="${S.w}" height="${S.h}" fill="url(#v)" mask="url(#m)"/></svg>`);
  // reserve each number's final ink width, so the digits never shift while counting
  const boxW = await Promise.all(stats.map(async (s) => (await inkWidth(await png(h("div", txt({ width: 400, height: numSize + 20, fontFamily: "Bebas Neue", fontSize: numSize, letterSpacing: 1, color: "#fff" }), String(s.value)), 400, numSize + 20))) + 6));
  const out: Buffer[] = [];
  for (let k = 0; k < frames; k++) {
    const p = ease3(frames === 1 ? 1 : k / (frames - 1));
    const cells = stats.map((s, i) =>
      h("div", txt({ width: col, flexDirection: "column", alignItems: "center", justifyContent: "flex-end" }), [
        h("div", txt({ width: boxW[i], justifyContent: "flex-end", fontFamily: "Bebas Neue", fontSize: numSize, lineHeight: 1, letterSpacing: 1, color: "#FFFFFF", height: numSize, textShadow: "0 3px 14px rgba(0,0,0,0.85)" }), String(Math.round(s.value * p))),
        h("div", txt({ fontFamily: "Figtree", fontWeight: 700, fontSize: 15, letterSpacing: 4, paddingLeft: 4, color: TP.gold, marginTop: 4, height: 19 }), s.label),
      ]),
    );
    const row = await png(h("div", txt({ width: S.w, height: S.h, alignItems: "flex-end", justifyContent: "center", paddingBottom: 14 }), h("div", txt({ width: rowW, alignItems: "flex-end" }), cells)), S.w, S.h);
    out.push(await sharp(scrim).composite([{ input: row }]).png().toBuffer());
  }
  return out;
}

export function writeFile(dir: string, name: string, buf: Buffer): string {
  mkdirSync(dir, { recursive: true });
  const p = join(dir, name);
  writeFileSync(p, buf);
  return p;
}
