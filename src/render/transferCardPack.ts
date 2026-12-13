// The pieces built on the official @transferpacks logo (brand/transferpacks): the sealed foil pack (opening of the Reel), the card BACK
// (closing beat: the card flips over) and the headline plate under the card. The logo is used as it is (original colours, keyed out of
// its black background by scripts/make-transferpacks-brand.ts); the foil, the frames and the light are drawn here as SVG through resvg
// (embossed foil uses feTurbulence + feDiffuseLighting/feSpecularLighting, so there is no texture file anywhere).

import { BACK_ART, PACK, artCard, svgPng, type Drawn } from "./transferCardLayers.js";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import sharp from "sharp";
import { LOGO_DIR, TP, logoImage } from "./transferPacksBrand.js";

// --- the pack ---------------------------------------------------------------------------------------------------------

const PK = { x0: 105, x1: 655, y0: 100, y1: 960, crimp: 84, bulge: 14 };
const midY = (PK.y0 + PK.y1) / 2;

/** Outline of the sealed pack: serrated crimped top and bottom edges, slightly bulging sides. */
function packShape(): string {
  const { x0, x1, y0, y1, crimp, bulge } = PK;
  const teeth = (y: number, dir: 1 | -1) => {
    const pts: string[] = [];
    for (let x = x0, k = 0; x <= x1; x += 8, k++) pts.push(`${x},${y + dir * (k % 2 ? 4 : 0)}`);
    return pts;
  };
  const top = teeth(y0, 1).join(" L");
  const bottom = teeth(y1, -1).reverse().join(" L");
  return `M${top} L${x1},${y0 + crimp} Q${x1 + bulge},${midY} ${x1},${y1 - crimp} L${bottom} L${x0},${y1 - crimp} Q${x0 - bulge},${midY} ${x0},${y0 + crimp} Z`;
}

/** Jagged tear line across the pack canvas, left to right. */
function tearLine(tearY: number = PACK.tearY): string[] {
  const pts: string[] = [];
  for (let x = -10, k = 0; x <= PACK.canvasW + 10; x += 14, k++) pts.push(`${x},${tearY + (k % 2 ? 6 : -6)}`);
  return pts;
}

const FOIL_FILTER = `<filter id="foil" x="0" y="0" width="100%" height="100%" color-interpolation-filters="sRGB">
      <feTurbulence type="fractalNoise" baseFrequency="0.62 0.5" numOctaves="2" seed="5" result="n"/>
      <feDiffuseLighting in="n" surfaceScale="1.7" diffuseConstant="1.05" lighting-color="#ffffff" result="dif"><feDistantLight azimuth="225" elevation="58"/></feDiffuseLighting>
      <feSpecularLighting in="n" surfaceScale="2.1" specularConstant="0.55" specularExponent="26" lighting-color="#FFEBAA" result="spec"><feDistantLight azimuth="225" elevation="46"/></feSpecularLighting>
      <feComposite in="spec" in2="SourceAlpha" operator="in" result="specIn"/>
      <feComposite in="SourceGraphic" in2="dif" operator="arithmetic" k1="1.0" k2="0" k3="0" k4="0" result="lit"/>
      <feBlend in="lit" in2="specIn" mode="screen"/>
    </filter>`;

export interface PackLayers {
  body: Drawn;
  strip: Drawn;
  aura: Drawn;
  glare: Buffer[];
  /** True when the artwork comes from brand/transferpacks/pack.png instead of the generated placeholder. */
  custom?: boolean;
}

/**
 * A premium sealed foil pack (the generated placeholder): black-gold foil with embossed grain, crimped gold seals top and bottom, the logo (emblem and wordmark, printed)
 * engraved on the body. Split along the jagged tear line into the torn-off top seal (`strip`) and the rest (`body`, which carries the
 * soft glow and shadow), same canvas, so the two together are the whole pack. `aura` is the glow behind it. Glare frames (`glare`) are
 * a moving specular band clipped to the pack, for the light sweep before the tear.
 */
export async function packLayers(files: PackFiles = PACK_FILES, emblem?: Buffer): Promise<PackLayers> {
  const custom = await customPackLayers(files, emblem);
  if (custom) return custom;
  const { canvasW: cw, canvasH: ch } = PACK;
  const { x0, x1, y0, y1, crimp } = PK;
  const shape = packShape();
  const tear = tearLine();
  const stripClip = `M-10,-10 L${cw + 10},-10 L${tear.slice().reverse().join(" L")} Z`;
  const bodyClip = `M-10,${ch + 10} L${cw + 10},${ch + 10} L${tear.slice().reverse().join(" L")} Z`;
  const bodyTop = y0 + crimp;
  const bodyBot = y1 - crimp;
  const chamfer = (ix: number, iy: number, w: number, hh: number, c: number) => `M${ix + c},${iy} H${ix + w - c} L${ix + w},${iy + c} V${iy + hh - c} L${ix + w - c},${iy + hh} H${ix + c} L${ix},${iy + hh - c} V${iy + c} Z`;
  // the full logo (emblem + wordmark) printed on the foil, on a soft amber glow
  const logo = logoImage("full");
  const cxp = (x0 + x1) / 2;
  const lw = 440;
  const lh = (lw * logo.h) / logo.w;
  const ly = midY - lh / 2 - 6;
  const logoPrint = `<ellipse cx="${cxp}" cy="${ly + lh * 0.42}" rx="240" ry="270" fill="url(#plateglow)"/>
    <g filter="url(#print)"><image x="${cxp - lw / 2}" y="${ly}" width="${lw}" height="${lh}" href="${logo.uri}"/></g>`;
  const frameW = x1 - x0 - 48;
  const frameH = bodyBot - bodyTop - 48;
  const seal = (y: number, flip: boolean) => `
    <rect x="${x0 - 14}" y="${y}" width="${x1 - x0 + 28}" height="${crimp}" fill="url(#sealg)"/>
    <rect x="${x0 - 14}" y="${y}" width="${x1 - x0 + 28}" height="${crimp}" fill="url(#ridge)"/>
    <rect x="${x0 - 14}" y="${y}" width="${x1 - x0 + 28}" height="${crimp}" fill="url(#${flip ? "sealshadeB" : "sealshadeT"})"/>`;
  const art = `
    <g filter="url(#foil)"><path d="${shape}" fill="url(#cyl)"/></g>
    <g clip-path="url(#pclip)">
      <polygon points="${x0},${bodyTop} ${x1},${bodyTop} ${x1},${bodyTop + 150} ${x0},${bodyTop + 330}" fill="${TP.goldLight}" opacity="0.085"/>
      <polygon points="${x0},${bodyBot - 120} ${x1},${bodyBot - 420} ${x1},${bodyBot - 330} ${x0},${bodyBot}" fill="${TP.goldLight}" opacity="0.07"/>
      <polygon points="${x0 + 150},${bodyBot} ${x0 + 260},${bodyBot} ${x1},${bodyTop + 250} ${x1},${bodyTop + 120}" fill="#fff" opacity="0.03"/>
      ${seal(y0, false)}
      ${seal(y1 - crimp, true)}
      <rect x="${x0 - 14}" y="${bodyTop - 1}" width="${x1 - x0 + 28}" height="3" fill="#FFE08A" opacity="0.75"/>
      <rect x="${x0 - 14}" y="${bodyTop + 2}" width="${x1 - x0 + 28}" height="5" fill="#000" opacity="0.55"/>
      <rect x="${x0 - 14}" y="${bodyBot - 7}" width="${x1 - x0 + 28}" height="5" fill="#000" opacity="0.55"/>
      <rect x="${x0 - 14}" y="${bodyBot - 1}" width="${x1 - x0 + 28}" height="3" fill="#FFE08A" opacity="0.75"/>
      <rect x="${x0}" y="${bodyTop}" width="40" height="${bodyBot - bodyTop}" fill="url(#edgeL)"/>
      <rect x="${x1 - 40}" y="${bodyTop}" width="40" height="${bodyBot - bodyTop}" fill="url(#edgeR)"/>
    </g>
    <path d="${chamfer(x0 + 24, bodyTop + 24, frameW, frameH, 28)}" fill="none" stroke="url(#pg)" stroke-width="2.6" opacity="0.9"/>
    <path d="${chamfer(x0 + 34, bodyTop + 34, frameW - 20, frameH - 20, 22)}" fill="none" stroke="${TP.gold}" stroke-width="1" opacity="0.4"/>
    ${logoPrint}
    <path d="${shape}" fill="none" stroke="url(#pg)" stroke-width="5" stroke-linejoin="round"/>
    <path d="${shape}" fill="none" stroke="#FFE79E" stroke-width="1.2" opacity="0.7" transform="translate(0.8,0.8)" stroke-linejoin="round"/>`;
  const defs = `<defs>
    <linearGradient id="cyl" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#060504"/><stop offset="0.1" stop-color="#1A1408"/><stop offset="0.3" stop-color="#0B0905"/><stop offset="0.5" stop-color="#241B0B"/><stop offset="0.7" stop-color="#0B0905"/><stop offset="0.9" stop-color="#1A1408"/><stop offset="1" stop-color="#060504"/></linearGradient>
    <linearGradient id="pg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#8E5E06"/><stop offset="0.25" stop-color="${TP.goldLight}"/><stop offset="0.5" stop-color="${TP.gold}"/><stop offset="0.75" stop-color="#FFE79E"/><stop offset="1" stop-color="#7A4C08"/></linearGradient>
    <linearGradient id="ev" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#FFEBB2"/><stop offset="0.55" stop-color="#F2B93A"/><stop offset="1" stop-color="#A86F0A"/></linearGradient>
    <linearGradient id="sealg" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#5E3A06"/><stop offset="0.18" stop-color="#E0A00E"/><stop offset="0.4" stop-color="#F8CE5C"/><stop offset="0.55" stop-color="#CC8A0A"/><stop offset="0.8" stop-color="#F2BC3A"/><stop offset="1" stop-color="#5A3806"/></linearGradient>
    <pattern id="ridge" width="9" height="${crimp}" patternUnits="userSpaceOnUse" x="${x0 - 14}"><rect width="3.4" height="${crimp}" fill="#1B1303" opacity="0.5"/><rect x="3.4" width="1.3" height="${crimp}" fill="#FFE79E" opacity="0.4"/></pattern>
    <linearGradient id="sealshadeT" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#000" stop-opacity="0.35"/><stop offset="0.4" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity="0.45"/></linearGradient>
    <linearGradient id="sealshadeB" x1="0" y1="1" x2="0" y2="0"><stop offset="0" stop-color="#000" stop-opacity="0.35"/><stop offset="0.4" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity="0.45"/></linearGradient>
    <linearGradient id="edgeL" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#000" stop-opacity="0.6"/><stop offset="1" stop-color="#000" stop-opacity="0"/></linearGradient>
    <linearGradient id="edgeR" x1="1" y1="0" x2="0" y2="0"><stop offset="0" stop-color="#000" stop-opacity="0.6"/><stop offset="1" stop-color="#000" stop-opacity="0"/></linearGradient>
    <radialGradient id="plateglow" cx="0.5" cy="0.5" r="0.5"><stop offset="0" stop-color="${TP.gold}" stop-opacity="0.3"/><stop offset="1" stop-color="${TP.gold}" stop-opacity="0"/></radialGradient>
    <filter id="print" x="-10%" y="-10%" width="120%" height="125%"><feDropShadow dx="0" dy="4" stdDeviation="3.5" flood-color="#000" flood-opacity="0.75"/></filter>
    <clipPath id="pclip"><path d="${shape}"/></clipPath>
    <clipPath id="strip"><path d="${stripClip}"/></clipPath><clipPath id="body"><path d="${bodyClip}"/></clipPath>
    <filter id="g1" x="-30%" y="-20%" width="160%" height="140%"><feGaussianBlur stdDeviation="26"/></filter>
    <filter id="sh" x="-30%" y="-20%" width="160%" height="140%"><feGaussianBlur stdDeviation="22"/></filter>
    ${FOIL_FILTER}
  </defs>`;
  const glow = `<path d="${shape}" fill="none" stroke="${TP.gold}" stroke-width="16" opacity="0.7" filter="url(#g1)"/><path d="${shape}" fill="#000" opacity="0.7" filter="url(#sh)" transform="translate(0,30)"/>`;
  const wrap = (clip: string, withGlow: boolean) => `<svg xmlns="http://www.w3.org/2000/svg" width="${cw}" height="${ch}" viewBox="0 0 ${cw} ${ch}">${defs}<g clip-path="url(#${clip})">${withGlow ? glow : ""}${art}</g></svg>`;
  const pos = { x: PACK.cx - cw / 2, y: PACK.cy - ch / 2, w: cw, h: ch };
  const aura = svgPng(`<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="1200"><defs><radialGradient id="a" cx="500" cy="600" r="520" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="${TP.goldLight}" stop-opacity="0.5"/><stop offset="0.5" stop-color="${TP.gold}" stop-opacity="0.16"/><stop offset="1" stop-color="${TP.gold}" stop-opacity="0"/></radialGradient></defs><rect width="1000" height="1200" fill="url(#a)"/></svg>`);
  return {
    body: { ...pos, buf: svgPng(wrap("body", true)) },
    strip: { ...pos, buf: svgPng(wrap("strip", false)) },
    aura: { x: PACK.cx - 500, y: PACK.cy - 600, w: 1000, h: 1200, buf: aura },
    glare: packGlareFrames(shape, 18),
  };
}

/** Specular band sweeping diagonally across the pack (clipped to its outline); `frames` frames, left-bottom to right-top. */
function packGlareFrames(shape: string, frames: number): Buffer[] {
  const out: Buffer[] = [];
  for (let k = 0; k < frames; k++) {
    const q = (k + 0.5) / frames;
    const cx = -200 + q * (PACK.canvasW + 400);
    const sk = 360;
    const poly = (a: number) => `${cx - a},0 ${cx + a},0 ${cx + a - sk},${PACK.canvasH} ${cx - a - sk},${PACK.canvasH}`;
    out.push(
      svgPng(`<svg xmlns="http://www.w3.org/2000/svg" width="${PACK.canvasW}" height="${PACK.canvasH}" viewBox="0 0 ${PACK.canvasW} ${PACK.canvasH}">
  <defs><linearGradient id="b" gradientUnits="userSpaceOnUse" x1="${cx - 130}" y1="0" x2="${cx + 130}" y2="0"><stop offset="0" stop-color="#FFE08A" stop-opacity="0"/><stop offset="0.42" stop-color="#FFF4D0" stop-opacity="0.34"/><stop offset="0.5" stop-color="#fff" stop-opacity="0.62"/><stop offset="0.58" stop-color="#FFF4D0" stop-opacity="0.3"/><stop offset="1" stop-color="#FFE08A" stop-opacity="0"/></linearGradient><clipPath id="c"><path d="${shape}"/></clipPath><filter id="bl"><feGaussianBlur stdDeviation="2"/></filter></defs>
  <g clip-path="url(#c)" filter="url(#bl)"><polygon points="${poly(130)}" fill="url(#b)"/><polygon points="${poly(7)}" fill="#fff" opacity="0.5"/></g></svg>`),
    );
  }
  return out;
}

// --- pluggable pack artwork -------------------------------------------------------------------------------------------

/**
 * Where the pack artwork may be dropped in (transparent PNGs). All optional; without pack.png the generated pack above is used.
 * `blank` is pack.png with the printed logo taken off (scripts/make-transferpacks-pack-blank.py): with a club crest the pack is drawn from
 * it, the crest big in the middle and the full logo small under it. Without a crest (none found) pack.png is used as it is.
 */
export const PACK_FILES = { front: resolve(LOGO_DIR, "pack.png"), top: resolve(LOGO_DIR, "pack-top.png"), blank: resolve(LOGO_DIR, "pack-blank.png") };
export type PackFiles = { front: string; top: string; blank?: string };
/** Share of the pack height above the tear line: that strip tears off (pack-top.png, when present, replaces it). */
export const PACK_TEAR_FRACTION = 0.155;
const CUSTOM_BOX = { w: 640, h: 930 };

/**
 * Layout of the front of the pack when it carries a club crest, as shares of the pack width (w) and height (h): the crest is the hero,
 * centred and a little above the middle; the TP logo (emblem + TRANSFERPACKS) is small under it with a clear gap. The group sits between
 * the tear line (0.155 h) and the bottom crimp (about 0.9 h).
 */
export const PACK_FRONT = { crestW: 0.5, crestCY: 0.4, gap: 0.06, logoW: 0.3 };

const pngSize = (buf: Buffer) => ({ w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) });
const asUri = (buf: Buffer) => `data:image/png;base64,${buf.toString("base64")}`;

/** Side of the square crest box (px) on a pack drawn `pw` wide. */
export const crestBoxFor = (pw: number) => Math.round(pw * PACK_FRONT.crestW);

/** Size of the pack art when fitted into the Reel's pack box. */
function reelPackSize(files: PackFiles = PACK_FILES): { pw: number; ph: number } {
  const { w, h } = pngSize(readFileSync(files.front));
  const sc = Math.min(CUSTOM_BOX.w / w, CUSTOM_BOX.h / h);
  return { pw: w * sc, ph: h * sc };
}

/** Crest box of the Reel's pack (px); crestBadgePng is asked for twice this size. */
export function reelEmblemBox(files: PackFiles = PACK_FILES): number {
  return existsSync(files.front) ? crestBoxFor(reelPackSize(files).pw) : 176;
}

/** Back-compat name: the Reel crest box. */
export const EMBLEM_BOX = existsSync(PACK_FILES.front) ? reelEmblemBox() : 176;

/**
 * SVG of the pack art at (px, py, pw, ph): with a crest and pack-blank.png, the blank foil, the crest (printed: contact shadow and a faint
 * light edge, never a flat sticker) and the small logo under it; otherwise pack.png as it is.
 */
export function packFrontSvg(files: PackFiles, px: number, py: number, pw: number, ph: number, emblem?: Buffer): string {
  const blank = files.blank && existsSync(files.blank) ? files.blank : undefined;
  if (!emblem || !blank) return `<image x="${px}" y="${py}" width="${pw}" height="${ph}" href="${asUri(readFileSync(files.front))}"/>`;
  const e = crestBoxFor(pw);
  const cx = px + pw / 2;
  const ey = py + ph * PACK_FRONT.crestCY - e / 2;
  const uri = asUri(emblem);
  const logo = logoImage("full");
  const lw = pw * PACK_FRONT.logoW;
  const lh = (lw * logo.h) / logo.w;
  // the crest box has a few px of margin: measure the gap from the box edge, which is close to the crest's own edge
  const ly = ey + e + ph * PACK_FRONT.gap;
  const lift = Math.max(1, e / 140);
  return `<image x="${px}" y="${py}" width="${pw}" height="${ph}" href="${asUri(readFileSync(blank))}"/>
    <g filter="url(#embShadow)"><image x="${cx - e / 2 - lift}" y="${ey - lift}" width="${e}" height="${e}" href="${uri}" filter="url(#embLight)"/><image x="${cx - e / 2}" y="${ey}" width="${e}" height="${e}" href="${uri}"/></g>
    <g filter="url(#logoPrint)"><image x="${cx - lw / 2}" y="${ly}" width="${lw}" height="${lh}" href="${logo.uri}"/></g>`;
}

/** Filters packFrontSvg refers to. */
const FRONT_DEFS = (scale: number) => `<filter id="embShadow" x="-25%" y="-25%" width="150%" height="150%"><feDropShadow dx="0" dy="${(4 * scale).toFixed(1)}" stdDeviation="${(4 * scale).toFixed(1)}" flood-color="#000" flood-opacity="0.8"/></filter>
    <filter id="embLight" x="-10%" y="-10%" width="120%" height="120%"><feColorMatrix type="matrix" values="0 0 0 0 1  0 0 0 0 0.93  0 0 0 0 0.72  0 0 0 0.5 0"/></filter>
    <filter id="logoPrint" x="-10%" y="-10%" width="120%" height="130%"><feDropShadow dx="0" dy="${(2.5 * scale).toFixed(1)}" stdDeviation="${(2.5 * scale).toFixed(1)}" flood-color="#000" flood-opacity="0.7"/></filter>`;

/**
 * The pack from brand/transferpacks/pack.png (portrait, transparent): fitted into the same box as the generated pack and animated the
 * same way (drop, 3D wobble, specular glint, tear). It is cut horizontally at PACK_TEAR_FRACTION from the top along the jagged tear
 * line; if pack-top.png exists it is the torn-off strip (drawn at the top of the pack, as wide as the pack). null when no pack.png.
 */
async function customPackLayers(files: PackFiles, emblem?: Buffer): Promise<PackLayers | null> {
  if (!existsSync(files.front)) return null;
  const { canvasW: cw, canvasH: ch } = PACK;
  const front = readFileSync(files.front);
  const { w, h } = pngSize(front);
  const sc = Math.min(CUSTOM_BOX.w / w, CUSTOM_BOX.h / h);
  const pw = w * sc;
  const ph = h * sc;
  const px = (cw - pw) / 2;
  const py = (ch - ph) / 2;
  const tearY = py + ph * PACK_TEAR_FRACTION;
  const tear = tearLine(tearY);
  const stripClip = `M-10,-10 L${cw + 10},-10 L${tear.slice().reverse().join(" L")} Z`;
  const bodyClip = `M-10,${ch + 10} L${cw + 10},${ch + 10} L${tear.slice().reverse().join(" L")} Z`;
  // the plain pack (strip, glare mask) and the front with the buying club's crest (body): see packFrontSvg
  const img = `<image x="${px}" y="${py}" width="${pw}" height="${ph}" href="${asUri(front)}"/>`;
  const frontImg = packFrontSvg(files, px, py, pw, ph, emblem);
  let topImg = "";
  if (existsSync(files.top)) {
    const top = readFileSync(files.top);
    const t = pngSize(top);
    topImg = `<image x="${px}" y="${py}" width="${pw}" height="${(pw * t.h) / t.w}" href="${asUri(top)}"/>`;
  }
  const defs = `<defs>
    <clipPath id="strip"><path d="${stripClip}"/></clipPath><clipPath id="body"><path d="${bodyClip}"/></clipPath>
    ${FRONT_DEFS(1)}
    <filter id="glow" x="-30%" y="-20%" width="160%" height="140%"><feGaussianBlur in="SourceAlpha" stdDeviation="26" result="b"/><feFlood flood-color="${TP.gold}" flood-opacity="0.7"/><feComposite in2="b" operator="in"/></filter>
    <filter id="shadow" x="-30%" y="-20%" width="160%" height="140%"><feGaussianBlur in="SourceAlpha" stdDeviation="22" result="b"/><feFlood flood-color="#000" flood-opacity="0.7"/><feComposite in2="b" operator="in"/></filter>
  </defs>`;
  const wrap = (clip: string, inner: string) => `<svg xmlns="http://www.w3.org/2000/svg" width="${cw}" height="${ch}" viewBox="0 0 ${cw} ${ch}">${defs}<g clip-path="url(#${clip})">${inner}</g></svg>`;
  const pos = { x: PACK.cx - cw / 2, y: PACK.cy - ch / 2, w: cw, h: ch };
  // the strip: the top of pack.png, or pack-top.png; the body carries the glow and the shadow of the whole pack
  const bodyInner = `<g filter="url(#glow)">${img}</g><g filter="url(#shadow)" transform="translate(0,30)">${img}</g>${frontImg}`;
  const aura = svgPng(`<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="1200"><defs><radialGradient id="a" cx="500" cy="600" r="520" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="${TP.goldLight}" stop-opacity="0.5"/><stop offset="0.5" stop-color="${TP.gold}" stop-opacity="0.16"/><stop offset="1" stop-color="${TP.gold}" stop-opacity="0"/></radialGradient></defs><rect width="1000" height="1200" fill="url(#a)"/></svg>`);
  // glare: a diagonal band masked by the pack's own alpha
  const packPlaced = svgPng(`<svg xmlns="http://www.w3.org/2000/svg" width="${cw}" height="${ch}" viewBox="0 0 ${cw} ${ch}">${img}</svg>`);
  const glare: Buffer[] = [];
  const frames = 18;
  for (let k = 0; k < frames; k++) {
    const q = (k + 0.5) / frames;
    const cx = -200 + q * (cw + 400);
    const sk = 360;
    const poly = (a: number) => `${cx - a},0 ${cx + a},0 ${cx + a - sk},${ch} ${cx - a - sk},${ch}`;
    const band = svgPng(`<svg xmlns="http://www.w3.org/2000/svg" width="${cw}" height="${ch}" viewBox="0 0 ${cw} ${ch}"><defs><linearGradient id="b" gradientUnits="userSpaceOnUse" x1="${cx - 130}" y1="0" x2="${cx + 130}" y2="0"><stop offset="0" stop-color="#FFE08A" stop-opacity="0"/><stop offset="0.42" stop-color="#FFF4D0" stop-opacity="0.34"/><stop offset="0.5" stop-color="#fff" stop-opacity="0.62"/><stop offset="0.58" stop-color="#FFF4D0" stop-opacity="0.3"/><stop offset="1" stop-color="#FFE08A" stop-opacity="0"/></linearGradient><filter id="bl"><feGaussianBlur stdDeviation="2"/></filter></defs><g filter="url(#bl)"><polygon points="${poly(130)}" fill="url(#b)"/><polygon points="${poly(7)}" fill="#fff" opacity="0.5"/></g></svg>`);
    glare.push(await sharp(band).composite([{ input: packPlaced, blend: "dest-in" }]).png().toBuffer());
  }
  return {
    body: { ...pos, buf: svgPng(wrap("body", bodyInner)) },
    strip: { ...pos, buf: svgPng(topImg ? `<svg xmlns="http://www.w3.org/2000/svg" width="${cw}" height="${ch}" viewBox="0 0 ${cw} ${ch}">${topImg}</svg>` : wrap("strip", frontImg)) },
    aura: { x: PACK.cx - 500, y: PACK.cy - 600, w: 1000, h: 1200, buf: aura },
    glare,
    custom: true,
  };
}

// --- grid cover ---------------------------------------------------------------------------------------------------------

/** Pack height on the cover (px): the whole pack sits inside the 3:4 grid crop (y 240-1680 of 1080x1920) with room for the glow. */
export const COVER_PACK_H = 1180;

/** Crest box of the cover's pack (px); crestBadgePng is asked for twice this size. */
export function coverEmblemBox(files: PackFiles = PACK_FILES): number {
  if (!existsSync(files.front)) return 176;
  const { w, h } = pngSize(readFileSync(files.front));
  return crestBoxFor((w * COVER_PACK_H) / h);
}

/**
 * Transparent 1080x1920 layer of the pack for the profile-grid cover: the owner's pack art large and centred, the buying club's crest big
 * in the middle with the TP logo small under it (packFrontSvg), a soft stage-coloured rim light and glow behind it and a contact shadow.
 * No player, no name (no spoiler). null when brand/transferpacks/pack.png does not exist. `emblem` is crestBadgePng at 2x of `coverEmblemBox()`.
 */
export function packCoverLayer(stageColor: string, emblem?: Buffer, files: PackFiles = PACK_FILES): Buffer | null {
  if (!existsSync(files.front)) return null;
  const front = readFileSync(files.front);
  const { w, h } = pngSize(front);
  const ph = COVER_PACK_H;
  const pw = (w * ph) / h;
  const px = (1080 - pw) / 2;
  const py = (1920 - ph) / 2;
  const img = `<image x="${px}" y="${py}" width="${pw}" height="${ph}" href="${asUri(front)}"/>`;
  const frontImg = packFrontSvg(files, px, py, pw, ph, emblem);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1920" viewBox="0 0 1080 1920"><defs>
    <radialGradient id="halo" cx="540" cy="960" r="640" gradientUnits="userSpaceOnUse" gradientTransform="translate(540 960) scale(1 1.2) translate(-540 -960)"><stop offset="0" stop-color="${stageColor}" stop-opacity="0.5"/><stop offset="0.45" stop-color="${stageColor}" stop-opacity="0.2"/><stop offset="1" stop-color="${stageColor}" stop-opacity="0"/></radialGradient>
    <filter id="rimWide" x="-30%" y="-20%" width="160%" height="140%"><feGaussianBlur in="SourceAlpha" stdDeviation="34" result="b"/><feFlood flood-color="${stageColor}" flood-opacity="0.8"/><feComposite in2="b" operator="in"/></filter>
    <filter id="rimTight" x="-10%" y="-8%" width="120%" height="116%"><feGaussianBlur in="SourceAlpha" stdDeviation="7" result="b"/><feFlood flood-color="${stageColor}" flood-opacity="0.95"/><feComposite in2="b" operator="in"/></filter>
    <filter id="shadow" x="-30%" y="-20%" width="160%" height="140%"><feGaussianBlur in="SourceAlpha" stdDeviation="26" result="b"/><feFlood flood-color="#000" flood-opacity="0.65"/><feComposite in2="b" operator="in"/></filter>
    ${FRONT_DEFS(1.3)}
  </defs>
  <rect width="1080" height="1920" fill="url(#halo)"/>
  <g filter="url(#rimWide)">${img}</g><g filter="url(#rimTight)">${img}</g>
  <g filter="url(#shadow)" transform="translate(0,34)">${img}</g>${frontImg}</svg>`;
  return svgPng(svg);
}

// --- card back --------------------------------------------------------------------------------------------------------

/**
 * The back of the card: the user's artwork (brand/transferpacks/card-back.jpeg: full logo and TRANSFERPACKS) exactly as it is, with the
 * same silhouette, shadow and glow as the front. Nothing is added on top (the light sweep is a separate frame sequence). Same canvas and
 * position as the card layer.
 */
export function cardBackLayer(): Promise<Drawn> {
  return artCard(BACK_ART, TP.gold);
}
