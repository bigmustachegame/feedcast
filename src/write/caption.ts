import { CAPTION_MAX, HASHTAG_COUNT } from "../config.js";
import { CLUBS } from "../data/lexicon.js";
import { findClubs } from "../ingest/score.js";
import type { Card, PhotoCredit, Story, TagKind } from "../types.js";
import { fold } from "../util/text.js";

/** "Source: Football365 · Fabrizio Romano". Built from the feed data, never by the LLM. */
export function sourceLine(story: Story): string {
  const pub = story.lead.source;
  const rep = story.reporter;
  const pubHasRep = rep && pub.toLowerCase().includes(rep.toLowerCase());
  return rep && !pubHasRep ? `Source: ${pub} · ${rep}` : `Source: ${pub}`;
}

/** "Erling Haaland" -> "#ErlingHaaland". Diacritics are dropped so the tag is searchable. */
function tagOf(words: string): string | null {
  const t = words
    .split(/\s+/)
    .map((w) => {
      const f = fold(w).replace(/[^a-z0-9]/g, "");
      if (!f) return "";
      // Short all-caps names stay capitals (PSV, AEK), everything else is Capitalised.
      return w === w.toUpperCase() && f.length <= 4 ? f.toUpperCase() : f[0].toUpperCase() + f.slice(1);
    })
    .join("");
  return t.length >= 3 && t.length <= 30 ? `#${t}` : null;
}

const TRANSFER_TAGS: TagKind[] = ["transfer", "official", "report"];

/**
 * Exactly HASHTAG_COUNT (3) hashtags, built from verified data: the club, the player, then #transfernews or #football.
 * Missing slots are filled from a fixed list. Nothing the LLM wrote goes in.
 */
export function buildHashtags(card: Pick<Card, "tag" | "subjectClub" | "subjectPerson">, story: Pick<Story, "clubs">): string[] {
  const out: string[] = [];
  const add = (t: string | null) => {
    if (t && !out.some((o) => o.toLowerCase() === t.toLowerCase())) out.push(t);
  };
  const clubId = (card.subjectClub ? findClubs(card.subjectClub)[0] : undefined) ?? story.clubs[0];
  const clubName = CLUBS.find((c) => c.id === clubId)?.name ?? card.subjectClub;
  add(clubName ? tagOf(clubName) : null);
  add(card.subjectPerson ? tagOf(card.subjectPerson) : null);
  add(TRANSFER_TAGS.includes(card.tag) ? "#transfernews" : "#football");
  for (const filler of ["#football", "#transfernews", "#footballnews"]) add(filler);
  return out.slice(0, HASHTAG_COUNT);
}

/** Full Instagram caption: headline, summary, source (and photo) credit, question, 3 hashtags. */
export function buildCaption(card: Card, story: Story, photo?: Pick<PhotoCredit, "creditLine">): string {
  const parts = [card.headline, card.summary, [sourceLine(story), photo?.creditLine].filter(Boolean).join("\n"), `${card.question} Tell us in the comments and follow for every transfer update.`, card.hashtags.join(" ")];
  const text = parts.filter(Boolean).join("\n\n");
  if (text.length > CAPTION_MAX) throw new Error(`caption is ${text.length} chars (max ${CAPTION_MAX})`);
  return text;
}
