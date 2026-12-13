// Brand of the @transferpacks page. Palette from the official logo (brand/transferpacks/logo.jpeg): white, amber, yellow and a cyan
// accent on black; the foil frames lean toward the logo's amber. Bebas Neue + Figtree for text (same fonts as the news pages).
// Deliberately no lime: that is the @swapsfootball accent. Logo files are derived by scripts/make-transferpacks-brand.ts.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { REPO_ROOT } from "../config.js";
import type { Brand } from "./card.js";

export const TP = {
  black: "#0A0A0A",
  /** Logo amber (the PACKS letters), used for text, rules and foil. */
  gold: "#F0A800",
  goldLight: "#F6CE55",
  goldDeep: "#8E5E06",
  amber2: "#F0C000",
  /** Logo arrow: yellow into cyan. The cyan is the accent: use it sparingly. */
  yellow: "#F0F018",
  cyan: "#18F0F0",
};

export const LOGO_DIR = resolve(REPO_ROOT, "brand/transferpacks");
export type LogoKind = "full" | "emblem" | "wordmark";
const LOGO_FILES: Record<LogoKind, string> = { full: "logo-full.png", emblem: "emblem.png", wordmark: "wordmark.png" };

/** A transparent logo PNG (emblem + wordmark, the shield with the arrow, or the wordmark) with its pixel size. */
export function logoImage(kind: LogoKind): { buf: Buffer; w: number; h: number; uri: string } {
  const file = resolve(LOGO_DIR, LOGO_FILES[kind]);
  let buf: Buffer;
  try {
    buf = readFileSync(file);
  } catch {
    throw new Error(`missing ${file}: run npx tsx scripts/make-transferpacks-brand.ts`);
  }
  return { buf, w: buf.readUInt32BE(16), h: buf.readUInt32BE(20), uri: `data:image/png;base64,${buf.toString("base64")}` };
}

export const TRANSFERPACKS: Brand = {
  name: "Transfer Packs",
  handle: "@transferpacks",
  accent: TP.gold,
  background: TP.black,
  tagLabels: { transfer: "TRANSFER", official: "OFFICIAL", report: "REPORT", injury: "INJURY", match: "MATCH", news: "NEWS" },
};

/** What the voice says: the brand name as people say it ("Transfer Packs", two words). */
export const SPOKEN_NAME = "Transfer Packs";
