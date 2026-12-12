import { CAPTION_MAX, HASHTAG_COUNT, THREADS_TEXT_MAX } from "../config.js";
import { CLUB_LEAGUE_TAG, CLUBS, COMPETITION_TAGS } from "../data/lexicon.js";
import { findClubs } from "../ingest/score.js";
import { cleanSource } from "../ingest/source.js";
import type { Card, PhotoCredit, RawItem, Story, TagKind } from "../types.js";
import { fold } from "../util/text.js";

/** "Source: Football365 · Fabrizio Romano". Built from the feed data, never by the LLM. */
export function sourceLine(story: Story): string {
  const pub = cleanSource(story.lead.source);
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

const TOPIC_TAG: Record<TagKind, string> = {
  transfer: "#transfernews",
  report: "#transfernews",
  injury: "#injurynews",
  match: "#matchday",
  official: "#transfers",
  news: "#footballnews",
};

/** Hashtag of the story's main club (subject_club, else the first club found in the text). */
export function clubHashtag(card: Pick<Card, "subjectClub">, story: Pick<Story, "clubs">): string | null {
  const id = (card.subjectClub ? findClubs(card.subjectClub)[0] : undefined) ?? story.clubs[0];
  const name = CLUBS.find((c) => c.id === id)?.name ?? card.subjectClub;
  return name ? tagOf(name) : null;
}

type HashtagStory = Pick<Story, "clubs"> & { items?: Pick<RawItem, "title" | "summary">[] };

/** League or competition tag: a competition named in the card text first for match stories, else the club's league, else a competition named in the source. */
function leagueTag(card: { tag: TagKind; headline?: string; summary?: string }, clubIds: string[], story: HashtagStory): string | null {
  const named = (text: string) => COMPETITION_TAGS.find((c) => c.re.test(fold(text)))?.tag ?? null;
  const cardText = `${card.headline ?? ""} ${card.summary ?? ""}`;
  if (card.tag === "match") {
    const t = named(cardText);
    if (t) return t;
  }
  for (const id of clubIds) if (CLUB_LEAGUE_TAG[id]) return CLUB_LEAGUE_TAG[id];
  return named(cardText) ?? named((story.items ?? []).map((i) => `${i.title} ${i.summary}`).join(" "));
}

/**
 * Exactly HASHTAG_COUNT (5) hashtags, all built in code from verified data, none from the LLM:
 * club, player or coach, league or competition, a topic tag by card tag, #football.
 * An empty slot takes the second club, then generic football tags. A tag is never repeated.
 */
export function buildHashtags(
  card: Pick<Card, "tag" | "subjectClub" | "subjectPerson"> & { headline?: string; summary?: string },
  story: HashtagStory,
): string[] {
  const out: string[] = [];
  const add = (t: string | null | undefined) => {
    if (t && !out.some((o) => o.toLowerCase() === t.toLowerCase())) out.push(t);
  };
  const mainId = (card.subjectClub ? findClubs(card.subjectClub)[0] : undefined) ?? story.clubs[0];
  const otherIds = story.clubs.filter((id) => id !== mainId);
  const clubTag = (id?: string) => {
    const name = CLUBS.find((c) => c.id === id)?.name;
    return name ? tagOf(name) : null;
  };
  const main = clubTag(mainId) ?? (card.subjectClub ? tagOf(card.subjectClub) : null);
  const spare = otherIds.map(clubTag).filter((t): t is string => !!t);
  const slots = [main, card.subjectPerson ? tagOf(card.subjectPerson) : null, leagueTag(card, mainId ? [mainId, ...otherIds] : otherIds, story), TOPIC_TAG[card.tag], "#football"];
  for (const t of slots) add(t ?? spare.shift());
  for (const t of [...spare, "#soccer", "#footballnews", "#soccernews", "#worldfootball"]) if (out.length < HASHTAG_COUNT) add(t);
  return out.slice(0, HASHTAG_COUNT);
}

/** Full Instagram caption: headline, summary, question, 5 hashtags, then source and photo credit at the very bottom. */
export function buildCaption(card: Card, story: Story, photo?: Pick<PhotoCredit, "creditLine">): string {
  const parts = [card.headline, card.summary, `${card.question} Tell us in the comments and follow for every transfer update.`, card.hashtags.join(" "), [sourceLine(story), photo?.creditLine].filter(Boolean).join("\n")];
  const text = parts.filter(Boolean).join("\n\n");
  if (text.length > CAPTION_MAX) throw new Error(`caption is ${text.length} chars (max ${CAPTION_MAX})`);
  return text;
}

/** Cuts at a sentence end, else a word end, and adds an ellipsis. */
function trimTo(text: string, max: number): string {
  if (text.length <= max) return text;
  if (max < 2) return "";
  const cut = text.slice(0, max - 1);
  const sentence = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("? "), cut.lastIndexOf("! "));
  if (sentence > max * 0.5) return cut.slice(0, sentence + 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > max * 0.5 ? cut.slice(0, space) : cut).replace(/[\s,;:.\-]+$/, "")}…`;
}

/**
 * Text of the Threads post, max 500 characters: headline, summary, question, the Instagram hashtags (Threads makes the
 * first one the topic tag; if they do not fit, only the club tag is kept), then the source line and photo credit at the bottom,
 * the same order as the Instagram caption. The headline and the source line are never cut. The summary is trimmed first;
 * if it would get shorter than 60 characters, the photo credit is dropped first, then the topic tag, then the question.
 */
export function buildThreadsText(card: Card, story: Story, photo?: Pick<PhotoCredit, "creditLine">, max = THREADS_TEXT_MAX): string {
  return fitThreadsText(
    { headline: card.headline, summary: card.summary, question: card.question, hashtags: card.hashtags.join(" ") || undefined, topic: clubHashtag(card, story) ?? undefined, source: sourceLine(story), credit: photo?.creditLine || undefined },
    max,
  );
}

/** The parts of a Threads post as plain text (the one-off backfill rebuilds them from the stored caption). */
export interface ThreadsParts {
  headline: string;
  summary: string;
  question?: string;
  /** The full Instagram hashtag line. Threads turns the first into the post's topic tag; the rest stay as text. */
  hashtags?: string;
  /** Single club tag, the fallback when the full line does not fit. */
  topic?: string;
  source: string;
  credit?: string;
}

/** Fits the parts into `max` characters. buildThreadsText is this with the parts taken from a card and a story. */
export function fitThreadsText(parts: ThreadsParts, max = THREADS_TEXT_MAX): string {
  const headline = trimTo(parts.headline, 200);
  const assemble = (summary: string, question?: string, topic?: string, creditLine?: string) =>
    [headline, summary, question, topic, [parts.source, creditLine].filter(Boolean).join("\n")].filter(Boolean).join("\n\n");
  const tags = parts.hashtags ?? parts.topic;
  const variants: [string | undefined, string | undefined, string | undefined][] = [
    [parts.question, tags, parts.credit],
    [parts.question, tags, undefined],
    [parts.question, parts.topic, parts.credit],
    [parts.question, parts.topic, undefined],
    [parts.question, undefined, undefined],
    [undefined, undefined, undefined],
  ];
  for (const [question, topic, creditLine] of variants) {
    const room = max - assemble("x", question, topic, creditLine).length + 1; // "x" stands for the summary; its own separator is counted
    if (room >= 60 || question === undefined) return assemble(trimTo(parts.summary, Math.max(0, room)), question, topic, creditLine).slice(0, max);
  }
  return assemble("");
}
