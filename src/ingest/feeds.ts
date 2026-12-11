import type { Lang } from "../types.js";

export interface FeedDef {
  id: string;
  url: string;
  lang: Lang;
  kind: "rss" | "gnews" | "youtube";
  /** 0-10 trust for factual transfer news. Tabloids are low, wire services and the BBC high. */
  trust: number;
  /** Fallback publisher name when the feed does not name one per item. */
  source: string;
  /** Feed mixes sports (or news): keep only items that look like football. */
  needsFootballCheck?: boolean;
  /** Feed labels Turkish local time as GMT (CNN Türk does). */
  localTimeLabelledUtc?: boolean;
}

const gn = (q: string, lang: Lang): string =>
  lang === "tr"
    ? `https://news.google.com/rss/search?q=${encodeURIComponent(q)}&hl=tr&gl=TR&ceid=TR:tr`
    : `https://news.google.com/rss/search?q=${encodeURIComponent(q)}&hl=en&gl=GB&ceid=GB:en`;

/**
 * Feeds verified with curl on 2026-12-11 (HTTP 200, fresh items). See README "Feeds".
 * Google News RSS: `when:1d` limits to the last day. Items carry the headline and the real publisher
 * (<source>), no snippet and a redirect link (we never fetch article bodies).
 */
export const FEEDS: FeedDef[] = [
  // Google News, English: Fabrizio Romano is quoted by many outlets, so this catches his scoops second-hand.
  { id: "gn-romano", url: gn('"Fabrizio Romano" when:1d', "en"), lang: "en", kind: "gnews", trust: 6, source: "Google News" },
  { id: "gn-herewego", url: gn('"Fabrizio Romano" "here we go" when:2d', "en"), lang: "en", kind: "gnews", trust: 7, source: "Google News" },
  { id: "gn-official", url: gn("transfer official announce signing when:1d", "en"), lang: "en", kind: "gnews", trust: 5, source: "Google News" },
  // Google News, Turkish clubs.
  { id: "gn-gs", url: gn("Galatasaray transfer when:1d", "tr"), lang: "tr", kind: "gnews", trust: 5, source: "Google News" },
  { id: "gn-fb", url: gn("Fenerbahçe transfer when:1d", "tr"), lang: "tr", kind: "gnews", trust: 5, source: "Google News" },
  { id: "gn-bjk", url: gn("Beşiktaş transfer when:1d", "tr"), lang: "tr", kind: "gnews", trust: 5, source: "Google News" },
  { id: "gn-ts", url: gn("Trabzonspor transfer when:1d", "tr"), lang: "tr", kind: "gnews", trust: 5, source: "Google News" },
  { id: "gn-tr-resmi", url: gn("transfer resmen açıkladı when:1d", "tr"), lang: "tr", kind: "gnews", trust: 6, source: "Google News" },
  // Fabrizio Romano's YouTube channel (@FabrizioRomanoYT). Atom, titles only.
  { id: "yt-romano", url: "https://www.youtube.com/feeds/videos.xml?channel_id=UCX1em-uaFMS02Rrk_Bowyng", lang: "en", kind: "youtube", trust: 6, source: "Fabrizio Romano (YouTube)" },
  // English publishers.
  { id: "bbc-football", url: "https://feeds.bbci.co.uk/sport/football/rss.xml", lang: "en", kind: "rss", trust: 9, source: "BBC Sport" },
  { id: "sky-football", url: "https://www.skysports.com/rss/11095", lang: "en", kind: "rss", trust: 8, source: "Sky Sports" },
  { id: "espn-soccer", url: "https://www.espn.com/espn/rss/soccer/news", lang: "en", kind: "rss", trust: 7, source: "ESPN" },
  { id: "guardian-football", url: "https://www.theguardian.com/football/rss", lang: "en", kind: "rss", trust: 8, source: "The Guardian" },
  { id: "athletic-soccer", url: "https://www.nytimes.com/athletic/rss/football/", lang: "en", kind: "rss", trust: 9, source: "The Athletic" },
  { id: "football-london", url: "https://www.football.london/?service=rss", lang: "en", kind: "rss", trust: 4, source: "football.london" },
  // Turkish publishers.
  { id: "aa-spor", url: "https://www.aa.com.tr/tr/rss/default?cat=spor", lang: "tr", kind: "rss", trust: 9, source: "Anadolu Ajansı" },
  { id: "haberturk-spor", url: "https://www.haberturk.com/rss/spor.xml", lang: "tr", kind: "rss", trust: 7, source: "Habertürk" },
  { id: "aspor", url: "https://www.aspor.com.tr/rss/anasayfa.xml", lang: "tr", kind: "rss", trust: 6, source: "A Spor" },
  { id: "sabah-spor", url: "https://www.sabah.com.tr/rss/spor.xml", lang: "tr", kind: "rss", trust: 6, source: "Sabah" },
  { id: "cnnturk-spor", url: "https://www.cnnturk.com/feed/rss/spor/news", lang: "tr", kind: "rss", trust: 7, source: "CNN Türk", localTimeLabelledUtc: true },
  { id: "sporx", url: "https://www.sporx.com/_xml/rss.php", lang: "tr", kind: "rss", trust: 5, source: "Sporx" },
  { id: "sozcu-spor", url: "https://www.sozcu.com.tr/rss/spor.xml", lang: "tr", kind: "rss", trust: 5, source: "Sözcü", needsFootballCheck: true },
];

/** Tried and rejected (kept so nobody re-tests them): see README. */
export const DEAD_FEEDS = [
  "https://feeds.bbci.co.uk/sport/football/transfers/rss.xml (1 item, empty)",
  "https://www.trtspor.com.tr/rss/anasayfa.rss (404)",
  "https://www.fotomac.com.tr/rss/anasayfa.xml (200 but stale, 2025 items)",
  "https://www.goal.com/feeds/en/news (404)",
  "https://www.ntvspor.net/rss, https://www.fanatik.com.tr/rss/* (HTML, no RSS)",
  "https://www.milliyet.com.tr/rss/rssnew/sporrss.xml (404)",
  "https://www.mirror.co.uk/sport/football/transfer-news/?service=rss (works, tabloid speculation, left out)",
  "https://www.transfermarkt.com/rss/news (works, 10 items, no snippets, left out)",
  "X/Twitter (ToS, no scraping)",
];
