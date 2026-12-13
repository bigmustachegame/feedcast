// The @transferpacks emblem and the three pieces built on it: the sealed foil pack (opening of the Reel), the card BACK (closing beat:
// the card flips over) and the headline plate under the card. All original artwork, drawn as SVG through resvg (embossed foil uses
// feTurbulence + feDiffuseLighting/feSpecularLighting, so there is no texture file anywhere).

import { CARD, FRAME_DEFS, GLOW_PAD, INNER, OUTER, PACK, TAU, inkWidth, star, svgPng, type Drawn } from "./transferCardLayers.js";
import { TP } from "./transferPacksBrand.js";

// --- emblem -----------------------------------------------------------------------------------------------------------

/** Points of a pointy-top hexagon of radius r around (cx, cy). */
const hexAt = (cx: number, cy: number, r: number): string =>
  Array.from({ length: 6 }, (_v, k) => {
    const a = -Math.PI / 2 + (k * Math.PI) / 3;
    return `${(cx + Math.cos(a) * r).toFixed(1)},${(cy + Math.sin(a) * r).toFixed(1)}`;
  }).join(" ");
const hexPoints = (c: number, r: number): string => hexAt(c, c, r);

/**
 * The emblem: a gold hexagon crest holding a "TP" monogram over a bar and a small gem. SVG fragment in a S x S box at the origin.
 * `id` keeps the gradient ids unique when several are used in one document.
 */
export function emblemSvg(S: number, id: string): string {
  const c = S / 2;
  const R = S / 2 - 3;
  return `<defs>
    <linearGradient id="eg${id}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#8C6D1F"/><stop offset="0.22" stop-color="#F7DE8C"/><stop offset="0.45" stop-color="#C9A02F"/><stop offset="0.62" stop-color="#FFF1B8"/><stop offset="0.82" stop-color="#C79B2E"/><stop offset="1" stop-color="#6E5214"/></linearGradient>
    <linearGradient id="ev${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#FFF4C4"/><stop offset="0.5" stop-color="#E2BC52"/><stop offset="1" stop-color="#9A7822"/></linearGradient>
    <filter id="ed${id}" x="-20%" y="-20%" width="140%" height="150%"><feDropShadow dx="0" dy="${(S * 0.018).toFixed(1)}" stdDeviation="${(S * 0.02).toFixed(1)}" flood-color="#000" flood-opacity="0.7"/></filter>
  </defs>
  <g filter="url(#ed${id})">
    <polygon points="${hexPoints(c, R)}" fill="url(#eg${id})" stroke="#FFF1B8" stroke-width="${(S * 0.006).toFixed(1)}" stroke-linejoin="round"/>
    <polygon points="${hexPoints(c, R * 0.9)}" fill="#0C0A05"/>
    <polygon points="${hexPoints(c, R * 0.9)}" fill="none" stroke="url(#eg${id})" stroke-width="${(S * 0.012).toFixed(1)}" stroke-linejoin="round"/>
    <polygon points="${hexPoints(c, R * 0.78)}" fill="none" stroke="#D4AF37" stroke-width="${(S * 0.005).toFixed(1)}" opacity="0.6" stroke-linejoin="round"/>
  </g>
  <text x="${c + S * 0.006}" y="${c + S * 0.178}" text-anchor="middle" font-family="Bebas Neue" font-size="${(S * 0.52).toFixed(1)}" letter-spacing="${(S * 0.012).toFixed(1)}" fill="#000" opacity="0.7">TP</text>
  <text x="${c}" y="${c + S * 0.172}" text-anchor="middle" font-family="Bebas Neue" font-size="${(S * 0.52).toFixed(1)}" letter-spacing="${(S * 0.012).toFixed(1)}" fill="url(#ev${id})">TP</text>
  <rect x="${c - S * 0.19}" y="${c + S * 0.235}" width="${S * 0.38}" height="${S * 0.014}" fill="url(#eg${id})"/>
  <polygon points="${c},${c - S * 0.355} ${c + S * 0.03},${c - S * 0.315} ${c},${c - S * 0.275} ${c - S * 0.03},${c - S * 0.315}" fill="url(#ev${id})"/>`;
}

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
function tearLine(): string[] {
  const pts: string[] = [];
  for (let x = -10, k = 0; x <= PACK.canvasW + 10; x += 14, k++) pts.push(`${x},${PACK.tearY + (k % 2 ? 6 : -6)}`);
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

/**
 * A premium sealed foil pack: black-gold foil with embossed grain, crimped gold seals top and bottom, the emblem and the brand name
 * engraved on the body. Split along the jagged tear line into the torn-off top seal (`strip`) and the rest (`body`, which carries the
 * soft glow and shadow), same canvas, so the two together are the whole pack. `aura` is the glow behind it. Glare frames (`glare`) are
 * a moving specular band clipped to the pack, for the light sweep before the tear.
 */
export function packLayers(): { body: Drawn; strip: Drawn; aura: Drawn; glare: Buffer[] } {
  const { canvasW: cw, canvasH: ch } = PACK;
  const { x0, x1, y0, y1, crimp } = PK;
  const shape = packShape();
  const tear = tearLine();
  const stripClip = `M-10,-10 L${cw + 10},-10 L${tear.slice().reverse().join(" L")} Z`;
  const bodyClip = `M-10,${ch + 10} L${cw + 10},${ch + 10} L${tear.slice().reverse().join(" L")} Z`;
  const bodyTop = y0 + crimp;
  const bodyBot = y1 - crimp;
  const chamfer = (ix: number, iy: number, w: number, hh: number, c: number) => `M${ix + c},${iy} H${ix + w - c} L${ix + w},${iy + c} V${iy + hh - c} L${ix + w - c},${iy + hh} H${ix + c} L${ix},${iy + hh - c} V${iy + c} Z`;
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
      <rect x="${x0 - 14}" y="${bodyTop - 1}" width="${x1 - x0 + 28}" height="3" fill="#FFE9A0" opacity="0.75"/>
      <rect x="${x0 - 14}" y="${bodyTop + 2}" width="${x1 - x0 + 28}" height="5" fill="#000" opacity="0.55"/>
      <rect x="${x0 - 14}" y="${bodyBot - 7}" width="${x1 - x0 + 28}" height="5" fill="#000" opacity="0.55"/>
      <rect x="${x0 - 14}" y="${bodyBot - 1}" width="${x1 - x0 + 28}" height="3" fill="#FFE9A0" opacity="0.75"/>
      <rect x="${x0}" y="${bodyTop}" width="40" height="${bodyBot - bodyTop}" fill="url(#edgeL)"/>
      <rect x="${x1 - 40}" y="${bodyTop}" width="40" height="${bodyBot - bodyTop}" fill="url(#edgeR)"/>
    </g>
    <path d="${chamfer(x0 + 24, bodyTop + 24, frameW, frameH, 28)}" fill="none" stroke="url(#pg)" stroke-width="2.6" opacity="0.9"/>
    <path d="${chamfer(x0 + 34, bodyTop + 34, frameW - 20, frameH - 20, 22)}" fill="none" stroke="${TP.gold}" stroke-width="1" opacity="0.4"/>
    <g transform="translate(${(x0 + x1) / 2 - 165},${midY - 268})">${emblemSvg(330, "p")}</g>
    <text x="${(x0 + x1) / 2 + 1.5}" y="${midY + 212 + 2.5}" text-anchor="middle" font-family="Bebas Neue" font-size="56" letter-spacing="9.5" fill="#000" opacity="0.7">TRANSFERPACKS</text>
    <text x="${(x0 + x1) / 2}" y="${midY + 212}" text-anchor="middle" font-family="Bebas Neue" font-size="56" letter-spacing="9.5" fill="url(#ev)">TRANSFERPACKS</text>
    <rect x="${(x0 + x1) / 2 - 36}" y="${midY + 240}" width="72" height="3" fill="url(#pg)"/>
    <path d="${shape}" fill="none" stroke="url(#pg)" stroke-width="5" stroke-linejoin="round"/>
    <path d="${shape}" fill="none" stroke="#FFF1B8" stroke-width="1.2" opacity="0.7" transform="translate(0.8,0.8)" stroke-linejoin="round"/>`;
  const defs = `<defs>
    <linearGradient id="cyl" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#060504"/><stop offset="0.1" stop-color="#1A1408"/><stop offset="0.3" stop-color="#0B0905"/><stop offset="0.5" stop-color="#241B0B"/><stop offset="0.7" stop-color="#0B0905"/><stop offset="0.9" stop-color="#1A1408"/><stop offset="1" stop-color="#060504"/></linearGradient>
    <linearGradient id="pg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#8C6D1F"/><stop offset="0.25" stop-color="${TP.goldLight}"/><stop offset="0.5" stop-color="${TP.gold}"/><stop offset="0.75" stop-color="#FFF1B8"/><stop offset="1" stop-color="#7A5C16"/></linearGradient>
    <linearGradient id="ev" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#FFF4C4"/><stop offset="0.55" stop-color="#E2BC52"/><stop offset="1" stop-color="#A07E26"/></linearGradient>
    <linearGradient id="sealg" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#5E4510"/><stop offset="0.18" stop-color="#C79B2E"/><stop offset="0.4" stop-color="#F3D678"/><stop offset="0.55" stop-color="#B8912C"/><stop offset="0.8" stop-color="#E5C25A"/><stop offset="1" stop-color="#5A420E"/></linearGradient>
    <pattern id="ridge" width="9" height="${crimp}" patternUnits="userSpaceOnUse" x="${x0 - 14}"><rect width="3.4" height="${crimp}" fill="#1B1303" opacity="0.5"/><rect x="3.4" width="1.3" height="${crimp}" fill="#FFF1B8" opacity="0.4"/></pattern>
    <linearGradient id="sealshadeT" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#000" stop-opacity="0.35"/><stop offset="0.4" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity="0.45"/></linearGradient>
    <linearGradient id="sealshadeB" x1="0" y1="1" x2="0" y2="0"><stop offset="0" stop-color="#000" stop-opacity="0.35"/><stop offset="0.4" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity="0.45"/></linearGradient>
    <linearGradient id="edgeL" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#000" stop-opacity="0.6"/><stop offset="1" stop-color="#000" stop-opacity="0"/></linearGradient>
    <linearGradient id="edgeR" x1="1" y1="0" x2="0" y2="0"><stop offset="0" stop-color="#000" stop-opacity="0.6"/><stop offset="1" stop-color="#000" stop-opacity="0"/></linearGradient>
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
  <defs><linearGradient id="b" gradientUnits="userSpaceOnUse" x1="${cx - 130}" y1="0" x2="${cx + 130}" y2="0"><stop offset="0" stop-color="#FFE9A0" stop-opacity="0"/><stop offset="0.42" stop-color="#FFF4D0" stop-opacity="0.34"/><stop offset="0.5" stop-color="#fff" stop-opacity="0.62"/><stop offset="0.58" stop-color="#FFF4D0" stop-opacity="0.3"/><stop offset="1" stop-color="#FFE9A0" stop-opacity="0"/></linearGradient><clipPath id="c"><path d="${shape}"/></clipPath><filter id="bl"><feGaussianBlur stdDeviation="2"/></filter></defs>
  <g clip-path="url(#c)" filter="url(#bl)"><polygon points="${poly(130)}" fill="url(#b)"/><polygon points="${poly(7)}" fill="#fff" opacity="0.5"/></g></svg>`),
    );
  }
  return out;
}

// --- card back --------------------------------------------------------------------------------------------------------

/**
 * The back of the card, same silhouette and gold foil frame as the front: guilloche of hexagon rings and fine rays, the big emblem
 * in the middle, the handle engraved under it and a small line inviting the follow. Same canvas and position as the card layer.
 */
export function cardBackLayer(handle: string): Drawn {
  const { w, h: hh } = CARD;
  const cw = w + 2 * GLOW_PAD;
  const ch = hh + 2 * GLOW_PAD;
  const cx = w / 2;
  const ey = 484;
  const S = 330;
  const rings = [250, 320, 390, 460, 530]
    .map((r, i) => `<polygon points="${hexAt(cx, ey, r)}" fill="none" stroke="${TP.gold}" stroke-width="${i === 0 ? 2.4 : 1.4}" opacity="${(0.34 - i * 0.05).toFixed(2)}" stroke-linejoin="round"/>`)
    .join("");
  const rays = Array.from({ length: 48 }, (_v, i) => {
    const a = (i / 48) * TAU;
    return `<line x1="${(cx + Math.cos(a) * 200).toFixed(1)}" y1="${(ey + Math.sin(a) * 200).toFixed(1)}" x2="${(cx + Math.cos(a) * 760).toFixed(1)}" y2="${(ey + Math.sin(a) * 760).toFixed(1)}" stroke="${TP.goldLight}" stroke-width="1" opacity="${i % 2 ? 0.05 : 0.09}"/>`;
  }).join("");
  const nameY = ey + S / 2 + 118;
  const handleText = handle.toUpperCase();
  const emboss = (txt: string, y: number, size: number, ls: number) =>
    `<text x="${cx + 2}" y="${y + 3}" text-anchor="middle" font-family="Bebas Neue" font-size="${size}" letter-spacing="${ls}" fill="#000" opacity="0.75">${txt}</text>
     <text x="${cx - 1.2}" y="${y - 1.4}" text-anchor="middle" font-family="Bebas Neue" font-size="${size}" letter-spacing="${ls}" fill="#FFF1B8" opacity="0.55">${txt}</text>
     <text x="${cx}" y="${y}" text-anchor="middle" font-family="Bebas Neue" font-size="${size}" letter-spacing="${ls}" fill="url(#ev)">${txt}</text>`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${cw}" height="${ch}" viewBox="0 0 ${cw} ${ch}">
  <defs>
    ${FRAME_DEFS}
    <linearGradient id="ev" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#FFF4C4"/><stop offset="0.55" stop-color="#E2BC52"/><stop offset="1" stop-color="#A07E26"/></linearGradient>
    <radialGradient id="bk" cx="${cx}" cy="${ey}" r="720" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#2A2008"/><stop offset="0.45" stop-color="#14100A"/><stop offset="1" stop-color="#070604"/></radialGradient>
    <radialGradient id="halo" cx="${cx}" cy="${ey}" r="300" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="${TP.goldLight}" stop-opacity="0.35"/><stop offset="1" stop-color="${TP.gold}" stop-opacity="0"/></radialGradient>
    <pattern id="lat" width="44" height="44" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="44" height="1.4" fill="${TP.gold}" opacity="0.09"/><rect width="1.4" height="44" fill="${TP.gold}" opacity="0.09"/></pattern>
  </defs>
  <g transform="translate(${GLOW_PAD},${GLOW_PAD})">
    <path d="${OUTER}" fill="#000" opacity="0.8" filter="url(#sh)" transform="translate(0,38)"/>
    <path d="${OUTER}" fill="none" stroke="${TP.gold}" stroke-width="8" opacity="0.5" filter="url(#gl)" stroke-linejoin="round"/>
    <path d="${OUTER}" fill="url(#gold)" stroke-linejoin="round"/>
    <g clip-path="url(#ring)"><rect width="${w}" height="${hh}" filter="url(#brush)" opacity="0.32"/></g>
    <path d="${OUTER}" fill="none" stroke="#FFF6D2" stroke-width="2" opacity="0.85" stroke-linejoin="round"/>
    <path d="${INNER}" fill="url(#bk)"/>
    <g clip-path="url(#inner)">
      <rect width="${w}" height="${hh}" fill="url(#lat)"/>
      ${rays}${rings}
      <rect width="${w}" height="${hh}" fill="url(#halo)"/>
    </g>
    <path d="${INNER}" fill="none" stroke="#2A1F06" stroke-width="3.5" opacity="0.9" stroke-linejoin="round"/>
    <path d="${INNER}" fill="none" stroke="#FFE9A0" stroke-width="1.4" opacity="0.5" stroke-linejoin="round" transform="translate(1.6,1.6)"/>
    <g transform="translate(${cx - S / 2},${ey - S / 2})">${emblemSvg(S, "b")}</g>
    ${emboss(handleText, nameY, 92, 7)}
    <rect x="${cx - 90}" y="${nameY + 36}" width="180" height="2.5" fill="url(#gold)" opacity="0.9"/>
    <polygon points="${cx},${nameY + 28} ${cx + 8},${nameY + 37} ${cx},${nameY + 46} ${cx - 8},${nameY + 37}" fill="url(#ev)"/>
    ${emboss("FOLLOW FOR THE NEXT PACK", nameY + 100, 38, 9).replace(/font-family="Bebas Neue"/g, 'font-family="Figtree" font-weight="700"').replace(/font-size="38"/g, 'font-size="25"')}
    ${star(cx - 330, ey - 330, 12, TP.goldLight, 0.7)}${star(cx + 330, ey + 300, 10, TP.goldLight, 0.55)}${star(cx - 300, hh - 120, 9, TP.goldLight, 0.5)}
  </g>
</svg>`;
  return { buf: svgPng(svg), x: CARD.x - GLOW_PAD, y: CARD.y - GLOW_PAD, w: cw, h: ch };
}

// --- headline plate ---------------------------------------------------------------------------------------------------

export const PLATE = { y: CARD.y + CARD.h + 34, h: 92 };

/** Short headline engraved in gold foil on a dark chamfered plate, centred under the card on the card axis. */
export async function headlinePlateLayer(headline: string): Promise<Drawn & { text: string }> {
  const text = headline.toUpperCase().replace(/\s+/g, " ").trim();
  const ls = 3;
  let size = 58;
  let tw = 0;
  for (const s of [58, 54, 50, 46, 42, 38]) {
    size = s;
    const probe = svgPng(`<svg xmlns="http://www.w3.org/2000/svg" width="1400" height="120"><text x="700" y="90" text-anchor="middle" font-family="Bebas Neue" font-size="${s}" letter-spacing="${ls}" fill="#fff">${text}</text></svg>`);
    tw = await inkWidth(probe);
    if (tw + 2 * 46 <= CARD.w - 24) break;
  }
  const pw = Math.min(CARD.w - 24, tw + 2 * 46);
  const px = (CARD.w - pw) / 2;
  const py = 6;
  const ph = PLATE.h - 12;
  const c = 16;
  const plate = `M${px + c},${py} H${px + pw - c} L${px + pw},${py + c} V${py + ph - c} L${px + pw - c},${py + ph} H${px + c} L${px},${py + ph - c} V${py + c} Z`;
  const ty = py + ph / 2 + size * 0.33;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${CARD.w}" height="${PLATE.h}" viewBox="0 0 ${CARD.w} ${PLATE.h}">
  <defs>
    <linearGradient id="pf" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#17120A"/><stop offset="1" stop-color="#070605"/></linearGradient>
    <linearGradient id="pgd" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#8C6D1F"/><stop offset="0.25" stop-color="#F7DE8C"/><stop offset="0.5" stop-color="#C9A02F"/><stop offset="0.75" stop-color="#FFF1B8"/><stop offset="1" stop-color="#7A5C16"/></linearGradient>
    <linearGradient id="tx" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#FFF4C4"/><stop offset="0.5" stop-color="#E8C65A"/><stop offset="1" stop-color="#A5832A"/></linearGradient>
    <filter id="ds" x="-10%" y="-30%" width="120%" height="170%"><feDropShadow dx="0" dy="6" stdDeviation="7" flood-color="#000" flood-opacity="0.7"/></filter>
  </defs>
  <g filter="url(#ds)"><path d="${plate}" fill="url(#pf)"/></g>
  <path d="${plate}" fill="none" stroke="url(#pgd)" stroke-width="3.2" stroke-linejoin="round"/>
  <path d="${plate}" fill="none" stroke="#FFF1B8" stroke-width="1" opacity="0.35" transform="translate(0,1.5)" stroke-linejoin="round"/>
  <polygon points="${px + 22},${py + ph / 2} ${px + 30},${py + ph / 2 - 6} ${px + 38},${py + ph / 2} ${px + 30},${py + ph / 2 + 6}" fill="url(#pgd)"/>
  <polygon points="${px + pw - 22},${py + ph / 2} ${px + pw - 30},${py + ph / 2 - 6} ${px + pw - 38},${py + ph / 2} ${px + pw - 30},${py + ph / 2 + 6}" fill="url(#pgd)"/>
  <text x="${CARD.w / 2 + 1}" y="${ty + 3}" text-anchor="middle" font-family="Bebas Neue" font-size="${size}" letter-spacing="${ls}" fill="#000" opacity="0.7">${text}</text>
  <text x="${CARD.w / 2}" y="${ty}" text-anchor="middle" font-family="Bebas Neue" font-size="${size}" letter-spacing="${ls}" fill="url(#tx)">${text}</text>
</svg>`;
  return { buf: svgPng(svg), x: CARD.x, y: PLATE.y, w: CARD.w, h: PLATE.h, text };
}

