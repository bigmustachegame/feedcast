// Which stories of a run go out as a Reel.

import type { ReelsMode } from "../config.js";

export interface ReelChoice {
  mode: ReelsMode;
  /** Stories already published in this run (images and Reels alike). */
  publishedInRun: number;
  /** Milliseconds since the run started. */
  elapsedMs: number;
  /** No new Reel starts after this many milliseconds. */
  startBudgetMs: number;
}

/**
 * "off": never. "all": every story. "top": only the first story published in the run (the queue is sorted by score).
 * Whatever the mode, a run that is already old publishes the rest as images, so Reel processing never stretches it.
 */
export function wantReel(c: ReelChoice): boolean {
  if (c.mode === "off") return false;
  if (c.elapsedMs > c.startBudgetMs) return false;
  return c.mode === "all" || c.publishedInRun === 0;
}
