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
}

const gn = (q: string): string => `https://news.google.com/rss/search?q=${encodeURIComponent(q)}&hl=en&gl=GB&ceid=GB:en`;

/**
 * Feeds verified with curl on 2026-12-12 (HTTP 200, fresh items). See README "Feeds".
 * Google News RSS: `when:1d` limits to the last day. Items carry the headline and the real publisher
 * (<source>), no snippet and a redirect link that is not fetched (see ingest/article.ts for direct links).
 */
export const FEEDS: FeedDef[] = [
  // Google News: Fabrizio Romano is quoted by many outlets, so this catches his scoops second-hand.
  { id: "gn-romano", url: gn('"Fabrizio Romano" when:1d'), lang: "en", kind: "gnews", trust: 6, source: "Google News" },
  { id: "gn-official", url: gn("official signing OR announce OR confirmed transfer football when:1d"), lang: "en", kind: "gnews", trust: 5, source: "Google News" },
  { id: "gn-pl", url: gn('"Premier League" transfer news when:1d'), lang: "en", kind: "gnews", trust: 5, source: "Google News" },
  { id: "gn-laliga", url: gn('"Real Madrid" OR Barcelona OR "Atletico Madrid" transfer OR injury when:1d'), lang: "en", kind: "gnews", trust: 5, source: "Google News" },
  { id: "gn-europe", url: gn('"Serie A" OR Bundesliga OR "Ligue 1" transfer OR injury when:1d'), lang: "en", kind: "gnews", trust: 5, source: "Google News" },
  { id: "gn-ucl", url: gn('"Champions League" OR "World Cup" injury OR squad OR transfer when:1d'), lang: "en", kind: "gnews", trust: 5, source: "Google News" },
  // Fabrizio Romano's YouTube channel (@FabrizioRomanoYT). Atom, titles only.
  { id: "yt-romano", url: "https://www.youtube.com/feeds/videos.xml?channel_id=UCX1em-uaFMS02Rrk_Bowyng", lang: "en", kind: "youtube", trust: 6, source: "Fabrizio Romano (YouTube)" },
  // Publishers.
  { id: "bbc-football", url: "https://feeds.bbci.co.uk/sport/football/rss.xml", lang: "en", kind: "rss", trust: 9, source: "BBC Sport" },
  { id: "sky-football", url: "https://www.skysports.com/rss/11095", lang: "en", kind: "rss", trust: 8, source: "Sky Sports" },
  { id: "sky-pl", url: "https://www.skysports.com/rss/11661", lang: "en", kind: "rss", trust: 8, source: "Sky Sports" },
  { id: "espn-soccer", url: "https://www.espn.com/espn/rss/soccer/news", lang: "en", kind: "rss", trust: 7, source: "ESPN" },
  { id: "guardian-football", url: "https://www.theguardian.com/football/rss", lang: "en", kind: "rss", trust: 8, source: "The Guardian" },
  { id: "guardian-transfers", url: "https://www.theguardian.com/football/transfer-window/rss", lang: "en", kind: "rss", trust: 8, source: "The Guardian" },
  { id: "athletic-soccer", url: "https://www.nytimes.com/athletic/rss/football/", lang: "en", kind: "rss", trust: 9, source: "The Athletic" },
  { id: "cbs-soccer", url: "https://www.cbssports.com/rss/headlines/soccer/", lang: "en", kind: "rss", trust: 6, source: "CBS Sports" },
  { id: "football-italia", url: "https://www.football-italia.net/feed/", lang: "en", kind: "rss", trust: 6, source: "Football Italia" },
  { id: "football-london", url: "https://www.football.london/?service=rss", lang: "en", kind: "rss", trust: 4, source: "football.london" },
  { id: "mirror-football", url: "https://www.mirror.co.uk/sport/football/?service=rss", lang: "en", kind: "rss", trust: 3, source: "Mirror" },
  { id: "dailymail-football", url: "https://www.dailymail.co.uk/sport/football/index.rss", lang: "en", kind: "rss", trust: 3, source: "Daily Mail" },
  // Added 2026-12-13 (curl + feeds-check: HTTP 200, items from the last 24h, titles and snippets).
  { id: "football365", url: "https://www.football365.com/feed", lang: "en", kind: "rss", trust: 6, source: "Football365" },
  { id: "fourfourtwo", url: "https://www.fourfourtwo.com/feeds/all", lang: "en", kind: "rss", trust: 6, source: "FourFourTwo" },
  { id: "sportingnews-soccer", url: "https://www.sportingnews.com/us/rss", lang: "en", kind: "rss", trust: 6, source: "Sporting News", needsFootballCheck: true },
  { id: "givemesport", url: "https://www.givemesport.com/feed", lang: "en", kind: "rss", trust: 5, source: "GiveMeSport", needsFootballCheck: true },
  { id: "planetfootball", url: "https://www.planetfootball.com/feed/", lang: "en", kind: "rss", trust: 5, source: "Planet Football" },
  { id: "football-fancast", url: "https://www.footballfancast.com/feed", lang: "en", kind: "rss", trust: 5, source: "Football Fancast" },
  { id: "insidefutbol", url: "https://www.insidefutbol.com/feed", lang: "en", kind: "rss", trust: 5, source: "Inside Futbol" },
  { id: "football-espana", url: "https://www.football-espana.net/feed", lang: "en", kind: "rss", trust: 5, source: "Football España" },
  { id: "sportsmole", url: "https://www.sportsmole.co.uk/rss", lang: "en", kind: "rss", trust: 4, source: "SportsMole" },
  { id: "teamtalk", url: "https://www.teamtalk.com/feed", lang: "en", kind: "rss", trust: 4, source: "TEAMtalk" },
  { id: "caughtoffside", url: "https://www.caughtoffside.com/feed", lang: "en", kind: "rss", trust: 4, source: "CaughtOffSide" },
  { id: "the-sun-football", url: "https://www.thesun.co.uk/sport/football/feed/", lang: "en", kind: "rss", trust: 3, source: "The Sun" },
  { id: "metro-football", url: "https://www.metro.co.uk/sport/football/feed/", lang: "en", kind: "rss", trust: 3, source: "Metro" },
];

/** Tried and rejected (kept so nobody re-tests them): see README. */
export const DEAD_FEEDS = [
  "https://feeds.bbci.co.uk/sport/football/transfers/rss.xml (1 item, empty)",
  "https://www.goal.com/feeds/en/news (404)",
  "https://www.marca.com English football feed (works, last item May 2026)",
  "https://www.telegraph.co.uk/football/rss.xml (works but slow, last items 2 days old)",
  "https://www.90min.com/posts.rss (stale, 2025)",
  "https://www.independent.co.uk/sport/football/rss (no items)",
  "https://www.uefa.com/rssfeed/uefachampionsleague/rss.xml (no items)",
  "https://www.transfermarkt.com/rss/news (works, 10 items, no snippets, left out)",
  "Turkish-language feeds (AA, Habertürk, A Spor, Sabah, CNN Türk, Sporx, Sözcü): dropped when the page went international",
  "X/Twitter (ToS, no scraping)",
  "https://www.theguardian.com/football/rss and sport sub-feeds (403 to bot user agents)",
  "https://www.talksport.com/football/feed/ (connection failed from the check machine, 2026-12-13)",
  "https://www.footballespana.net/feed (200 but no items)",
  "https://www.getspanishfootballnews.com/feed and getgermanfootballnews.com/feed and getitalianfootballnews.com/feed (connection failed, 2026-12-13)",
  "https://www.footballtransfers.com/us/rss (403)",
  "https://www.getfootballnewsfrance.com/feed (403 to bot user agent, 2026-12-13)",
  "https://www.squawka.com/feed (403)",
  "https://www.bleacherreport.com soccer feed (403)",
  "https://www.standard.co.uk/sport/football/rss (items without snippets)",
  "https://sports.yahoo.com/soccer/rss (items without snippets)",
  "https://www.sportsnet.ca/soccer/feed/ (stale, 2025)",
  "https://www.skysports.com/rss/12471 and 12436 (stale, 2024 or Nov 2026)",
  "https://www.footballinsider.co.uk/feed, totalsportek.com/feed (200 but no items)",
  "https://www.sportskeeda.com, sportbible.com, eurosport.co.uk, express.co.uk, dailystar.co.uk feed URLs (404), reddit r/soccer .rss (404)",
];
