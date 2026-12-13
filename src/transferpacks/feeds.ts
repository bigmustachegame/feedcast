// Feed list of @transferpacks. The swapsfootball list (src/ingest/feeds.ts) is read only: ids below that exist there are reused as they
// are, the per-reporter Google News queries are new and live only here. The rumours come from these reporters; the reporter a
// candidate came from is kept in state for the owner's analysis and is never printed in a caption, on the card or in the voice.

import { FEEDS, type FeedDef } from "../ingest/feeds.js";

const gnUrl = (q: string, hl = "en", gl = "GB", ceid = "GB:en"): string => `https://news.google.com/rss/search?q=${encodeURIComponent(q)}&hl=${hl}&gl=${gl}&ceid=${ceid}`;

export interface TpFeed extends FeedDef {
  /** Reporter this feed is a query for (internal bookkeeping only). */
  reporter?: string;
  /** Language of the text: the evidence rules and the classifier handle both. */
  text: "en" | "tr";
}

/** Reporters of the owner's list: one Google News query each (last day). */
const REPORTERS: { id: string; name: string; query: string; tr?: boolean; trust: number }[] = [
  { id: "romano", name: "Fabrizio Romano", query: '"Fabrizio Romano" when:1d', trust: 7 },
  { id: "ornstein", name: "David Ornstein", query: '"David Ornstein" when:1d', trust: 8 },
  { id: "dimarzio", name: "Gianluca Di Marzio", query: '"Gianluca Di Marzio" when:1d', trust: 7 },
  { id: "plettenberg", name: "Florian Plettenberg", query: '"Florian Plettenberg" when:1d', trust: 7 },
  { id: "stone", name: "Simon Stone", query: '"Simon Stone" BBC when:1d', trust: 7 },
  { id: "romero", name: "Gerard Romero", query: '"Gerard Romero" when:1d', trust: 6 },
  { id: "balague", name: "Guillem Balagué", query: '"Guillem Balagué" OR "Guillem Balague" when:1d', trust: 7 },
  { id: "falk", name: "Christian Falk", query: '"Christian Falk" when:1d', trust: 7 },
  { id: "jacobs", name: "Ben Jacobs", query: '"Ben Jacobs" when:1d', trust: 6 },
  { id: "sabuncuoglu", name: "Yağız Sabuncuoğlu", query: '"Yağız Sabuncuoğlu" when:1d', tr: true, trust: 6 },
];

const reporterFeeds: TpFeed[] = REPORTERS.map((r) => ({
  id: `tp-${r.id}`,
  url: r.tr ? gnUrl(r.query, "tr", "TR", "TR:tr") : gnUrl(r.query),
  lang: "en",
  kind: "gnews",
  trust: r.trust,
  source: "Google News",
  reporter: r.name,
  text: r.tr ? "tr" : "en",
}));

/** Existing feeds of the news pipeline that carry transfer news, reused unchanged (tabloids are left out: the evidence has to be good). */
const SHARED_IDS = ["gn-official", "gn-pl", "gn-laliga", "gn-europe", "yt-romano", "guardian-transfers", "sky-football", "sky-pl", "bbc-football", "athletic-soccer", "espn-soccer", "football-italia", "football365", "fourfourtwo", "football-espana", "planetfootball", "insidefutbol", "teamtalk", "caughtoffside", "cbs-soccer"];

const shared: TpFeed[] = FEEDS.filter((f) => SHARED_IDS.includes(f.id) && f.trust >= 4).map((f) => ({ ...f, text: "en" as const, reporter: f.id === "yt-romano" ? "Fabrizio Romano" : undefined }));

export const TP_FEEDS: TpFeed[] = [...reporterFeeds, ...shared];

export const reporterOfFeed = (feedId: string): string | undefined => TP_FEEDS.find((f) => f.id === feedId)?.reporter;

/** Names looked for in the item text when the feed itself is not a reporter query (folded comparison happens at the call site). */
export const REPORTER_NAMES = [...REPORTERS.map((r) => r.name), "Nicolo Schira", "Matteo Moretto", "Fabrizio Romano"];
