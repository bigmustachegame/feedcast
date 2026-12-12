import { BETTING_RE, CLUBS, JUNK_RE, LISTING_RE, YOUTH_RE } from "../data/lexicon.js";
import { isDomain } from "./source.js";
import { findClubs } from "./score.js";
import type { RawItem } from "../types.js";
import { fold } from "../util/text.js";

/**
 * True when the text mentions betting, gambling, odds, casinos or sponsor promotions.
 * Used on source items (before the LLM) and on the generated card (after it).
 */
export function containsBetting(text: string): boolean {
  return BETTING_RE.test(fold(text));
}

/**
 * Google News mixes in scraper and foreign-language sites (non-Latin names, "xyz.co.id"). Real outlets are skipped by name pattern:
 * a publisher name in a non-Latin script or ending in the domain of a country we do not cover is not a source we want to credit.
 */
export function isJunkSource(source: string): boolean {
  return /[^\u0000-\u024F\u2000-\u206F]/.test(source) || /\.(id|ru|cn|in|ng|pk|vn|th|bd)$/i.test(source.trim());
}

export function isJunk(title: string): boolean {
  return JUNK_RE.test(fold(title));
}

/**
 * A generic listing page rather than a story: "X - Confirmed Transfers", "transfer list", "all transfers", a headline of
 * three words or fewer from a bare-domain publisher, and youth/amateur/regional football unless a major club is named.
 */
export function isListingPage(item: Pick<RawItem, "title" | "source">): boolean {
  const t = fold(item.title);
  if (LISTING_RE.test(t)) return true;
  if (isDomain(item.source) && t.split(/\s+/).filter(Boolean).length <= 3) return true;
  if (YOUTH_RE.test(t)) {
    const major = findClubs(item.title).some((id) => ["elite", "major"].includes(CLUBS.find((c) => c.id === id)?.tier ?? ""));
    return !major;
  }
  return false;
}

const FOOTBALL_RE =
  /\b(football|soccer|transfer|premier league|la liga|serie a|bundesliga|ligue 1|champions league|uefa|fifa|world cup|striker|midfielder|goalkeeper|defender|winger|manager|head coach)\b/;

export function looksLikeFootball(item: RawItem): boolean {
  return FOOTBALL_RE.test(fold(`${item.title} ${item.summary}`));
}

export interface FilterStats {
  betting: number;
  junk: number;
  old: number;
  notFootball: number;
  kept: number;
}

/** Drops betting content, junk formats, stale items and (for mixed feeds) non-football items. */
export function filterItems(
  items: RawItem[],
  opts: { now: Date; maxAgeHours: number; mixedFeeds: Set<string> },
): { kept: RawItem[]; stats: FilterStats } {
  const stats: FilterStats = { betting: 0, junk: 0, old: 0, notFootball: 0, kept: 0 };
  const kept: RawItem[] = [];
  for (const it of items) {
    const ageH = (opts.now.getTime() - Date.parse(it.publishedAt)) / 3_600_000;
    if (ageH > opts.maxAgeHours || ageH < -1) {
      stats.old++;
      continue;
    }
    // Source name too: a bookmaker's own site must never be a source.
    if (containsBetting(`${it.title} ${it.summary} ${it.source}`)) {
      stats.betting++;
      continue;
    }
    if (isJunk(it.title) || isJunkSource(it.source) || isListingPage(it)) {
      stats.junk++;
      continue;
    }
    if (opts.mixedFeeds.has(it.feedId) && !looksLikeFootball(it)) {
      stats.notFootball++;
      continue;
    }
    kept.push(it);
  }
  stats.kept = kept.length;
  return { kept, stats };
}
