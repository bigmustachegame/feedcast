import { resolve } from "node:path";
import type { Card, PhotoCredit, Story } from "../types.js";
import { fold } from "../util/text.js";
import { CLUBS } from "../data/lexicon.js";
import { findClubs } from "../ingest/score.js";
import { sourceBlock } from "../write/prompt.js";
import { downloadPhoto, findPersonPhoto, RECENT_FROM_YEAR } from "./commons.js";
import { expandName } from "./subject.js";

/** The photo may only show someone the headline names: the person's surname must be in the headline. */
export function headlineNames(headline: string, person: string): boolean {
  const surname = fold(person).split(/[^a-z0-9]+/).filter((t) => t.length > 1).pop();
  return !!surname && new RegExp(`\\b${surname}`).test(fold(headline));
}

/**
 * Picks a freely licensed photo of the person the story is about.
 * Only the person the LLM named (and the validator found in the source) is used: category first, then a text search
 * whose file name or description must contain every name part. A wrong face on a news card is worse than no photo.
 * The headline must also name that person (surname); a photo of someone the headline does not mention is never used.
 * Returns undefined when nothing safe exists, and the card falls back to the typographic design.
 */
export async function choosePhoto(card: Card, story: Story, outDir: string, log: (m: string) => void): Promise<PhotoCredit | undefined> {
  const tries: { name: string; strict: boolean }[] = [];
  // Photos whose file name, description or categories mention the player's club (subject_club, else the story's clubs) rank higher.
  const clubIds = [...new Set([...(card.subjectClub ? findClubs(card.subjectClub) : []), ...story.clubs])].slice(0, 2);
  const clubTerms = clubIds.flatMap((id) => {
    const c = CLUBS.find((x) => x.id === id);
    return c ? [fold(c.name), ...c.aliases.map(fold)] : [];
  });
  if (card.subjectPerson && headlineNames(card.headline, card.subjectPerson)) {
    // A surname-only subject is looked up under the full name the source itself writes ("Haaland" -> "Erling Haaland").
    const full = expandName(card.subjectPerson, sourceBlock(story));
    if (full) tries.push({ name: full, strict: false });
    else log(`  photo: "${card.subjectPerson}" has no full name in the source`);
  }
  for (const t of tries.slice(0, 2)) {
    try {
      const cand = await findPersonPhoto(t.name, fetch, { categoryOnly: t.strict, clubTerms });
      if (!cand) {
        log(`  photo: none for "${t.name}"`);
        continue;
      }
      const photo = await downloadPhoto(cand, resolve(outDir, "photo.jpg"), t.name);
      log(`  photo: ${cand.title} (${photo.creditLine}) taken ${cand.year ?? "?"}${cand.yearFromUpload ? " (upload year)" : ""}`);
      if ((cand.year ?? 0) < RECENT_FROM_YEAR) log(`  photo: WARNING only an older photo (before ${RECENT_FROM_YEAR}) exists for "${t.name}", used because a photo is required`);
      return photo;
    } catch (err) {
      log(`  photo lookup failed for "${t.name}": ${(err as Error).message}`);
    }
  }
  return undefined;
}
