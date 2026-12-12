// Repeat guards: the page must not post the same person twice in a day, or the same club + topic twice in a few hours.
// Checked before the LLM call (from names in the lead headline) and again after it (from the card's subject_person).

import { CLUBS } from "../data/lexicon.js";
import type { PublishedStory, Story, TagKind } from "../types.js";
import { fold } from "../util/text.js";
import { namedWords } from "../write/ground.js";
import { findClubs } from "./score.js";

export const PERSON_REPEAT_HOURS = 18;
export const CLUB_TOPIC_REPEAT_HOURS = 6;
/** A new card on the same person is still worth posting when it is a bigger step than the earlier one. */
const STEP_TAGS: TagKind[] = ["official", "transfer", "injury"];

const hoursSince = (p: PublishedStory, now: Date) => (now.getTime() - Date.parse(p.publishedAt)) / 3_600_000;

/** Folded surname: the last word of a person's name. */
export function surnameOf(person: string): string {
  return fold(person).split(/[^a-z0-9]+/).filter((t) => t.length > 1).pop() ?? "";
}

const COMMON = new Set("the a an in on at to of and for with from by after before over as is are says said sources report reports according talks bid offer deal sign signs move interested manager coach player star midfielder striker defender winger goalkeeper club news latest update premier league champions europa conference liga serie bundesliga ligue world cup".split(" "));

/** Surnames in a headline: the last name word of every run of capitalised words, minus clubs, months, competitions and boilerplate. */
export function namesIn(text: string): string[] {
  const out = new Set<string>();
  for (const run of text.match(/\p{Lu}[\p{L}'’-]*(?:\s+\p{Lu}[\p{L}'’-]*)*/gu) ?? []) {
    const last = namedWords(run, { clubs: false }).filter((w) => w.length >= 4 && !COMMON.has(w)).pop();
    if (last) out.add(last);
  }
  return [...out];
}

function mentions(p: PublishedStory, surname: string): boolean {
  if (!surname) return false;
  if (p.subjectPerson !== undefined) return !!p.subjectPerson && surnameOf(p.subjectPerson) === surname;
  // Older records carry no subject: fall back to the names in the published headline.
  return namesIn(p.headline).includes(surname);
}

/** A story about the same person, published in the last 18 h. */
export function recentPersonPost(person: string, published: PublishedStory[], now: Date): PublishedStory | undefined {
  const s = surnameOf(person);
  return published.find((p) => hoursSince(p, now) < PERSON_REPEAT_HOURS && mentions(p, s));
}

/**
 * After the writer: skip when the same subject_person was posted in the last 18 h, unless this card's tag is official,
 * transfer or injury and differs from the earlier post's tag.
 */
export function personRepeat(card: { subjectPerson: string | null; tag: TagKind }, published: PublishedStory[], now: Date): string | undefined {
  if (!card.subjectPerson) return undefined;
  const earlier = recentPersonPost(card.subjectPerson, published, now);
  if (!earlier) return undefined;
  if (STEP_TAGS.includes(card.tag) && earlier.tag !== card.tag) return undefined;
  return `${card.subjectPerson} was already posted in the last ${PERSON_REPEAT_HOURS} h ("${earlier.headline}")`;
}

/** After the writer: the same club with the same tag within 6 h. */
export function clubTopicRepeat(card: { subjectClub: string | null; tag: TagKind }, story: Pick<Story, "clubs">, published: PublishedStory[], now: Date): string | undefined {
  const club = (card.subjectClub ? findClubs(card.subjectClub)[0] : undefined) ?? story.clubs[0];
  if (!club) return undefined;
  const earlier = published.find((p) => hoursSince(p, now) < CLUB_TOPIC_REPEAT_HOURS && p.tag === card.tag && (p.clubs[0] === club || (p.subjectClub && findClubs(p.subjectClub)[0] === club)));
  return earlier ? `${CLUBS.find((c) => c.id === club)?.name ?? club} "${card.tag}" was already posted in the last ${CLUB_TOPIC_REPEAT_HOURS} h ("${earlier.headline}")` : undefined;
}

/**
 * Before the LLM call, from the names in the lead headline: skip when a name there is the surname of someone posted in
 * the last 18 h, unless the story is already a step-up (official, transfer or injury wording) that the earlier post was not.
 * Deliberately cautious: the exact rule runs again on the card.
 */
export function preRepeat(story: Story, published: PublishedStory[], now: Date): string | undefined {
  const names = namesIn(story.lead.title);
  for (const p of published) {
    if (hoursSince(p, now) >= PERSON_REPEAT_HOURS) continue;
    const hit = names.find((n) => mentions(p, n));
    if (!hit) continue;
    if (STEP_TAGS.includes(story.tagHint) && p.tag !== story.tagHint) continue;
    return `"${hit}" was already posted in the last ${PERSON_REPEAT_HOURS} h ("${p.headline}")`;
  }
  return undefined;
}
