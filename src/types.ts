export type Lang = "en";

/** One entry of one feed, normalised. `id` is a hash of the folded headline (same headline on two feeds = same id). */
export interface RawItem {
  id: string;
  feedId: string;
  /** Headline without the " - Publisher" suffix that Google News appends. */
  title: string;
  /** Plain-text snippet from the feed. May be empty (Google News gives none). */
  summary: string;
  link: string;
  /** Publisher name as shown to readers, e.g. "Football365". */
  source: string;
  lang: Lang;
  /** ISO timestamp. */
  publishedAt: string;
  /** 0-10, how much we trust the feed for factual transfer news. */
  trust: number;
  kind: "rss" | "gnews" | "youtube";
  /** Main article text (max ~4000 chars), fetched for the story being written (see ingest/article.ts). */
  body?: string;
}

/**
 * Neutral, factual label shown on the card.
 * transfer = deal agreed or advanced, official = officially announced, report = interest/bid/talks/claims,
 * injury, match = result or fixture news, news = anything else.
 */
export type TagKind = "transfer" | "official" | "report" | "injury" | "match" | "news";

export interface Story {
  /** Stable key: hash of the lead headline. */
  key: string;
  lead: RawItem;
  items: RawItem[];
  score: number;
  reasons: string[];
  /** Canonical club ids found in the text (see data/lexicon.ts). */
  clubs: string[];
  /** Reporter named in the text, e.g. "Fabrizio Romano". */
  reporter?: string;
  tagHint: TagKind;
}

/** Output of the writer step. All text English. */
export interface Card {
  /** Plain-fact headline, max 70 characters. Also the first line of the caption. */
  headline: string;
  /** 1-2 factual sentences. Shown on the card and in the caption. */
  summary: string;
  /** One short question to drive comments. */
  question: string;
  /** Exactly 3, built in code: club, player, #football or #transfernews. */
  hashtags: string[];
  tag: TagKind;
  subjectPerson: string | null;
  subjectClub: string | null;
  /**
   * What the Reel voice says: 2-3 spoken sentences in broadcast English (full grammar), grounded like the summary.
   * Absent when the writer left it out or it failed validation: the Reel then speaks a script built from tag, headline and summary.
   */
  voiceover?: string;
}

export interface PhotoCredit {
  /** Commons file page, e.g. https://commons.wikimedia.org/wiki/File:Foo.jpg */
  pageUrl: string;
  /** Local path of the downloaded image. */
  localPath: string;
  author: string;
  license: string;
  licenseUrl?: string;
  /** "Photo: <author> (<license>)"; empty when only no-attribution licences are enabled */
  creditLine: string;
  /** What the photo shows, for the log. */
  subject: string;
}

export interface PublishedStory {
  id: string;
  storyKey: string;
  headline: string;
  /** Folded significant tokens of each distinct headline of the story, used to spot the same story later. */
  titleTokens: string[][];
  hashes: string[];
  clubs: string[];
  /** What the card was about, for the repeat checks. Absent on older records. */
  subjectPerson?: string | null;
  subjectClub?: string | null;
  tag?: TagKind;
  publishedAt: string;
  mediaId: string;
  permalink: string;
  caption: string;
  photo?: { author: string; license: string; pageUrl: string };
  /** How it went out. Absent on older records = "image". A Reel that failed before publishing falls back to "image". */
  format?: "image" | "reel";
  /** Cross-post to Threads. Absent = not attempted (no credentials). A failure never affects the Instagram record. */
  threads?: { at: string; id?: string; permalink?: string; error?: string; skipped?: boolean };
}
