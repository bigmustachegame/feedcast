import { CLUBS } from "../data/lexicon.js";
import type { RawItem } from "../types.js";
import { overlap, sigTokens } from "../util/text.js";

const GENERIC = new Set(
  [
    "transfer", "transferi", "transferde", "transfere", "sezon", "takim", "takimi", "teknik", "direktor", "futbolcu", "oyuncu", "yildiz",
    "club", "kulup", "kulubu", "kulube", "player", "deal", "bonservis", "sozlesme", "football", "futbol", "lig", "league", "super",
    "haber", "haberi", "gundem", "mac", "macina", "january", "ocak", "summer", "yaz", "window", "donemi", "teklif", "offer", "bid",
    "interest", "ilgi", "talip", "official", "resmen", "agreement", "anlasma", "okan", "buruk",
    // English boilerplate that says nothing about WHICH story it is
    "transfers", "confirmed", "confirm", "confirms", "list", "all", "premier", "division", "table", "news", "latest", "rumours", "rumors",
    "target", "targets", "board", "message", "messages", "manager", "coach", "boss", "head", "signing", "signings", "move", "moves",
    "talks", "report", "reports", "reportedly", "season", "seasons", "cup", "match", "game", "win", "wins", "plan", "plans", "situation",
    "update", "updates", "future", "decision", "regarding", "sources", "source", "claim", "claims", "star", "stars", "team", "teams", "side",
  ],
);
const CLUB_TOKENS = new Set(CLUBS.flatMap((c) => c.aliases.flatMap((a) => sigTokens(a))));

/** Tokens that identify the story (people, rare words), without club names and transfer boilerplate. */
export function distinctiveTokens(tokens: string[]): string[] {
  return tokens.filter((t) => !GENERIC.has(t) && !CLUB_TOKENS.has(t));
}

/** Folded capitalised words of a title ("Endrick", "Pochettino"), the people and places of a headline. */
function capitalised(title: string): Set<string> {
  return new Set((title.match(/\p{Lu}[\p{L}'’-]+/gu) ?? []).map((w) => sigTokens(w)[0]).filter(Boolean));
}

/**
 * Same story: shared specific words as in sameStoryTokens, or two headlines that share the person (a distinctive name,
 * capitalised in both, 5+ letters) plus one more word ("Endrick joins Arsenal" / "Arsenal sign Endrick from Palmeiras").
 */
export function sameStoryTitles(a: string, b: string, ta = sigTokens(a), tb = sigTokens(b)): boolean {
  if (sameStoryTokens(ta, tb)) return true;
  if (overlap(ta, tb).shared < 2) return false;
  const ca = capitalised(a);
  const cb = capitalised(b);
  const sb = new Set(distinctiveTokens(tb));
  return distinctiveTokens(ta).some((t) => t.length >= 5 && sb.has(t) && ca.has(t) && cb.has(t));
}

export function sameStory(a: RawItem, b: RawItem): boolean {
  if (a.id === b.id) return true;
  return sameStoryTitles(a.title, b.title);
}

export function sameStoryTokens(ta: string[], tb: string[]): boolean {
  const { ratio, shared } = overlap(ta, tb);
  if (shared < 2) return false;
  const dist = overlap(distinctiveTokens(ta), distinctiveTokens(tb)).shared;
  if (dist < 1) return false;
  // Two specific words (usually first + last name), or a very close headline that shares at least three words in all.
  // One shared distinctive word is not enough: it joined unrelated pages and listings to a real story.
  return (dist >= 2 && ratio >= 0.4) || (ratio >= 0.6 && shared >= 3);
}

/**
 * Greedy clustering against each cluster's lead headline (no transitive chaining, so one vague
 * headline cannot glue unrelated stories together). Items are visited most trusted first.
 */
export function clusterItems(items: RawItem[]): RawItem[][] {
  const order = [...items].sort((a, b) => b.trust - a.trust || Date.parse(b.publishedAt) - Date.parse(a.publishedAt));
  const clusters: { lead: string[]; leadTitle: string; leadId: string; items: RawItem[] }[] = [];
  for (const it of order) {
    const toks = sigTokens(it.title);
    const home = clusters.find((c) => c.leadId === it.id || sameStoryTitles(c.leadTitle, it.title, c.lead, toks));
    if (home) home.items.push(it);
    else clusters.push({ lead: toks, leadTitle: it.title, leadId: it.id, items: [it] });
  }
  return clusters.map((c) => c.items.sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt)));
}
