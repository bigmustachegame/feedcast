import { CLUBS } from "../data/lexicon.js";
import type { RawItem } from "../types.js";
import { overlap, sigTokens } from "../util/text.js";

const GENERIC = new Set(
  [
    "transfer", "transferi", "transferde", "transfere", "sezon", "takim", "takimi", "teknik", "direktor", "futbolcu", "oyuncu", "yildiz",
    "club", "kulup", "kulubu", "kulube", "player", "deal", "bonservis", "sozlesme", "football", "futbol", "lig", "league", "super",
    "haber", "haberi", "gundem", "mac", "macina", "january", "ocak", "summer", "yaz", "window", "donemi", "teklif", "offer", "bid",
    "interest", "ilgi", "talip", "official", "resmen", "agreement", "anlasma", "okan", "buruk",
  ],
);
const CLUB_TOKENS = new Set(CLUBS.flatMap((c) => c.aliases.flatMap((a) => sigTokens(a))));

/** Tokens that identify the story (people, rare words), without club names and transfer boilerplate. */
export function distinctiveTokens(tokens: string[]): string[] {
  return tokens.filter((t) => !GENERIC.has(t) && !CLUB_TOKENS.has(t));
}

export function sameStory(a: RawItem, b: RawItem): boolean {
  if (a.id === b.id) return true;
  return sameStoryTokens(sigTokens(a.title), sigTokens(b.title));
}

export function sameStoryTokens(ta: string[], tb: string[]): boolean {
  const { ratio, shared } = overlap(ta, tb);
  if (shared < 2) return false;
  const dist = overlap(distinctiveTokens(ta), distinctiveTokens(tb)).shared;
  if (dist < 1) return false;
  // Two distinctive words (usually first + last name) or a very close short headline.
  return (dist >= 2 && ratio >= 0.4) || ratio >= 0.6;
}

/**
 * Greedy clustering against each cluster's lead headline (no transitive chaining, so one vague
 * headline cannot glue unrelated stories together). Items are visited most trusted first.
 */
export function clusterItems(items: RawItem[]): RawItem[][] {
  const order = [...items].sort((a, b) => b.trust - a.trust || Date.parse(b.publishedAt) - Date.parse(a.publishedAt));
  const clusters: { lead: string[]; leadId: string; items: RawItem[] }[] = [];
  for (const it of order) {
    const toks = sigTokens(it.title);
    const home = clusters.find((c) => c.leadId === it.id || sameStoryTokens(c.lead, toks));
    if (home) home.items.push(it);
    else clusters.push({ lead: toks, leadId: it.id, items: [it] });
  }
  return clusters.map((c) => c.items.sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt)));
}
