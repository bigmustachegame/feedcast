// "Prefer bigger names and clubs". Two steps: a cheap score from the clubs (lexicon tiers: elite 3, major 2, other known 1, e.g. the big
// Süper Lig clubs), the age of the item, the stage and the feed trust; then, for the few best, a popularity bonus from the player's
// English Wikipedia pageviews (last 30 days). A candidate must reach MIN_SCORE to be posted at all.

import { CLUBS } from "../data/lexicon.js";
import { findClubs } from "../ingest/score.js";
import { stageIndex } from "../render/dealStage.js";
import { isPriorityReporter } from "./feeds.js";
import { ageHours } from "./state.js";
import type { Candidate } from "./types.js";

export const MIN_SCORE = Number(process.env.TP_MIN_SCORE || 4);

/** Bonus for an item of a priority reporter (feeds.ts TP_PRIORITY_REPORTERS), added after MIN_SCORE like the region bonus: it orders the deals, never lets a weak one in. */
export const PRIORITY_BONUS = 2;
export const priorityBonus = (reporter: string | undefined): number => (isPriorityReporter(reporter) ? PRIORITY_BONUS : 0);

const TIER: Record<string, number> = { elite: 3, major: 2, other: 1 };

/** 3 elite, 2 major, 1 other known club (Galatasaray, Celtic ...), 0 unknown. */
export function clubTier(name: string | null | undefined): number {
  if (!name) return 0;
  const id = findClubs(name)[0];
  const tier = CLUBS.find((c) => c.id === id)?.tier;
  return tier ? TIER[tier] : 0;
}

export function preScore(c: Candidate, now: Date): number {
  const age = ageHours(c, now);
  const recency = age <= 6 ? 2 : age <= 18 ? 1 : 0;
  return clubTier(c.cls.toClub) + clubTier(c.cls.fromClub) + recency + c.item.trust / 10 + stageIndex(c.stage) * 0.25;
}

/** 0 at 500 views a day, +1 per tenfold, capped at 3. */
export function popularityBonus(avgDailyViews: number): number {
  if (avgDailyViews <= 500) return 0;
  return Math.min(3, Math.log10(avgDailyViews / 500));
}

/** Adjective for the voice line and the caption, from the player's pageviews. Empty for most players: no flattery without data. */
export function fameWord(avgDailyViews: number): "superstar" | "star" | "" {
  return avgDailyViews >= 15_000 ? "superstar" : avgDailyViews >= 5_000 ? "star" : "";
}
