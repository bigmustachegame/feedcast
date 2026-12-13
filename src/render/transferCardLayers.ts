// Picture layers of the transfer card Reel for @transferpacks (see transferCard.ts for the animation). Everything is drawn ONCE as a
// transparent PNG (satori + resvg for text, hand-written SVG through resvg for shapes, light and grain, sharp for the cutout) or as a
// short PNG sequence (counter, arrow, foil shimmer, stage effects), so ffmpeg only has to move and fade pictures. Original design: a
// collectible-style slab with two chamfered corners, an edge light and a foil sweep, coloured by the deal stage. No club crests, no league
// logos, no EA FC / FUT layout.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { Resvg } from "@resvg/resvg-js";
import satori from "satori";
import sharp from "sharp";
import { REPO_ROOT } from "../config.js";
import { fonts, h, type Brand, type El } from "./card.js";
import { DEAL_STAGES, STAGE_THEMES, stageIndex, type DealStage, type StageTheme } from "./dealStage.js";
import { BADGE, badgeSvg, clubBadge } from "./clubBadge.js";
import { TP } from "./transferPacksBrand.js";

export const W = 1080;
export const H = 1920;
/** Instagram keeps these areas for its own UI. */
export const SAFE = { top: 220, bottom: 420, right: 150 };

/**
 * Layout grid of the card, absolute pixels. One centre axis, an 8 px spacing unit, fixed margins:
 *   card 784 x 1056 centred on the frame (x 148..932, the right edge is where the right safe zone starts);
 *   gold frame 22 px; content margin M = 48 from the card edge, content width 688, centre axis at card x + 392;
 *   left column (stage chip, position, flag, club badge) centred on its own axis at card x + 122, items 16 px apart.
 */
export const CARD = { x: 148, y: 270, w: 784, h: 1056 };
export const GLOW_PAD = 90;
export const FR = 22;
export const M = 48;
export const AXIS = CARD.w / 2;
export const COL = { w: 148, axis: M + 74 };
export const CONTENT_W = CARD.w - 2 * M;
/** Notched, angled silhouette: big cuts top-left and bottom-right, small cuts on the other two corners, a notch on each side. */
export const SL = { tl: 60, tr: 24, br: 60, bl: 24, notchY: 656, notchD: 12 };

// Positions INSIDE the card (card-relative), top to bottom.
export const REL = {
  chipCy: 108,
  pillY: 190,
  flagY: 246,
  badgeY: 316,
  cutoutTop: -40,
  cutoutCx: AXIS + 44,
  nameBottom: 636,
  plateTop: 652,
  xferY: 668,
  dividerY: 838,
  statsY: 852,
  statsH: 110,
  meterY: 984,
};
/** Left/right axes of the FROM and TO cells (the arrow sits on the centre axis between them). */
export const XFER = { leftAxis: M + 132, rightAxis: CARD.w - M - 132, cell: 264 };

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
  /** FROM = the player's current club (Wikipedia/Wikidata). */
  from: { name: string };
  to: { name: string };
  /** Deal stage: colours, effects, stamp and heat meter follow it. */
  stage: DealStage;
  stats: { value: number; label: string }[];
  headline: string;
  summary: string;
  brand: Brand;
  /** Small "illustrative sample" mark in the top row (design samples only). */
  sampleMark?: boolean;
}

// --- helpers ----------------------------------------------------------------------------------------------------------

export async function png(tree: El, width: number, height: number): Promise<Buffer> {
  const svg = await satori(tree as never, { width, height, fonts: fonts() });
  return new Resvg(svg, { fitTo: { mode: "width", value: width } }).render().asPng();
}

const FONT_FILES = ["BebasNeue-Regular.ttf", "Figtree-Bold.ttf"].map((f) => resolve(REPO_ROOT, "assets/fonts", f));
/** SVG text uses the same two font files as the satori text. */
const svgPng = (svg: string) => new Resvg(svg, { font: { fontFiles: FONT_FILES, loadSystemFonts: false, defaultFontFamily: "Figtree" } }).render().asPng();

const BEBAS_EM = 0.43;
const TAU = Math.PI * 2;
const ease3 = (p: number) => 1 - Math.pow(1 - p, 3);
const txt = (extra: Record<string, string | number>) => ({ display: "flex", ...extra });

async function inkWidth(buf: Buffer): Promise<number> {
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

const cardPath = (w: number, hh: number, c = 84, r = 30) =>
  `M${r},0 H${w - c} L${w},${c} V${hh - r} Q${w},${hh} ${w - r},${hh} H${c} L0,${hh - c} V${r} Q0,0 ${r},0 Z`;

/** Four-point sparkle centred on (x, y). */
const star = (x: number, y: number, s: number, fill: string, o: number) =>
  `<path d="M${x},${y - s} Q${x},${y} ${x + s},${y} Q${x},${y} ${x},${y + s} Q${x},${y} ${x - s},${y} Q${x},${y} ${x},${y - s}Z" fill="${fill}" opacity="${o.toFixed(3)}"/>`;

/** TRANSFER white + PACKS gold: the text wordmark. */
export function wordmark(size: number, gold: string = TP.gold): El {
  return h("div", { display: "flex", alignItems: "center", fontFamily: "Bebas Neue", fontSize: size, lineHeight: 1, letterSpacing: Math.round(size * 0.1) }, [
    h("div", { display: "flex", color: "#FFFFFF" }, "TRANSFER"),
    h("div", { display: "flex", color: gold, marginLeft: Math.round(size * 0.1) }, "PACKS"),
  ]);
}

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

// --- the pack ---------------------------------------------------------------------------------------------------------

export const PACK = { canvasW: 760, canvasH: 1060, cx: 540, cy: 880, tearY: 330 };

/** A sealed black-and-gold foil pack, split along a jagged tear line into the torn-off top strip and the rest. */
export function packLayers(): { body: Drawn; strip: Drawn; aura: Drawn } {
  const { canvasW: cw, canvasH: ch, tearY } = PACK;
  const x0 = 120;
  const x1 = 640;
  const y0 = 130;
  const y1 = 930;
  const zig = (xa: number, xb: number, y: number, amp: number, step: number) => {
    const pts: string[] = [];
    for (let x = xa, k = 0; x <= xb; x += step, k++) pts.push(`${x},${y + (k % 2 ? amp : -amp)}`);
    return pts;
  };
  const top = zig(x0, x1, y0 + 14, 9, 26).join(" L");
  const bottom = zig(x0, x1, y1 - 14, 9, 26).reverse().join(" L");
  const shape = `M${top} L${x1},${y1 - 14} L${bottom} L${x0},${y0 + 14} Z`;
  const tear = zig(-10, cw + 10, tearY, 13, 22);
  const stripClip = `M-10,-10 L${cw + 10},-10 L${tear.slice().reverse().join(" L")} Z`;
  const bodyClip = `M-10,${ch + 10} L${cw + 10},${ch + 10} L${tear.slice().reverse().join(" L")} Z`;
  const card = cardPath(170, 232, 40, 12);
  const art = `
    <path d="${shape}" fill="url(#pb)"/>
    <g clip-path="url(#pclip)">
      <polygon points="120,500 400,130 470,130 120,590" fill="${TP.goldLight}" opacity="0.10"/>
      <polygon points="300,930 640,470 640,560 380,930" fill="${TP.goldLight}" opacity="0.12"/>
      <polygon points="520,130 640,130 640,250 440,130" fill="${TP.gold}" opacity="0.16"/>
    </g>
    <path d="${shape}" fill="none" stroke="url(#pg)" stroke-width="6"/>
    <path d="M${x0 + 18},${y0 + 40} H${x1 - 18} V${y1 - 40} H${x0 + 18} Z" fill="none" stroke="${TP.gold}" stroke-width="1.5" opacity="0.5"/>
    <text x="380" y="214" text-anchor="middle" font-family="Figtree" font-weight="700" font-size="22" letter-spacing="9" fill="${TP.gold}">TRANSFERS ONLY</text>
    <g transform="translate(295,404)">
      <path d="${card}" fill="#101010" stroke="url(#pg)" stroke-width="5"/>
      <circle cx="85" cy="92" r="34" fill="${TP.gold}" opacity="0.35"/>
      <path d="M26,214 Q30,140 85,138 Q140,140 144,214 Z" fill="${TP.gold}" opacity="0.35"/>
      ${star(142, 40, 14, TP.goldLight, 0.95)}
    </g>
    <text x="380" y="796" text-anchor="middle" font-family="Bebas Neue" font-size="86" letter-spacing="14" fill="#FFFFFF">TRANSFER</text>
    <text x="380" y="898" text-anchor="middle" font-family="Bebas Neue" font-size="134" letter-spacing="10" fill="url(#pg)">PACKS</text>`;
  const defs = `<defs>
    <linearGradient id="pb" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#1B1B1B"/><stop offset="0.5" stop-color="#0C0C0C"/><stop offset="1" stop-color="#040404"/></linearGradient>
    <linearGradient id="pg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${TP.goldLight}"/><stop offset="0.5" stop-color="${TP.gold}"/><stop offset="1" stop-color="${TP.goldDeep}"/></linearGradient>
    <clipPath id="pclip"><path d="${shape}"/></clipPath>
    <clipPath id="strip"><path d="${stripClip}"/></clipPath><clipPath id="body"><path d="${bodyClip}"/></clipPath>
    <filter id="g1" x="-30%" y="-20%" width="160%" height="140%"><feGaussianBlur stdDeviation="26"/></filter>
    <filter id="sh" x="-30%" y="-20%" width="160%" height="140%"><feGaussianBlur stdDeviation="22"/></filter>
  </defs>`;
  const glow = `<path d="${shape}" fill="none" stroke="${TP.gold}" stroke-width="16" opacity="0.75" filter="url(#g1)"/><path d="${shape}" fill="#000" opacity="0.7" filter="url(#sh)" transform="translate(0,30)"/>`;
  const wrap = (clip: string, withGlow: boolean) => `<svg xmlns="http://www.w3.org/2000/svg" width="${cw}" height="${ch}" viewBox="0 0 ${cw} ${ch}">${defs}<g clip-path="url(#${clip})">${withGlow ? glow : ""}${art}</g></svg>`;
  const pos = { x: PACK.cx - cw / 2, y: PACK.cy - ch / 2, w: cw, h: ch };
  const aura = svgPng(`<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="1200"><defs><radialGradient id="a" cx="500" cy="600" r="520" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="${TP.goldLight}" stop-opacity="0.55"/><stop offset="0.5" stop-color="${TP.gold}" stop-opacity="0.18"/><stop offset="1" stop-color="${TP.gold}" stop-opacity="0"/></radialGradient></defs><rect width="1000" height="1200" fill="url(#a)"/></svg>`);
  return {
    body: { ...pos, buf: svgPng(wrap("body", true)) },
    strip: { ...pos, buf: svgPng(wrap("strip", false)) },
    aura: { x: PACK.cx - 500, y: PACK.cy - 600, w: 1000, h: 1200, buf: aura },
  };
}

// --- the card ---------------------------------------------------------------------------------------------------------

type Slab = { tl: number; tr: number; br: number; bl: number; notchY: number; notchD: number };

/** Polygon of the notched slab at offset (ox, oy). */
function slab(w: number, hh: number, o: Slab, ox = 0, oy = 0): string {
  const n = o.notchD;
  const p: [number, number][] = [
    [0, o.tl], [o.tl, 0], [w - o.tr, 0], [w, o.tr],
    [w, o.notchY - n], [w - n, o.notchY], [w, o.notchY + n],
    [w, hh - o.br], [w - o.br, hh], [o.bl, hh], [0, hh - o.bl],
    [0, o.notchY + n], [n, o.notchY], [0, o.notchY - n],
  ];
  return `M${p.map(([x, y]) => `${x + ox},${y + oy}`).join(" L")} Z`;
}
const OUTER = slab(CARD.w, CARD.h, SL);
const INNER_SL: Slab = { tl: SL.tl - 13, tr: 11, br: SL.br - 13, bl: 11, notchY: SL.notchY - FR, notchD: 9 };
const INNER = slab(CARD.w - 2 * FR, CARD.h - 2 * FR, INNER_SL, FR, FR);

/** The empty card: metallic gold foil frame (bevel, brushed texture), stage-tinted body with a diamond lattice, shadow and stage glow. */
export function cardLayer(theme: StageTheme, statCols: number): Drawn {
  const { w, h: hh } = CARD;
  const cw = w + 2 * GLOW_PAD;
  const ch = hh + 2 * GLOW_PAD;
  const stage = theme.stage;
  const frost =
    stage === "cold"
      ? `<g clip-path="url(#inner)">
      <path d="${INNER}" fill="none" stroke="#fff" stroke-width="84" filter="url(#frost1)" opacity="0.8"/>
      <path d="${INNER}" fill="none" stroke="#fff" stroke-width="46" filter="url(#frost2)" opacity="0.75"/>
      <path d="${INNER}" fill="none" stroke="#EAF8FF" stroke-width="14" filter="url(#frost3)" opacity="0.55"/></g>`
      : "";
  const heat =
    stage === "warm" || stage === "hot"
      ? `<g clip-path="url(#inner)"><path d="${INNER}" fill="none" stroke="${theme.main}" stroke-width="64" opacity="${stage === "hot" ? 0.27 : 0.2}" filter="url(#gl)"/></g>`
      : "";
  const gold =
    stage === "sealed" || stage === "packed"
      ? `<g clip-path="url(#inner)"><path d="${INNER}" fill="none" stroke="${theme.light}" stroke-width="40" opacity="${stage === "packed" ? 0.2 : 0.12}" filter="url(#gl)"/></g>`
      : "";
  const colW = CONTENT_W / statCols;
  const dividers = Array.from({ length: statCols - 1 }, (_v, i) => `<rect x="${M + colW * (i + 1) - 1}" y="${REL.statsY + 6}" width="2" height="${REL.statsH - 12}" fill="${TP.gold}" opacity="0.28"/>`).join("");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${cw}" height="${ch}" viewBox="0 0 ${cw} ${ch}">
  <defs>
    <linearGradient id="gold" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#7A5C16"/><stop offset="0.14" stop-color="#F5D77A"/><stop offset="0.3" stop-color="#B8912C"/><stop offset="0.48" stop-color="#FFF1B8"/><stop offset="0.62" stop-color="#C79B2E"/><stop offset="0.8" stop-color="#F0CF6C"/><stop offset="1" stop-color="#6E5214"/></linearGradient>
    <linearGradient id="body" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${theme.body[0]}"/><stop offset="0.5" stop-color="${theme.body[1]}"/><stop offset="1" stop-color="${theme.body[2]}"/></linearGradient>
    <radialGradient id="spot" cx="${w * 0.55}" cy="${hh * 0.18}" r="${w * 0.7}" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="${theme.main}" stop-opacity="0.3"/><stop offset="0.6" stop-color="${theme.main}" stop-opacity="0.06"/><stop offset="1" stop-color="${theme.main}" stop-opacity="0"/></radialGradient>
    <linearGradient id="holo" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#00E5FF" stop-opacity="0.07"/><stop offset="0.3" stop-color="#B26BFF" stop-opacity="0.05"/><stop offset="0.55" stop-color="#FFD24A" stop-opacity="0.07"/><stop offset="0.8" stop-color="#4DFFB0" stop-opacity="0.05"/><stop offset="1" stop-color="#FF5FA8" stop-opacity="0.06"/></linearGradient>
    <linearGradient id="plate" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#050505" stop-opacity="0"/><stop offset="0.1" stop-color="#050505" stop-opacity="0.8"/><stop offset="1" stop-color="#050505" stop-opacity="0.94"/></linearGradient>
    <pattern id="lattice" width="40" height="40" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="40" height="1.6" fill="#fff" opacity="0.05"/><rect width="1.6" height="40" fill="#fff" opacity="0.05"/></pattern>
    <filter id="brush" x="0" y="0" width="100%" height="100%"><feTurbulence type="fractalNoise" baseFrequency="0.006 0.75" numOctaves="2" seed="2"/><feColorMatrix type="matrix" values="0 0 0 0 1  0 0 0 0 1  0 0 0 0 1  1.8 0 0 0 -0.78"/></filter>
    <filter id="sh" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="36"/></filter>
    <filter id="gl" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="14"/></filter>
    <filter id="frost1" x="-10%" y="-10%" width="120%" height="120%"><feGaussianBlur in="SourceGraphic" stdDeviation="12" result="b"/><feTurbulence type="fractalNoise" baseFrequency="0.05 0.07" numOctaves="4" seed="4" result="t"/><feColorMatrix in="t" type="matrix" values="0 0 0 0 0.86  0 0 0 0 0.96  0 0 0 0 1  2.6 0 0 0 -0.95" result="ice"/><feComposite in="ice" in2="b" operator="in"/></filter>
    <filter id="frost2" x="-10%" y="-10%" width="120%" height="120%"><feGaussianBlur in="SourceGraphic" stdDeviation="9" result="b"/><feTurbulence type="fractalNoise" baseFrequency="0.14" numOctaves="3" seed="9" result="t"/><feColorMatrix in="t" type="matrix" values="0 0 0 0 1  0 0 0 0 1  0 0 0 0 1  3 0 0 0 -1.35" result="ice"/><feComposite in="ice" in2="b" operator="in"/></filter>
    <filter id="frost3" x="-10%" y="-10%" width="120%" height="120%"><feGaussianBlur stdDeviation="5"/></filter>
    <clipPath id="outer"><path d="${OUTER}"/></clipPath>
    <clipPath id="inner"><path d="${INNER}"/></clipPath>
    <clipPath id="ring"><path clip-rule="evenodd" d="${OUTER} ${INNER}"/></clipPath>
  </defs>
  <g transform="translate(${GLOW_PAD},${GLOW_PAD})">
    <path d="${OUTER}" fill="#000" opacity="0.8" filter="url(#sh)" transform="translate(0,38)"/>
    <path d="${OUTER}" fill="none" stroke="${theme.main}" stroke-width="8" opacity="0.6" filter="url(#gl)" stroke-linejoin="round"/>
    <path d="${OUTER}" fill="url(#gold)" stroke-linejoin="round"/>
    <g clip-path="url(#ring)"><rect width="${w}" height="${hh}" filter="url(#brush)" opacity="0.32"/></g>
    <path d="${OUTER}" fill="none" stroke="#FFF6D2" stroke-width="2" opacity="0.85" stroke-linejoin="round"/>
    <path d="${INNER}" fill="url(#body)"/>
    <g clip-path="url(#inner)">
      <rect width="${w}" height="${hh}" fill="url(#spot)"/>
      <rect width="${w}" height="${hh}" fill="url(#lattice)"/>
      <rect width="${w}" height="${hh}" fill="url(#holo)"/>
      <rect x="0" y="${REL.plateTop}" width="${w}" height="${hh - REL.plateTop}" fill="url(#plate)"/>
      <rect x="${M}" y="${REL.plateTop}" width="${CONTENT_W}" height="2" fill="${TP.gold}" opacity="0.5"/>
      <rect x="${M}" y="${REL.dividerY}" width="${CONTENT_W}" height="2" fill="${TP.gold}" opacity="0.4"/>
      ${dividers}
    </g>
    ${heat}${frost}${gold}
    <path d="${INNER}" fill="none" stroke="#2A1F06" stroke-width="3.5" opacity="0.9" stroke-linejoin="round"/>
    <path d="${INNER}" fill="none" stroke="${theme.main}" stroke-width="2" opacity="0.85" stroke-linejoin="round" transform="translate(0,0)"/>
    <path d="${INNER}" fill="none" stroke="#FFE9A0" stroke-width="1.4" opacity="0.55" stroke-linejoin="round" transform="translate(1.6,1.6)"/>
  </g>
</svg>`;
  return { buf: svgPng(svg), x: CARD.x - GLOW_PAD, y: CARD.y - GLOW_PAD, w: cw, h: ch };
}

/** Holographic foil sweep: a skewed rainbow band crossing the card, clipped to the card shape. */
export function shimmerFrames(theme: StageTheme, frames: number): Buffer[] {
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
  <defs><linearGradient id="band" gradientUnits="userSpaceOnUse" x1="${cx - bw}" y1="0" x2="${cx + bw}" y2="0"><stop offset="0" stop-color="${theme.main}" stop-opacity="0"/><stop offset="0.18" stop-color="#00E5FF" stop-opacity="0.2"/><stop offset="0.34" stop-color="#C77DFF" stop-opacity="0.22"/><stop offset="0.5" stop-color="#fff" stop-opacity="0.6"/><stop offset="0.66" stop-color="#FFD24A" stop-opacity="0.26"/><stop offset="0.82" stop-color="#5BFFB8" stop-opacity="0.2"/><stop offset="1" stop-color="${theme.main}" stop-opacity="0"/></linearGradient><clipPath id="c"><path d="${OUTER}"/></clipPath></defs>
  <g clip-path="url(#c)"><polygon points="${pts(bw)}" fill="url(#band)"/><polygon points="${pts(16)}" fill="#fff" opacity="0.4"/></g></svg>`),
    );
  }
  return out;
}

/** Points along the card edge with outward normals (flames, sparkles), on the card layer's canvas. */
function edgePoints(step: number): { x: number; y: number; nx: number; ny: number }[] {
  const { w, h: hh } = CARD;
  const P = GLOW_PAD;
  const pts: { x: number; y: number; nx: number; ny: number }[] = [];
  for (let x = SL.bl + 24; x <= w - SL.br - 24; x += step) pts.push({ x: P + x, y: P + hh, nx: 0, ny: 1 });
  for (let y = SL.tl + 24; y <= hh - SL.bl - 24; y += step) pts.push({ x: P, y: P + y, nx: -1, ny: 0 });
  for (let y = SL.tr + 24; y <= hh - SL.br - 24; y += step) pts.push({ x: P + w, y: P + y, nx: 1, ny: 0 });
  for (let x = SL.tl + 24; x <= w - SL.tr - 24; x += step * 1.3) pts.push({ x: P + x, y: P, nx: 0, ny: -1 });
  return pts;
}

/**
 * Looping stage effects, same canvas as cardLayer, `frames` frames that loop seamlessly.
 *  cold: ice glints, warm: pulsing amber glow and embers, hot: flame tongues and heat glow, sealed: slow gold pulse and glints,
 *  packed: gold sparkles everywhere.
 */
export function stageFxFrames(theme: StageTheme, frames: number): Buffer[] {
  const { w, h: hh } = CARD;
  const cw = w + 2 * GLOW_PAD;
  const ch = hh + 2 * GLOW_PAD;
  const edge = edgePoints(46);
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
        const inward = 8 + r() * 44;
        const o = Math.max(0, Math.sin(ph + r() * TAU)) ** 2;
        parts.push(star(p.x - p.nx * inward + (r() - 0.5) * 20, p.y - p.ny * inward + (r() - 0.5) * 20, 6 + r() * 12, i % 3 ? theme.light : "#fff", o));
      }
    } else {
      const sealed = theme.stage === "sealed";
      parts.push(glowStroke(pulse(sealed ? 0.4 : 0.55, 0.18), sealed ? 10 : 14));
      const r = rng(sealed ? 31 : 41);
      const n = sealed ? 14 : 44;
      for (let i = 0; i < n; i++) {
        const onCard = !sealed && r() < 0.55;
        const p = edge[Math.floor(r() * edge.length)];
        const x = onCard ? GLOW_PAD + 60 + r() * (w - 120) : p.x + p.nx * r() * 36;
        const y = onCard ? GLOW_PAD + 60 + r() * (REL.plateTop + 80) : p.y + p.ny * r() * 36;
        const o = Math.max(0, Math.sin(ph + r() * TAU)) ** 3;
        parts.push(star(x, y, 7 + r() * (sealed ? 10 : 16), i % 2 ? theme.light : "#fff", o));
      }
    }
    out.push(svgPng(`<svg xmlns="http://www.w3.org/2000/svg" width="${cw}" height="${ch}" viewBox="0 0 ${cw} ${ch}"><defs><filter id="g" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="12"/></filter><filter id="s2" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="2.4"/></filter></defs>${parts.join("")}</svg>`));
  }
  return out;
}

// --- stage chip and heat meter ----------------------------------------------------------------------------------------

export const STAMP = { w: 200, h: 170 };

/** The big stage chip in the top-left slot (where a game card has its rating): inked plate for COLD/WARM/HOT, gold seal for SEALED, gold plate for PACKED. */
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
      <text x="${cx}" y="${cy + 14}" text-anchor="middle" font-family="Bebas Neue" font-size="42" letter-spacing="2" fill="#2A2008">SEALED</text>
      ${star(cx, cy - 27, 8, "#2A2008", 0.9)}${star(cx, cy + 32, 6, "#2A2008", 0.8)}</g>`;
  } else if (theme.stage === "packed") {
    body = `<g filter="url(#drop)"><rect x="${cx - 74}" y="${cy - 42}" width="148" height="84" rx="9" fill="url(#gold)"/>
      <rect x="${cx - 67}" y="${cy - 35}" width="134" height="70" rx="5" fill="none" stroke="#5A4510" stroke-width="2"/>
      <text x="${cx}" y="${cy + 18}" text-anchor="middle" font-family="Bebas Neue" font-size="50" letter-spacing="2" fill="#1B1405">PACKED</text>
      ${star(cx - 80, cy - 46, 13, "#FFF7D6", 1)}${star(cx + 82, cy - 34, 9, "#FFF7D6", 0.95)}${star(cx + 76, cy + 48, 14, "#FFF7D6", 1)}${star(cx - 74, cy + 40, 8, "#FFF7D6", 0.9)}</g>`;
  } else {
    body = `<g filter="url(#drop)"><rect x="${cx - 74}" y="${cy - 42}" width="148" height="84" rx="9" fill="#0A0A0A" fill-opacity="0.78" stroke="${theme.main}" stroke-width="5"/>
      <rect x="${cx - 66}" y="${cy - 34}" width="132" height="68" rx="5" fill="none" stroke="${theme.main}" stroke-width="1.8" opacity="0.75"/>
      <text x="${cx}" y="${cy + 25}" text-anchor="middle" font-family="Bebas Neue" font-size="72" letter-spacing="5" fill="${theme.main}">${theme.label}</text></g>`;
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${STAMP.w}" height="${STAMP.h}" viewBox="0 0 ${STAMP.w} ${STAMP.h}">
  <defs><linearGradient id="gold" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${TP.goldLight}"/><stop offset="0.45" stop-color="${TP.gold}"/><stop offset="1" stop-color="#A8832A"/></linearGradient>
  <filter id="drop" x="-30%" y="-30%" width="160%" height="170%"><feDropShadow dx="0" dy="6" stdDeviation="6" flood-color="#000" flood-opacity="0.65"/></filter></defs>${body}</svg>`;
  return { buf: svgPng(svg), x: CARD.x + COL.axis - STAMP.w / 2, y: CARD.y + REL.chipCy - STAMP.h / 2, w: STAMP.w, h: STAMP.h };
}

const METER_W = CONTENT_W;
const SEG_W = 130;
const SEG_H = 32;
const SEG_GAP = (METER_W - 5 * SEG_W) / 4;
const segX = (i: number) => Math.round(i * (SEG_W + SEG_GAP));

/** Heat meter along the card bottom: 5 steps COLD..PACKED. `base` has all steps dim; `lit[i]` is step i lit (with glow). */
export function meterLayers(): { base: Drawn; lit: Drawn[] } {
  const seg = (i: number, lit: boolean, ox: number, oy: number) => {
    const t = STAGE_THEMES[DEAL_STAGES[i]];
    const x = ox + segX(i);
    const pts = `${x + 11},${oy} ${x + SEG_W},${oy} ${x + SEG_W - 11},${oy + SEG_H} ${x},${oy + SEG_H}`;
    const label = `<text x="${x + SEG_W / 2}" y="${oy + 22}" text-anchor="middle" font-family="Figtree" font-weight="700" font-size="16" letter-spacing="3" fill="${lit ? "#0A0A0A" : t.main}" opacity="${lit ? 1 : 0.62}">${t.label}</text>`;
    if (lit) return `<polygon points="${pts}" fill="${t.main}" filter="url(#mg)" opacity="0.9"/><polygon points="${pts}" fill="url(#lg${i})"/>${label}`;
    return `<polygon points="${pts}" fill="${t.main}" fill-opacity="0.1" stroke="${t.main}" stroke-opacity="0.38" stroke-width="1.5"/>${label}`;
  };
  const defs = `<defs><filter id="mg" x="-40%" y="-120%" width="180%" height="340%"><feGaussianBlur stdDeviation="8"/></filter>${DEAL_STAGES.map((s, i) => `<linearGradient id="lg${i}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${STAGE_THEMES[s].light}"/><stop offset="1" stop-color="${STAGE_THEMES[s].main}"/></linearGradient>`).join("")}</defs>`;
  const y = CARD.y + REL.meterY;
  const x = CARD.x + M;
  const base = svgPng(`<svg xmlns="http://www.w3.org/2000/svg" width="${METER_W}" height="${SEG_H}">${defs}${DEAL_STAGES.map((_s, i) => seg(i, false, 0, 0)).join("")}</svg>`);
  const PAD = 22;
  const lit = DEAL_STAGES.map((_s, i) => ({
    buf: svgPng(`<svg xmlns="http://www.w3.org/2000/svg" width="${SEG_W + 2 * PAD}" height="${SEG_H + 2 * PAD}">${defs}${seg(i, true, PAD - segX(i), PAD)}</svg>`),
    x: x + segX(i) - PAD,
    y: y - PAD,
    w: SEG_W + 2 * PAD,
    h: SEG_H + 2 * PAD,
  }));
  return { base: { buf: base, x, y, w: METER_W, h: SEG_H }, lit };
}

/** Which steps are lit in the final state: the active one, or all five at PACKED (meter full). */
export const litSteps = (stage: DealStage): number[] => (stage === "packed" ? [0, 1, 2, 3, 4] : [stageIndex(stage)]);

// --- cutout -----------------------------------------------------------------------------------------------------------

export const CUTOUT_W = 640;

/**
 * Player cutout for the card: head and shoulders (the kit crest and sponsor are faded out below the collar), a stage-coloured rim
 * light on the edges facing the light, a pale rim on the other side and a soft glow behind. It breaks out of the frame at the top.
 */
export async function cutoutLayer(cutoutPath: string, theme: StageTheme): Promise<Drawn> {
  const meta = await sharp(cutoutPath).metadata();
  const cropH = Math.round(meta.height! * 0.55);
  const cw = CUTOUT_W;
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
  const buf = await sharp(glow).composite([{ input: fig, left: PADG, top: PADG }]).png().toBuffer();
  return { buf, x: CARD.x + REL.cutoutCx - cw / 2 - PADG, y: CARD.y + REL.cutoutTop - PADG, w: cw + 2 * PADG, h: ch + 2 * PADG };
}

// --- left column: position, flag, club badge --------------------------------------------------------------------------

/** Position pill, centred on the column axis. */
export async function positionLayer(c: CardContent): Promise<Drawn> {
  const hh = 40;
  const tree = h("div", txt({ width: COL.w, height: hh, alignItems: "center", justifyContent: "center" }), [
    h("div", txt({ width: 112, height: hh, alignItems: "center", justifyContent: "center", fontFamily: "Figtree", fontWeight: 700, fontSize: 26, letterSpacing: 5, paddingLeft: 5, borderRadius: 999, backgroundColor: TP.gold, color: "#0A0A0A" }), c.position),
  ]);
  return { buf: await png(tree, COL.w, hh), x: CARD.x + COL.axis - COL.w / 2, y: CARD.y + REL.pillY, w: COL.w, h: hh };
}

const FLAG_DIR = resolve(REPO_ROOT, "node_modules/flag-icons/flags/4x3");
export const FLAG = { w: 72, h: 54 };

/** National flag (flag-icons, MIT, rendered from SVG) in a thin gold border, centred on the column axis. Falls back to a code pill. */
export async function flagLayer(code: string | undefined, nationality: string | undefined): Promise<Drawn> {
  const hh = FLAG.h + 6;
  const x = CARD.x + COL.axis - COL.w / 2;
  const y = CARD.y + REL.flagY - 3;
  const file = code ? join(FLAG_DIR, `${code}.svg`) : "";
  if (!file || !existsSync(file)) {
    const t = (nationality ?? "---").slice(0, 3).toUpperCase();
    const buf = await png(h("div", txt({ width: COL.w, height: hh, alignItems: "center", justifyContent: "center" }), h("div", txt({ width: 84, height: FLAG.h, alignItems: "center", justifyContent: "center", border: `3px solid ${TP.gold}`, borderRadius: 6, fontFamily: "Bebas Neue", fontSize: 40, letterSpacing: 3, color: "#fff", backgroundColor: "#1a1a1a" }), t)), COL.w, hh);
    return { buf, x, y, w: COL.w, h: hh };
  }
  const flag = await sharp(readFileSync(file), { density: 300 }).resize(FLAG.w, FLAG.h, { fit: "fill" }).png().toBuffer();
  const rr = (extra: string) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${FLAG.w}" height="${FLAG.h}">${extra}</svg>`);
  const rounded = await sharp(flag).composite([{ input: rr(`<rect width="${FLAG.w}" height="${FLAG.h}" rx="6" fill="#fff"/>`), blend: "dest-in" }]).png().toBuffer();
  const trim = rr(`<defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity="0.35"/><stop offset="0.5" stop-color="#fff" stop-opacity="0"/></linearGradient></defs><rect width="${FLAG.w}" height="${FLAG.h}" rx="6" fill="url(#g)"/><rect x="1.5" y="1.5" width="${FLAG.w - 3}" height="${FLAG.h - 3}" rx="5" fill="none" stroke="${TP.gold}" stroke-width="3"/>`);
  const buf = await sharp({ create: { width: COL.w, height: hh, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite([
      { input: rounded, left: (COL.w - FLAG.w) / 2, top: 3 },
      { input: trim, left: (COL.w - FLAG.w) / 2, top: 3 },
    ])
    .png()
    .toBuffer();
  return { buf, x, y, w: COL.w, h: hh };
}

const badgePng = (club: string, id: string): Buffer => {
  const { w, h: hh } = BADGE;
  return svgPng(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${hh}" viewBox="0 0 ${w} ${hh}">${badgeSvg(clubBadge(club), id)}</svg>`);
};
const dataUri = (b: Buffer) => `data:image/png;base64,${b.toString("base64")}`;

/** The player's club badge (original shield, no crest), centred on the column axis. */
export function badgeColumnLayer(club: string): Drawn {
  const { w, h: hh } = BADGE;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${COL.w}" height="${hh + 6}" viewBox="0 0 ${COL.w} ${hh + 6}"><defs><filter id="d" x="-30%" y="-20%" width="160%" height="150%"><feDropShadow dx="0" dy="4" stdDeviation="3.5" flood-color="#000" flood-opacity="0.6"/></filter></defs><g transform="translate(${(COL.w - w) / 2},0)" filter="url(#d)">${badgeSvg(clubBadge(club), "c")}</g></svg>`;
  return { buf: svgPng(svg), x: CARD.x + COL.axis - COL.w / 2, y: CARD.y + REL.badgeY, w: COL.w, h: hh + 6 };
}

// --- text layers ------------------------------------------------------------------------------------------------------

/** Given name small above, surname big, both centred on the card axis (stage colour for the surname). */
export async function nameLayer(c: CardContent, theme: StageTheme): Promise<Drawn> {
  const words = c.name.toUpperCase().split(/\s+/);
  const sur = (c.surname ?? words[words.length - 1]).toUpperCase();
  const first = words.filter((x) => !sur.split(/\s+/).includes(x)).join(" ");
  const maxW = CONTENT_W - 40;
  const size = Math.min(176, Math.floor(maxW / (sur.length * (BEBAS_EM + 0.012))));
  const small = 44;
  const hh = (first ? small + 12 : 0) + size + 16;
  const rule = h("div", { display: "flex", width: 64, height: 3, backgroundColor: TP.gold, opacity: 0.85 });
  const tree = h("div", txt({ width: CARD.w, height: hh, flexDirection: "column", alignItems: "center", justifyContent: "flex-end", fontFamily: "Bebas Neue" }), [
    ...(first
      ? [h("div", txt({ alignItems: "center", marginBottom: 4 }), [rule, h("div", txt({ fontSize: small, lineHeight: 1, letterSpacing: 16, paddingLeft: 16, margin: "0 22px", color: "#FFFFFF", textShadow: "0 4px 24px rgba(0,0,0,0.8)" }), first), rule])]
      : []),
    h("div", txt({ fontSize: size, lineHeight: 0.92, letterSpacing: 2, color: theme.text, textShadow: "0 8px 40px rgba(0,0,0,0.75)" }), sur),
  ]);
  return { buf: await png(tree, CARD.w, hh), x: CARD.x, y: CARD.y + REL.nameBottom - hh, w: CARD.w, h: hh };
}

/** FROM or TO cell: label, original club badge and club name, stacked and centred on the cell's axis. */
export async function clubCellLayer(club: string, label: string, side: "left" | "right"): Promise<Drawn> {
  const w = XFER.cell;
  const hh = 160;
  const uri = dataUri(badgePng(club, side));
  const name = club.toUpperCase();
  const fs = Math.min(40, Math.floor((w - 16) / (name.length * (BEBAS_EM + 0.02))));
  const tree = h("div", txt({ width: w, height: hh, flexDirection: "column", alignItems: "center" }), [
    h("div", txt({ fontFamily: "Figtree", fontWeight: 700, fontSize: 18, letterSpacing: 5, paddingLeft: 5, color: "#8C8C8C", height: 22 }), label),
    h("img", { width: BADGE.w, height: BADGE.h, marginTop: 2, marginBottom: 8 }, undefined, { src: uri, width: BADGE.w, height: BADGE.h }),
    h("div", txt({ fontFamily: "Bebas Neue", fontSize: fs, lineHeight: 1, letterSpacing: 2, paddingLeft: 2, color: "#FFFFFF", textShadow: "0 3px 16px rgba(0,0,0,0.7)" }), name),
  ]);
  const axis = side === "left" ? XFER.leftAxis : XFER.rightAxis;
  return { buf: await png(tree, w, hh), x: CARD.x + axis - w / 2, y: CARD.y + REL.xferY, w, h: hh };
}

/** Arrow canvas; its vertical centre is the badge centre of the FROM/TO cells. */
export const ARROW = { w: 190, h: 70, frames: 24, cx: CARD.x + AXIS, y: CARD.y + REL.xferY + 22 + 2 + BADGE.h / 2 - 35 };

/** Chevrons chasing each other left to right, looped, in the stage colour. */
export function arrowFrames(theme: StageTheme): Buffer[] {
  const out: Buffer[] = [];
  const chev = (x: number, o: number) => `<polyline points="${x},10 ${x + 30},${ARROW.h / 2} ${x},${ARROW.h - 10}" fill="none" stroke="${theme.main}" stroke-width="11" stroke-linecap="round" stroke-linejoin="round" opacity="${o.toFixed(3)}"/>`;
  for (let k = 0; k < ARROW.frames; k++) {
    const ph = k / ARROW.frames;
    // three chevrons centred in the canvas: pitch 52, first at 24 -> last ends at 24+104+30=158; centre them (190-134)/2 = 28
    const parts = [0, 1, 2].map((i) => chev(29 + i * 52, 0.18 + 0.82 * Math.pow(0.5 + 0.5 * Math.cos(TAU * (ph - i / 3.6)), 2.2)));
    out.push(svgPng(`<svg xmlns="http://www.w3.org/2000/svg" width="${ARROW.w}" height="${ARROW.h}" viewBox="0 0 ${ARROW.w} ${ARROW.h}"><defs><filter id="g" x="-40%" y="-60%" width="180%" height="220%"><feGaussianBlur stdDeviation="7"/></filter></defs><g filter="url(#g)">${parts.join("")}</g>${parts.join("")}</svg>`));
  }
  return out;
}

export const STATS = { x: CARD.x + M, y: CARD.y + REL.statsY, w: CONTENT_W, h: REL.statsH };

/**
 * Stats row: equal-width columns (the dividers are in the card), numbers and labels on shared baselines, numbers counting up with an
 * ease-out. The last frame shows the final numbers.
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
        h("div", txt({ width: boxW[i], justifyContent: "flex-end", fontFamily: "Bebas Neue", fontSize: numSize, lineHeight: 1, letterSpacing: 1, color: "#FFFFFF", height: numSize }), String(Math.round(s.value * p))),
        h("div", txt({ fontFamily: "Figtree", fontWeight: 700, fontSize: 18, letterSpacing: 5, paddingLeft: 5, color: TP.gold, marginTop: 6, height: 22 }), s.label),
      ]),
    );
    out.push(await png(h("div", txt({ width: STATS.w, height: STATS.h, alignItems: "flex-end" }), cells), STATS.w, STATS.h));
  }
  return out;
}

export async function topBarLayer(c: CardContent): Promise<Drawn> {
  const w = CARD.w;
  const hh = 40;
  const tree = h("div", txt({ width: w, height: hh, alignItems: "center", justifyContent: "space-between" }), [
    wordmark(38),
    ...(c.sampleMark ? [h("div", txt({ fontFamily: "Figtree", fontWeight: 700, fontSize: 15, letterSpacing: 3, color: TP.gold, opacity: 0.85 }), "SAMPLE")] : []),
  ]);
  return { buf: await png(tree, w, hh), x: CARD.x, y: SAFE.top + 6, w, h: hh };
}

// --- headline and summary ---------------------------------------------------------------------------------------------

const HEAD_X = CARD.x;
const HEAD_W = CARD.w;
export const HEAD_TOP = CARD.y + CARD.h + 14;
const TEXT_BOTTOM = H - SAFE.bottom - 18;

function wrap(words: string[], size: number, maxW: number): string[] {
  const lines: string[] = [];
  let cur = "";
  for (const w of words) {
    const next = cur ? `${cur} ${w}` : w;
    if (cur && next.length * (BEBAS_EM + 0.006) * size > maxW) {
      lines.push(cur);
      cur = w;
    } else cur = next;
  }
  if (cur) lines.push(cur);
  return lines;
}

/** Headline in Bebas, at most two lines, centred under the card, surname in the stage colour. */
export async function headlineLayers(headline: string, theme: StageTheme, surname: string): Promise<{ layers: Layer[]; bufs: Buffer[]; size: number; bottom: number }> {
  const words = headline.toUpperCase().split(/\s+/).filter(Boolean);
  const sur = surname.toUpperCase().split(/\s+/);
  for (const size of [52, 48, 44, 40, 36]) {
    const lines = wrap(words, size, HEAD_W - 16);
    if (lines.length > 2) continue;
    const bufs: Buffer[] = [];
    let ok = true;
    for (const text of lines) {
      const ws = text.split(" ");
      const tree = (shadow: boolean) =>
        h("div", txt({ width: HEAD_W, height: size, alignItems: "center", justifyContent: "center", fontFamily: "Bebas Neue", fontSize: size, lineHeight: 1, letterSpacing: 1, whiteSpace: "nowrap", ...(shadow ? { textShadow: "0 3px 18px rgba(0,0,0,0.7)" } : {}) }), ws.map((wd, i) => h("div", txt({ marginRight: i < ws.length - 1 ? Math.round(size * 0.2) : 0, color: sur.includes(wd.replace(/[^A-ZÀ-Ý]/g, "")) ? theme.text : "#FFFFFF" }), wd)));
      // the fit is measured without the shadow, whose blur would count as ink
      if ((await inkWidth(await png(tree(false), HEAD_W, size))) > HEAD_W - 8) ok = false;
      bufs.push(await png(tree(true), HEAD_W, size));
    }
    if (!ok) continue;
    const pitch = Math.round(size * 0.94);
    return { layers: bufs.map((_b, i) => ({ path: "", x: HEAD_X, y: HEAD_TOP + i * pitch, w: HEAD_W, h: size })), bufs, size, bottom: HEAD_TOP + (bufs.length - 1) * pitch + size };
  }
  throw new Error("headline does not fit in two lines");
}

/** One line of summary under the headline, centred; the first sentence(s) that fit, else cut with an ellipsis. */
export async function summaryLayer(summary: string, top: number): Promise<{ layer: Layer; buf: Buffer; text: string }> {
  const size = 26;
  const lh = 36;
  const sentences = summary.replace(/\s+/g, " ").trim().match(/[^.!?]+[.!?]+(?:\s|$)|[^.!?]+$/g)?.map((x) => x.trim()) ?? [summary];
  const render = async (text: string, clamp: boolean) => {
    const hh = lh * (clamp ? 1 : 4);
    const buf = await png(h("div", txt({ width: HEAD_W, height: hh, justifyContent: "center" }), h("div", { display: "block", width: HEAD_W, textAlign: "center", fontFamily: "Figtree", fontWeight: 500, fontSize: size, lineHeight: `${lh}px`, color: "#E8E8E8", textShadow: "0 2px 12px rgba(0,0,0,0.8)", ...(clamp ? { lineClamp: 1 } : {}) }, text)), HEAD_W, hh);
    const { info } = await sharp(buf).trim().toBuffer({ resolveWithObject: true });
    return { buf, inkH: info.height, hh };
  };
  let text = sentences[0] ?? summary;
  for (let n = sentences.length; n >= 1; n--) {
    const t = sentences.slice(0, n).join(" ");
    if ((await render(t, false)).inkH <= lh - 4) {
      text = t;
      break;
    }
  }
  const r = await render(text, true);
  const y = Math.min(top, TEXT_BOTTOM - r.hh + 6);
  return { layer: { path: "", x: HEAD_X, y, w: HEAD_W, h: r.hh }, buf: r.buf, text };
}

/** Closing beat: dimmed full canvas with the wordmark and FOLLOW @HANDLE. */
export async function endLayer(brand: Brand): Promise<Buffer> {
  const cx = (64 + (W - SAFE.right)) / 2;
  return png(
    h("div", { width: W, height: H, display: "flex", backgroundColor: "rgba(10,10,10,0.92)", position: "relative" }, [
      h("div", { position: "absolute", left: cx - 390, width: 780, top: 660, display: "flex", flexDirection: "column", alignItems: "center" }, [
        h("div", { display: "flex", marginBottom: 70 }, wordmark(92)),
        h("div", { display: "flex", fontFamily: "Bebas Neue", fontSize: 112, lineHeight: 1, color: "#FFFFFF", letterSpacing: 8 }, "FOLLOW"),
        h("div", { display: "flex", fontFamily: "Bebas Neue", fontSize: 118, lineHeight: 1, color: TP.gold, letterSpacing: 2, marginTop: 4 }, brand.handle.toUpperCase()),
        h("div", { display: "flex", width: 120, height: 8, borderRadius: 4, backgroundColor: TP.gold, marginTop: 44, marginBottom: 44 }),
        h("div", { display: "flex", fontFamily: "Figtree", fontWeight: 600, fontSize: 46, color: "rgba(255,255,255,0.88)" }, "for more"),
      ]),
    ]),
    W,
    H,
  );
}

export function writeFile(dir: string, name: string, buf: Buffer): string {
  mkdirSync(dir, { recursive: true });
  const p = join(dir, name);
  writeFileSync(p, buf);
  return p;
}
