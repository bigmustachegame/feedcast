// The two colours of a club for the cutout duotone / game looks: Wikidata "official color" (P6364, hex from P465 of the colour item),
// else the colours sampled from the crest, else the lexicon's brand colours. Never throws: a plain dark and gold pair is the last resort.

import sharp from "sharp";
import { CLUBS } from "../data/lexicon.js";
import { findClubs } from "../ingest/score.js";
import type { Crest } from "../render/clubCrest.js";

export interface ClubColors {
  dark: string;
  light: string;
  via: "wikidata-P6364" | "crest" | "lexicon" | "default";
}

const hex = (r: number, g: number, b: number) => `#${[r, g, b].map((v) => Math.round(v).toString(16).padStart(2, "0")).join("")}`;
const sat = (r: number, g: number, b: number) => {
  const mx = Math.max(r, g, b);
  return mx === 0 ? 0 : (mx - Math.min(r, g, b)) / mx;
};
const lumOf = (h: string) => {
  const n = parseInt(h.slice(1), 16);
  return (0.2126 * (n >> 16) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255)) / 255;
};
const colourful = (h: string) => {
  const n = parseInt(h.slice(1), 16);
  return sat(n >> 16, (n >> 8) & 255, n & 255) > 0.25 && lumOf(h) > 0.06 && lumOf(h) < 0.93;
};

async function wikidataColors(crest: Crest | null, f: typeof fetch): Promise<string[]> {
  const q = /Q\d+/.exec(crest?.source.wikidata ?? "")?.[0];
  if (!q) return [];
  const get = async (ids: string) => {
    const res = await f(`https://www.wikidata.org/w/api.php?action=wbgetentities&format=json&props=claims&ids=${ids}`, { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new Error(`wikidata HTTP ${res.status}`);
    return ((await res.json()) as any).entities ?? {};
  };
  try {
    const club = (await get(q))[q];
    const ids: string[] = (club?.claims?.P6364 ?? []).map((c: any) => c?.mainsnak?.datavalue?.value?.id).filter(Boolean);
    if (!ids.length) return [];
    const ents = await get(ids.slice(0, 4).join("|"));
    const out: string[] = [];
    for (const id of ids) {
      const v = ents[id]?.claims?.P465?.[0]?.mainsnak?.datavalue?.value;
      if (typeof v === "string" && /^[0-9a-f]{6}$/i.test(v)) out.push(`#${v.toLowerCase()}`);
    }
    return out;
  } catch {
    return [];
  }
}

/** The two most frequent saturated colours of the crest (4-bit buckets), most frequent first. */
async function crestColors(crest: Crest | null): Promise<string[]> {
  if (!crest) return [];
  try {
    const { data, info } = await sharp(crest.path).resize(48, 48, { fit: "inside" }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const buckets = new Map<string, { n: number; r: number; g: number; b: number }>();
    for (let i = 0; i < info.width * info.height; i++) {
      const [r, g, b, a] = [data[i * 4], data[i * 4 + 1], data[i * 4 + 2], data[i * 4 + 3]];
      if (a < 200 || sat(r, g, b) < 0.3 || Math.max(r, g, b) < 40) continue;
      const k = `${r >> 5},${g >> 5},${b >> 5}`;
      const e = buckets.get(k) ?? { n: 0, r: 0, g: 0, b: 0 };
      e.n++; e.r += r; e.g += g; e.b += b;
      buckets.set(k, e);
    }
    return [...buckets.values()].sort((x, y) => y.n - x.n).slice(0, 4).map((e) => hex(e.r / e.n, e.g / e.n, e.b / e.n));
  } catch {
    return [];
  }
}

export async function clubColors(club: string, crest: Crest | null, f: typeof fetch = fetch): Promise<ClubColors> {
  const pair = (list: string[], via: ClubColors["via"]): ClubColors | null => {
    const c = list.filter(colourful);
    if (!c.length) return null;
    const sorted = [...c].sort((a, b) => lumOf(a) - lumOf(b));
    return { dark: sorted[0], light: sorted[sorted.length - 1], via };
  };
  const wd = pair(await wikidataColors(crest, f), "wikidata-P6364");
  const known = CLUBS.find((c) => c.id === findClubs(club)[0]);
  const lex = known ? pair([known.colors.primary, known.colors.secondary], "lexicon") : null;
  const cr = pair(await crestColors(crest), "crest");
  // two distinct colours win (Wikidata, then the crest, then the lexicon); a single one only when nothing better exists
  const two = [wd, cr, lex].find((c) => c && c.dark !== c.light);
  return two ?? wd ?? lex ?? cr ?? { dark: "#1c1c24", light: "#d4af37", via: "default" };
}
