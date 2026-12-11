export type Lang = "tr" | "en";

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
}

export type TagKind = "breaking" | "official" | "hereWeGo" | "transfer" | "rumour" | "news";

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

/** Output of the writer step. All text Turkish. */
export interface Card {
  headline: string;
  summary: string;
  caption: string;
  hashtags: string[];
  tag: TagKind;
  subjectPerson: string | null;
  subjectClub: string | null;
}

export interface PhotoCredit {
  /** Commons file page, e.g. https://commons.wikimedia.org/wiki/File:Foo.jpg */
  pageUrl: string;
  /** Local path of the downloaded image. */
  localPath: string;
  author: string;
  license: string;
  licenseUrl?: string;
  /** "Foto: <author>, <license>, Wikimedia Commons" */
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
  publishedAt: string;
  mediaId: string;
  permalink: string;
  caption: string;
  photo?: { author: string; license: string; pageUrl: string };
}
