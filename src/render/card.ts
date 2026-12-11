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
  /** "Kaynak: Football365 · Fabrizio Romano" */
  sourceLine: string;
  /** Local photo path. Absent = typographic card. */
  photoPath?: string;
  /** "Foto: <author>, <license>, Wikimedia Commons" */
  photoCredit?: string;
  club?: Club;
  brand: Brand;
}

export const W = 1080;
export const H = 1350;
const PHOTO_H = 880;

const fontFile = (f: string) => readFileSync(resolve(REPO_ROOT, "assets/fonts", f));
let fontsCache: { name: string; data: Buffer; weight: 400 | 500 | 600 | 700; style: "normal" }[] | undefined;
const fonts = () =>
  (fontsCache ??= [
    { name: "Anton", data: fontFile("Anton-Regular.ttf"), weight: 400, style: "normal" },
    { name: "Barlow Condensed", data: fontFile("BarlowCondensed-Bold.ttf"), weight: 700, style: "normal" },
    { name: "Barlow Condensed", data: fontFile("BarlowCondensed-SemiBold.ttf"), weight: 600, style: "normal" },
    { name: "Barlow Semi Condensed", data: fontFile("BarlowSemiCondensed-Medium.ttf"), weight: 500, style: "normal" },
    { name: "Barlow Semi Condensed", data: fontFile("BarlowSemiCondensed-Bold.ttf"), weight: 700, style: "normal" },
  ]);

type Style = Record<string, string | number>;
type El = { type: string; props: { style?: Style; children?: unknown; [k: string]: unknown } };
const h = (type: string, style: Style, children?: unknown, extra: Record<string, unknown> = {}): El => ({ type, props: { style, children, ...extra } });

const TAG_COLORS: Record<TagKind, { bg: string; fg: string }> = {
  breaking: { bg: "#E5202E", fg: "#FFFFFF" },
  official: { bg: "#1FBF63", fg: "#06150C" },
  hereWeGo: { bg: "ACCENT", fg: "#0A0A0E" },
  transfer: { bg: "ACCENT", fg: "#0A0A0E" },
  rumour: { bg: "#FF8A1F", fg: "#1A0E00" },
  news: { bg: "#E6E8F0", fg: "#0A0A0E" },
};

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

/** Turkish-aware uppercase (i -> İ, ı -> I). */
export const upperTr = (s: string): string => s.toLocaleUpperCase("tr-TR");

/** Photo cards leave room for the picture; typographic cards let the headline fill the space. */
export function headlineSize(text: string, hasPhoto = true): number {
  const n = text.length;
  const tier = hasPhoto ? (n <= 26 ? 138 : n <= 40 ? 116 : n <= 54 ? 100 : 88) : n <= 26 ? 184 : n <= 40 ? 152 : n <= 54 ? 128 : 108;
  // Anton capitals are ~0.5em wide: the longest word must fit the 950px text column.
  const longest = Math.max(...text.split(/\s+/).map((w) => w.length));
  return Math.min(tier, Math.floor(930 / (longest * 0.5)));
}

/** Dark base color + bright highlight derived from the club colors (no crest, colors only). */
export function palette(club: Club | undefined, brand: Brand) {
  if (!club) return { base: "#1B1F2E", glow: brand.accent, highlight: brand.accent };
  const [a, b] = [club.colors.primary, club.colors.secondary];
  const dark = lum(a) <= lum(b) ? a : b;
  const light = dark === a ? b : a;
  // Near-white/near-black pairs (Beşiktaş): keep it graphite with a white highlight.
  const base = lum(dark) < 0.03 ? "#20222C" : mix(dark, "#000000", 0.18);
  return { base, glow: mix(light, dark, 0.15), highlight: lum(light) > 0.1 ? light : brand.accent };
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
      backgroundImage: `linear-gradient(150deg, ${mix(p.base, p.glow, 0.35)} 0%, ${p.base} 62%, #0A0A0E 100%)`,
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
      h("div", { position: "absolute", left: -30, top: 150, display: "flex", fontFamily: "Anton", fontSize: 360, lineHeight: 1, color: "rgba(255,255,255,0.09)", whiteSpace: "nowrap", transform: "rotate(-8deg)" }, big),
      h("div", { position: "absolute", right: -120, top: 120, width: 560, height: 560, borderRadius: 280, backgroundImage: `radial-gradient(circle, ${p.glow}55 0%, ${p.glow}00 70%)` }),
    ],
  );
}

export function buildTree(c: CardInput, photoUri?: string): El {
  const { brand } = c;
  const p = palette(c.club, brand);
  const tag = TAG_COLORS[c.tag];
  const tagBg = tag.bg === "ACCENT" ? brand.accent : tag.bg;
  const headline = upperTr(c.headline);
  const size = headlineSize(headline, !!photoUri);
  const bigWord = upperTr(c.club?.name ?? brand.name).split(" ")[0];

  const backdrop = photoUri
    ? h("div", { position: "absolute", left: 0, top: 0, width: W, height: PHOTO_H, display: "flex" }, [
        h("img", { width: W, height: PHOTO_H, objectFit: "cover" }, undefined, { src: photoUri, width: W, height: PHOTO_H }),
      ])
    : typographicBackdrop(p, bigWord);

  return h(
    "div",
    { width: W, height: H, display: "flex", flexDirection: "column", justifyContent: "flex-end", backgroundColor: brand.background, position: "relative", fontFamily: "Barlow Semi Condensed" },
    [
      backdrop,
      // fade photo into the dark lower half + darken the very top for legibility of the tag row
      h("div", {
        position: "absolute",
        left: 0,
        top: 0,
        width: W,
        height: PHOTO_H + 4,
        backgroundImage: `linear-gradient(to bottom, rgba(10,10,14,0.62) 0%, rgba(10,10,14,0) 20%, rgba(10,10,14,0) 38%, rgba(10,10,14,0.72) 72%, ${brand.background} 100%)`,
      }),
      // colored accent bar along the left edge
      h("div", { position: "absolute", left: 0, top: 0, width: 14, height: H, backgroundColor: p.highlight }),
      // top row: tag + brand
      h("div", { position: "absolute", left: 64, right: 64, top: 56, display: "flex", justifyContent: "space-between", alignItems: "center" }, [
        h(
          "div",
          { display: "flex", alignItems: "center", backgroundColor: tagBg, color: tag.fg, fontFamily: "Anton", fontSize: 46, letterSpacing: 1.5, padding: "10px 26px 8px 26px", borderRadius: 6 },
          upperTr(brand.tagLabels[c.tag]),
        ),
        h("div", { display: "flex", fontFamily: "Barlow Condensed", fontWeight: 700, fontSize: 42, color: "#FFFFFF", letterSpacing: 1.2 }, upperTr(brand.name)),
      ]),
      // text block
      h("div", { position: "absolute", left: 0, right: 0, bottom: 0, display: "flex", flexDirection: "column", padding: "0 64px 54px 64px" }, [
        h("div", { display: "flex", width: 120, height: 10, backgroundColor: p.highlight, marginBottom: 26 }),
        h("div", { display: "flex", fontFamily: "Anton", fontSize: size, lineHeight: photoUri ? 1.14 : 1.1, color: "#FFFFFF", letterSpacing: 0.5, textShadow: "0 4px 24px rgba(0,0,0,0.55)" }, headline),
        h("div", { display: "flex", marginTop: photoUri ? 26 : 44, fontFamily: "Barlow Semi Condensed", fontWeight: 500, fontSize: 37, lineHeight: 1.26, color: "#D3D5E0", lineClamp: 4 }, c.summary),
        h("div", { display: "flex", marginTop: 34, paddingTop: 22, borderTop: "2px solid rgba(255,255,255,0.18)", justifyContent: "space-between", alignItems: "center" }, [
          h("div", { display: "flex", fontFamily: "Barlow Condensed", fontWeight: 700, fontSize: 33, color: "#FFFFFF", letterSpacing: 0.4 }, c.sourceLine),
          h("div", { display: "flex", fontFamily: "Barlow Condensed", fontWeight: 600, fontSize: 31, color: p.highlight }, brand.handle),
        ]),
        c.photoCredit
          ? h("div", { display: "flex", marginTop: 14, fontFamily: "Barlow Semi Condensed", fontWeight: 500, fontSize: 21, color: "#8D90A0" }, c.photoCredit)
          : h("div", { display: "flex", height: 0 }),
      ]),
    ],
  );
}

export async function renderCard(c: CardInput): Promise<Buffer> {
  const photoUri = c.photoPath ? await photoDataUri(c.photoPath) : undefined;
  const svg = await satori(buildTree(c, photoUri) as never, { width: W, height: H, fonts: fonts() });
  const png = new Resvg(svg, { fitTo: { mode: "width", value: W } }).render().asPng();
  // Instagram wants JPEG. 4:5 at 1080x1350 is the largest feed portrait size.
  return sharp(png).jpeg({ quality: 90, mozjpeg: true }).toBuffer();
}

export function loadBrand(): Brand {
  return JSON.parse(readFileSync(resolve(REPO_ROOT, "brand/brand.json"), "utf8")) as Brand;
}
