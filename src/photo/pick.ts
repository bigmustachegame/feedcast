import { resolve } from "node:path";
import type { Card, PhotoCredit, Story } from "../types.js";
import { fold } from "../util/text.js";
import { downloadPhoto, findPersonPhoto } from "./commons.js";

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
  if (card.subjectPerson && headlineNames(card.headline, card.subjectPerson)) tries.push({ name: card.subjectPerson, strict: false });
  for (const t of tries.slice(0, 2)) {
    try {
      const cand = await findPersonPhoto(t.name, fetch, { categoryOnly: t.strict });
      if (!cand) {
        log(`  photo: none for "${t.name}"`);
        continue;
      }
      const photo = await downloadPhoto(cand, resolve(outDir, "photo.jpg"), t.name);
      log(`  photo: ${cand.title} (${photo.creditLine})`);
      return photo;
    } catch (err) {
      log(`  photo lookup failed for "${t.name}": ${(err as Error).message}`);
    }
  }
  return undefined;
}
