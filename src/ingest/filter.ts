import { BETTING_RE, JUNK_RE } from "../data/lexicon.js";
import type { RawItem } from "../types.js";
import { fold } from "../util/text.js";

/**
 * True when the text mentions betting, gambling, odds, casinos or sponsor promotions.
 * Used on source items (before the LLM) and on the generated card (after it).
 */
export function containsBetting(text: string): boolean {
  return BETTING_RE.test(fold(text));
}

export function isJunk(title: string): boolean {
  return JUNK_RE.test(fold(title));
}

const FOOTBALL_RE =
  /\b(futbol|super lig|transfer|galatasaray|fenerbahce|besiktas|trabzonspor|premier|la liga|serie a|bundesliga|ligue 1|champions league|uefa|football|soccer|teknik direktor|derbi)\b/;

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
    if (isJunk(it.title)) {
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
