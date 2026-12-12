// 1080x1350 news card. satori (HTML/CSS subset -> SVG) + resvg (SVG -> PNG) + sharp (-> JPEG).
// No headless browser: a render takes about a second, so a whole run stays well under 3 minutes.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Resvg } from "@resvg/resvg-js";
import satori from "satori";
import sharp from "sharp";
import { REPO_ROOT } from "../config.js";
import type { Club } from "../data/lexicon.js";
import type { TagKind } from "../types.js";
import { fold } from "../util/text.js";

export interface Brand {
  name: string;
  handle: string;
  accent: string;
  background: string;
  tagLabels: Record<TagKind, string>;
}

export interface CardInput {
  tag: TagKind;
  headline: string;
  summary: string;
  /** "Source: Football365 · Fabrizio Romano" */
  sourceLine: string;
  /** Local photo path. Published posts always have one; without it only a preview (allowTypographic) can render. */
  photoPath?: string;
  /** Preview and design tests only. The pipeline never sets this: a post without a photo is not published. */
  allowTypographic?: boolean;
  /** "Photo: <author>, <license>, Wikimedia Commons" */
  photoCredit?: string;
  club?: Club;
  /** Surname of the person the headline is about ("De Bruyne"); those words are set in the accent color. */
  highlight?: string;
  brand: Brand;
}

export const W = 1080;
export const H = 1350;
const PHOTO_H = 880;

const fontFile = (f: string) => readFileSync(resolve(REPO_ROOT, "assets/fonts", f));
let fontsCache: { name: string; data: Buffer; weight: 400 | 500 | 600 | 700; style: "normal" }[] | undefined;
// Bebas Neue (headline, wordmark) and Figtree (everything else), both SIL OFL, in assets/fonts with their licenses.
const fonts = () =>
  (fontsCache ??= [
    { name: "Bebas Neue", data: fontFile("BebasNeue-Regular.ttf"), weight: 400, style: "normal" },
    { name: "Figtree", data: fontFile("Figtree-Medium.ttf"), weight: 500, style: "normal" },
    { name: "Figtree", data: fontFile("Figtree-SemiBold.ttf"), weight: 600, style: "normal" },
    { name: "Figtree", data: fontFile("Figtree-Bold.ttf"), weight: 700, style: "normal" },
  ]);

type Style = Record<string, string | number>;
type El = { type: string; props: { style?: Style; children?: unknown; [k: string]: unknown } };
const h = (type: string, style: Style, children?: unknown, extra: Record<string, unknown> = {}): El => ({ type, props: { style, children, ...extra } });

const lum = (hex: string): number => {
  const n = parseInt(hex.slice(1), 16);
  const c = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
};

const mix = (a: string, b: string, t: number): string => {
  const pa = parseInt(a.slice(1), 16);
  const pb = parseInt(b.slice(1), 16);
  const ch = (s: number) => Math.round(((pa >> s) & 255) * (1 - t) + ((pb >> s) & 255) * t);
  return `#${[16, 8, 0].map((s) => ch(s).toString(16).padStart(2, "0")).join("")}`;
};

/** Photo cards leave room for the picture; typographic cards let the headline fill the space. Bebas capitals are ~0.42em wide. */
export function headlineSize(text: string, hasPhoto = true): number {
  const n = text.length;
  const tier = hasPhoto ? (n <= 26 ? 170 : n <= 40 ? 140 : n <= 54 ? 120 : 104) : n <= 26 ? 220 : n <= 40 ? 180 : n <= 54 ? 150 : 124;
  // The longest word must fit the 952px text column.
  const longest = Math.max(...text.split(/\s+/).map((w) => w.length));
  return Math.min(tier, Math.floor(940 / (longest * 0.46)));
}

/** Dark base color + glow derived from the club colors (no crest, colors only). */
export function palette(club: Club | undefined, brand: Brand) {
  if (!club) return { base: "#161A22", glow: brand.accent };
  const [a, b] = [club.colors.primary, club.colors.secondary];
  const dark = lum(a) <= lum(b) ? a : b;
  const light = dark === a ? b : a;
  // Near-white/near-black pairs: keep it graphite.
  const base = lum(dark) < 0.03 ? "#1E212A" : mix(dark, "#000000", 0.2);
  return { base, glow: mix(light, dark, 0.15) };
}

async function photoDataUri(path: string): Promise<string> {
  const meta = await sharp(path).rotate().metadata();
  // Tall portraits: heads are in the top third, so crop from the top. Otherwise let sharp find the busiest area.
  const tall = (meta.height ?? 0) / (meta.width ?? 1) > 1.2;
  const buf = await sharp(path)
    .rotate()
    .resize(W, PHOTO_H, { fit: "cover", position: tall ? "top" : sharp.strategy.attention })
    .modulate({ saturation: 0.92, brightness: 0.95 })
    .jpeg({ quality: 88 })
    .toBuffer();
  return `data:image/jpeg;base64,${buf.toString("base64")}`;
}

function typographicBackdrop(p: ReturnType<typeof palette>, big: string): El {
  return h(
    "div",
    {
      position: "absolute",
      left: 0,
      top: 0,
      width: W,
      height: PHOTO_H,
      display: "flex",
      overflow: "hidden",
      backgroundImage: `linear-gradient(150deg, ${mix(p.base, p.glow, 0.35)} 0%, ${p.base} 62%, #0B0D10 100%)`,
    },
    [
      // diagonal pinstripes
      h("div", {
        position: "absolute",
        left: -200,
        top: -200,
        width: W + 400,
        height: PHOTO_H + 400,
        backgroundImage: `repeating-linear-gradient(115deg, rgba(255,255,255,0.055) 0px, rgba(255,255,255,0.055) 3px, rgba(255,255,255,0) 3px, rgba(255,255,255,0) 46px)`,
      }),
      // oversized club word, faded
      h("div", { position: "absolute", left: -30, top: 150, display: "flex", fontFamily: "Bebas Neue", fontSize: 420, lineHeight: 1, color: "rgba(255,255,255,0.07)", whiteSpace: "nowrap", transform: "rotate(-8deg)" }, big),
      h("div", { position: "absolute", right: -120, top: 120, width: 560, height: 560, borderRadius: 280, backgroundImage: `radial-gradient(circle, ${p.glow}55 0%, ${p.glow}00 70%)` }),
    ],
  );
}

const sameWord = (word: string, target: string) => {
  const w = fold(word).replace(/[^a-z0-9]/g, "");
  return target.split(/\s+/).some((part) => {
    const t = fold(part).replace(/[^a-z0-9]/g, "");
    return t.length >= 2 && (w === t || w === `${t}s`);
  });
};

/** Headline as one flex row of words, so the subject's surname (all its words, e.g. "De Bruyne") can take the accent color. */
function headlineEl(text: string, size: number, lineHeight: number, accent: string, highlight?: string): El {
  const words = text.split(/\s+/).filter(Boolean);
  return h(
    "div",
    { display: "flex", flexWrap: "wrap", columnGap: Math.round(size * 0.2), fontFamily: "Bebas Neue", fontSize: size, lineHeight, letterSpacing: 1, textShadow: "0 4px 24px rgba(0,0,0,0.5)" },
    words.map((w) => h("div", { display: "flex", color: highlight && sameWord(w, highlight) ? accent : "#FFFFFF" }, w)),
  );
}

export function buildTree(c: CardInput, photoUri?: string): El {
  const { brand } = c;
  const p = palette(c.club, brand);
  const headline = c.headline.toUpperCase();
  const size = headlineSize(headline, !!photoUri);
  const bigWord = (c.club?.name ?? brand.name).toUpperCase().split(" ")[0];

  const backdrop = photoUri
    ? h("div", { position: "absolute", left: 0, top: 0, width: W, height: PHOTO_H, display: "flex" }, [
        h("img", { width: W, height: PHOTO_H, objectFit: "cover" }, undefined, { src: photoUri, width: W, height: PHOTO_H }),
      ])
    : typographicBackdrop(p, bigWord);

  return h(
    "div",
    { width: W, height: H, display: "flex", flexDirection: "column", justifyContent: "flex-end", backgroundColor: brand.background, position: "relative", fontFamily: "Figtree" },
    [
      backdrop,
      // fade the photo into the dark lower half and darken the very top so the brand row stays legible
      h("div", {
        position: "absolute",
        left: 0,
        top: 0,
        width: W,
        height: PHOTO_H + 4,
        backgroundImage: `linear-gradient(to bottom, rgba(11,13,16,0.65) 0%, rgba(11,13,16,0) 20%, rgba(11,13,16,0) 38%, rgba(11,13,16,0.72) 72%, ${brand.background} 100%)`,
      }),
      // top row: wordmark left, tag pill right
      h("div", { position: "absolute", left: 64, right: 64, top: 52, display: "flex", justifyContent: "space-between", alignItems: "center" }, [
        h("div", { display: "flex", alignItems: "center" }, [
          h("div", { display: "flex", width: 14, height: 14, borderRadius: 7, backgroundColor: brand.accent, marginRight: 14 }),
          h("div", { display: "flex", fontFamily: "Bebas Neue", fontSize: 58, lineHeight: 1, color: "#FFFFFF", letterSpacing: 3 }, brand.name.toUpperCase()),
          h("div", { display: "flex", marginLeft: 12, marginTop: 8, fontFamily: "Figtree", fontWeight: 600, fontSize: 22, color: "rgba(255,255,255,0.75)", letterSpacing: 5 }, "FOOTBALL"),
        ]),
        h(
          "div",
          { display: "flex", alignItems: "center", backgroundColor: brand.accent, color: "#0B0D10", fontFamily: "Figtree", fontWeight: 700, fontSize: 28, letterSpacing: 3, padding: "11px 24px", borderRadius: 999 },
          brand.tagLabels[c.tag],
        ),
      ]),
      // text block
      h("div", { position: "absolute", left: 0, right: 0, bottom: 0, display: "flex", flexDirection: "column", padding: "0 64px 54px 64px" }, [
        h("div", { display: "flex", width: 96, height: 8, borderRadius: 4, backgroundColor: brand.accent, marginBottom: 28 }),
        headlineEl(headline, size, photoUri ? 1.02 : 1, brand.accent, c.highlight),
        h("div", { display: "flex", marginTop: photoUri ? 28 : 44, fontFamily: "Figtree", fontWeight: 500, fontSize: 36, lineHeight: 1.3, color: "#C9CDD6", lineClamp: 4 }, c.summary),
        h("div", { display: "flex", marginTop: 34, paddingTop: 22, borderTop: "2px solid rgba(255,255,255,0.16)", justifyContent: "space-between", alignItems: "center" }, [
          h("div", { display: "flex", fontFamily: "Figtree", fontWeight: 600, fontSize: 28, color: "#FFFFFF" }, c.sourceLine),
          h("div", { display: "flex", fontFamily: "Figtree", fontWeight: 700, fontSize: 28, color: brand.accent }, brand.handle),
        ]),
        c.photoCredit
          ? h("div", { display: "flex", marginTop: 14, fontFamily: "Figtree", fontWeight: 500, fontSize: 21, color: "#8A8F9B" }, c.photoCredit)
          : h("div", { display: "flex", height: 0 }),
      ]),
    ],
  );
}

export async function renderCard(c: CardInput): Promise<Buffer> {
  if (!c.photoPath && !c.allowTypographic) throw new Error("renderCard: every post needs a photo (typographic cards are previews only)");
  const photoUri = c.photoPath ? await photoDataUri(c.photoPath) : undefined;
  const svg = await satori(buildTree(c, photoUri) as never, { width: W, height: H, fonts: fonts() });
  const png = new Resvg(svg, { fitTo: { mode: "width", value: W } }).render().asPng();
  // Instagram wants JPEG. 4:5 at 1080x1350 is the largest feed portrait size.
  return sharp(png).jpeg({ quality: 90, mozjpeg: true }).toBuffer();
}

export function loadBrand(): Brand {
  return JSON.parse(readFileSync(resolve(REPO_ROOT, "brand/brand.json"), "utf8")) as Brand;
}
