// Pure helpers of the one-off Threads backfill (scripts/threads-backfill.ts does the I/O).
// Old records keep only the Instagram caption, not the Card or Story, so the Threads text is rebuilt from the caption.
// It goes through the same fitThreadsText as the live path, so the length rules and the drop order are identical.

import type { PublishedStory } from "../types.js";
import { clubHashtag, fitThreadsText, type ThreadsParts } from "../write/caption.js";

/** The fixed suffix buildCaption adds after the question. */
const TELL_US = /\s*Tell us in the comments and follow for every transfer update\.$/;

/**
 * Records that still need a Threads post: no post id stored. A record whose attempt failed (error, no id) is included again,
 * so a rerun retries it. Oldest first.
 */
export function pendingBackfill(records: PublishedStory[]): PublishedStory[] {
  return records
    .filter((r) => !r.threads?.id && !r.threads?.skipped)
    .sort((a, b) => Date.parse(a.publishedAt) - Date.parse(b.publishedAt) || a.id.localeCompare(b.id));
}

/** Path of the card inside the media repo, as the publisher wrote it (see publishStory.ts). */
export const backfillPath = (rec: PublishedStory): string => `${rec.id}/card.jpg`;

/**
 * Parts of the Threads text, read back from a caption. Two layouts exist: the current buildCaption one
 * (headline, summary, question + fixed suffix, hashtags, "Source: ..." + "Photo: ...") and an older one with the source
 * paragraph before the question. So the question and the source paragraph are found by their content.
 * Returns null when the caption does not have that shape (the record is then skipped, not guessed).
 */
export function threadsPartsFromCaption(rec: PublishedStory): ThreadsParts | null {
  const paras = rec.caption.split("\n\n");
  if (paras.length < 3 || paras[0] !== rec.headline) return null;
  const q = paras.findIndex((p, i) => i >= 2 && TELL_US.test(p));
  const s = paras.findIndex((p, i) => i >= 2 && p.startsWith("Source: "));
  if (q < 0 || s < 0 || s === q) return null;
  const [source, ...credit] = paras[s].split("\n");
  return {
    headline: rec.headline,
    summary: paras[1],
    question: paras[q].replace(TELL_US, ""),
    hashtags: paras.find((p, i) => i >= 2 && /^#\w+(\s+#\w+)*$/.test(p.trim()))?.trim(),
    topic: clubHashtag({ subjectClub: rec.subjectClub ?? null }, { clubs: rec.clubs }) ?? undefined,
    source,
    credit: credit.join("\n") || undefined,
  };
}

/** The Threads text for a record, or null when it cannot be rebuilt. */
export function threadsTextFor(rec: PublishedStory): string | null {
  const parts = threadsPartsFromCaption(rec);
  return parts ? fitThreadsText(parts) : null;
}
