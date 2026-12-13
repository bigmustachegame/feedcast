// Original club badges for the transfer card: a generic shield in the club's colours with its short code. Real crests are trademarks and
// their image files are mostly not free, so none is used or imitated: the shield shape is the same for every club and the colours/code
// come from the small table below. Unknown clubs get a neutral gold shield and a three-letter code made from the name.

import { fold } from "../util/text.js";

export interface BadgeSpec {
  code: string;
  /** Upper part of the shield. */
  primary: string;
  /** Lower part. */
  secondary: string;
}

// [folded name fragments], code, primary, secondary. Colours are the clubs' well-known kit colours (colours are not protected).
const CLUBS: [string[], string, string, string][] = [
  [["ac milan", "milan"], "ACM", "#E30613", "#111111"],
  [["inter", "internazionale"], "INT", "#0A3C8C", "#111111"],
  [["juventus"], "JUV", "#111111", "#F2F2F2"],
  [["napoli"], "NAP", "#12A0D7", "#0B5C8C"],
  [["roma"], "ROM", "#8E1F2F", "#F0A30A"],
  [["lazio"], "LAZ", "#8FCDEB", "#FFFFFF"],
  [["atalanta"], "ATA", "#1E71B8", "#111111"],
  [["fiorentina"], "FIO", "#5B2A86", "#FFFFFF"],
  [["manchester city", "man city"], "MCI", "#6CABDD", "#1C2C5B"],
  [["manchester united", "man united", "man utd"], "MUN", "#DA291C", "#FBE122"],
  [["liverpool"], "LIV", "#C8102E", "#00B2A9"],
  [["arsenal"], "ARS", "#EF0107", "#FFFFFF"],
  [["chelsea"], "CHE", "#034694", "#FFFFFF"],
  [["tottenham", "spurs"], "TOT", "#132257", "#FFFFFF"],
  [["newcastle"], "NEW", "#111111", "#FFFFFF"],
  [["aston villa"], "AVL", "#670E36", "#95BFE5"],
  [["west ham"], "WHU", "#7A263A", "#1BB1E7"],
  [["brighton"], "BHA", "#0057B8", "#FFFFFF"],
  [["real madrid"], "RMA", "#FFFFFF", "#FEBE10"],
  [["barcelona"], "BAR", "#A50044", "#004D98"],
  [["atletico"], "ATM", "#CB3524", "#272E61"],
  [["sevilla"], "SEV", "#FFFFFF", "#D4001F"],
  [["valencia"], "VAL", "#FFFFFF", "#111111"],
  [["villarreal"], "VIL", "#FBE122", "#005187"],
  [["real sociedad"], "RSO", "#0067B1", "#FFFFFF"],
  [["bayern"], "FCB", "#DC052D", "#0066B2"],
  [["dortmund"], "BVB", "#FDE100", "#111111"],
  [["leverkusen"], "B04", "#E32221", "#111111"],
  [["rb leipzig", "leipzig"], "RBL", "#DD0741", "#FFFFFF"],
  [["frankfurt"], "SGE", "#111111", "#E1000F"],
  [["paris saint-germain", "paris saint germain", "psg"], "PSG", "#004170", "#DA291C"],
  [["marseille"], "OM", "#2FAEE0", "#FFFFFF"],
  [["monaco"], "ASM", "#E51B22", "#FFFFFF"],
  [["lille"], "LIL", "#E01E13", "#24216A"],
  [["lyon"], "OL", "#1B3C8C", "#DA291C"],
  [["sporting cp", "sporting"], "SCP", "#00833E", "#FFFFFF"],
  [["benfica"], "SLB", "#E30613", "#FFFFFF"],
  [["porto"], "FCP", "#00428C", "#FFFFFF"],
  [["braga"], "SCB", "#E30613", "#FFFFFF"],
  [["ajax"], "AJA", "#D2122E", "#FFFFFF"],
  [["psv"], "PSV", "#ED1C24", "#FFFFFF"],
  [["feyenoord"], "FEY", "#E4002B", "#FFFFFF"],
  [["galatasaray"], "GS", "#FDB913", "#A90432"],
  [["fenerbahce"], "FB", "#FFED00", "#00205B"],
  [["besiktas"], "BJK", "#111111", "#FFFFFF"],
  [["trabzonspor"], "TS", "#7B1D3A", "#6CC2EE"],
  [["al hilal"], "HIL", "#0A4DA2", "#FFFFFF"],
  [["al nassr"], "NAS", "#FFD400", "#0B2A6B"],
  [["al ittihad"], "ITT", "#FFD400", "#111111"],
  [["celtic"], "CEL", "#16974B", "#FFFFFF"],
  [["rangers"], "RAN", "#1B458F", "#FFFFFF"],
];

const STOP = new Set(["fc", "cf", "ac", "as", "sc", "afc", "club", "de", "the", "sk", "s.k", "football"]);

export function clubBadge(name: string): BadgeSpec {
  const n = fold(name).replace(/[^a-z0-9 -]/g, " ").replace(/\s+/g, " ").trim();
  for (const [keys, code, primary, secondary] of CLUBS) {
    if (keys.some((k) => n === k || n.includes(k))) return { code, primary, secondary };
  }
  const words = n.split(/[ -]/).filter((w) => w && !STOP.has(w));
  const code = (words.length > 1 ? words.slice(0, 3).map((w) => w[0]).join("") : (words[0] ?? "FC").slice(0, 3)).toUpperCase();
  return { code, primary: "#3A3A3A", secondary: "#D4AF37" };
}

const TEXT_ON = (hex: string) => {
  const n = parseInt(hex.slice(1), 16);
  const l = (0.2126 * ((n >> 16) & 255) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255)) / 255;
  return l > 0.62 ? "#111111" : "#FFFFFF";
};

export const BADGE = { w: 72, h: 86 };

/** SVG fragment of the badge at (0,0), size BADGE. Needs the Bebas Neue font for the code (resvg fontFiles). `id` keeps gradient ids unique. */
export function badgeSvg(spec: BadgeSpec, id: string, gold = "#D4AF37"): string {
  const { w, h } = BADGE;
  const shield = `M10,0 H${w - 10} L${w},12 V${h * 0.5} Q${w},${h * 0.8} ${w / 2},${h} Q0,${h * 0.8} 0,${h * 0.5} V12 Z`;
  const ink = TEXT_ON(spec.primary);
  const fs = spec.code.length > 2 ? 30 : 36;
  return `<defs>
    <clipPath id="bc${id}"><path d="${shield}"/></clipPath>
    <linearGradient id="bg${id}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#fff" stop-opacity="0.38"/><stop offset="0.45" stop-color="#fff" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity="0.22"/></linearGradient>
  </defs>
  <g clip-path="url(#bc${id})"><rect width="${w}" height="${h}" fill="${spec.secondary}"/><polygon points="0,0 ${w},0 ${w},${h * 0.58} 0,${h * 0.74}" fill="${spec.primary}"/><rect width="${w}" height="${h}" fill="url(#bg${id})"/></g>
  <path d="${shield}" fill="none" stroke="${gold}" stroke-width="3.5" stroke-linejoin="round"/>
  <text x="${w / 2}" y="${h * 0.5 + fs * 0.34}" text-anchor="middle" font-family="Bebas Neue" font-size="${fs}" letter-spacing="1" fill="${ink}" stroke="${ink === "#FFFFFF" ? "#000" : "#fff"}" stroke-opacity="0.55" stroke-width="3" paint-order="stroke">${spec.code}</text>`;
}
