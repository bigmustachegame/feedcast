// Feed list of @transferpacks. The swapsfootball list (src/ingest/feeds.ts) is read only: ids below that exist there are reused as they
// are, the per-reporter and per-outlet Google News queries (and a few publisher RSS feeds) are new and live only here.
// Two kinds of source, both named in the caption as its last line ("Source: @FabrizioRomano" / "Source: Sky Sports", see source.ts):
//   REPORTERS  the owner's list of journalists (X handle, tier, trust): one Google News query each, the name of the journalist is searched.
//   OUTLETS    the media the owner approved: the publisher's own RSS feed when it has one that was checked, else a Google News `site:` query.
// An item that comes from neither is not a known source: automatic posts skip it (pipeline.ts REQUIRE_SOURCE). tifolab.com and footyrumour.com are
// never read (Cloudflare-blocked, no permission for AI use): they are not feeds.

import { FEEDS, type FeedDef } from "../ingest/feeds.js";
import { fold } from "../util/text.js";

const gnUrl = (q: string, hl = "en", gl = "GB", ceid = "GB:en"): string => `https://news.google.com/rss/search?q=${encodeURIComponent(q)}&hl=${hl}&gl=${gl}&ceid=${ceid}`;

/** Language of the text of a feed: the classifier (Gemini) reads all of them; stage.ts has wording for each. */
export type TextLang = "en" | "tr" | "es" | "it" | "de" | "fr" | "pt" | "nl";

export interface TpFeed extends FeedDef {
  /** Reporter of the list this feed is a query for. */
  reporter?: string;
  /** Approved outlet (display name) this feed reads. */
  outlet?: string;
  /** Language of the text. */
  text: TextLang;
}

// --- reporters -----------------------------------------------------------------------------------------------------------

export interface Reporter {
  id: string;
  name: string;
  /** X handle without the "@". */
  handle: string;
  /** 1 = the top tier of the owner's list, 2 = second tier, 3 = the rest. */
  tier: 1 | 2 | 3;
  /** Feed trust (tier 1: 8, tier 2: 7, others 6). */
  trust: number;
  /** Google News query. */
  query: string;
  /** Turkish-language reporter: the query runs in the Turkish edition. */
  tr?: boolean;
  /** With tr: the same query also runs in the English edition (a second feed of the same reporter). */
  alsoEn?: boolean;
}

const TRUST: Record<1 | 2 | 3, number> = { 1: 8, 2: 7, 3: 6 };

/** `"Name" when:1d`, with the name also written without accents, and a disambiguating word where the name is common (`"Sam Lee" "Manchester City" when:1d`). */
function reporterQuery(name: string, extra?: string): string {
  const plain = fold(name).replace(/\b\w/g, (c) => c.toUpperCase());
  const variants = fold(name) === name.toLowerCase() ? [name] : [name, plain];
  const names = variants.map((v) => `"${v}"`).join(" OR ");
  const who = variants.length > 1 && extra ? `(${names})` : names;
  return `${who}${extra ? ` ${extra}` : ""} when:1d`;
}

const rep = (tier: 1 | 2 | 3, id: string, name: string, handle: string, o: { extra?: string; tr?: boolean; alsoEn?: boolean } = {}): Reporter => ({ id, name, handle, tier, trust: TRUST[tier], query: reporterQuery(name, o.extra), ...(o.tr ? { tr: true } : {}), ...(o.alsoEn ? { alsoEn: true } : {}) });

/** The owner's reporter list (X handles). Gerard Romero and Guillem Balagué are older entries that stay as "others". */
export const REPORTERS: Reporter[] = [
  rep(1, "romano", "Fabrizio Romano", "FabrizioRomano"),
  rep(1, "ornstein", "David Ornstein", "David_Ornstein"),
  rep(1, "dimarzio", "Gianluca Di Marzio", "DiMarzio"),
  rep(1, "plettenberg", "Florian Plettenberg", "Plettigoal"),
  rep(1, "moretto", "Matteo Moretto", "MatteMoretto"),
  rep(1, "jacobs", "Ben Jacobs", "JacobsBen"),
  rep(1, "merlo", "César Luis Merlo", "CLMerlo"),
  rep(1, "tavolieri", "Sacha Tavolieri", "sachatavolieri"),
  // key source for Turkey: his query runs in the Turkish and in the English edition (two feeds, one reporter)
  rep(1, "sabuncuoglu", "Yağız Sabuncuoğlu", "yagosabuncuoglu", { tr: true, alsoEn: true }),
  rep(2, "falk", "Christian Falk", "cfbayern"),
  rep(2, "cortegana", "Mario Cortegana", "MarioCortegana"),
  rep(2, "mokbel", "Sami Mokbel", "SamiMokbel_BBC"),
  rep(2, "hawkins", "Fabrice Hawkins", "FabriceHawkins"),
  rep(2, "konur", "Ekrem Konur", "Ekremkonur"),
  rep(2, "bogert", "Tom Bogert", "tombogert"),
  rep(2, "law", "Matt Law", "Matt_Law_DT", { extra: "Chelsea" }),
  rep(3, "schira", "Nicolò Schira", "NicoSchira"),
  rep(3, "galetti", "Rudy Galetti", "RudyGaletti"),
  rep(3, "bailey", "Graeme Bailey", "GraemeBailey"),
  rep(3, "percy", "John Percy", "JPercyTelegraph", { extra: "Telegraph" }),
  rep(3, "joyce", "Paul Joyce", "_pauljoyce", { extra: "Liverpool" }),
  rep(3, "pearce", "James Pearce", "JamesPearceLFC"),
  rep(3, "lee", "Sam Lee", "SamLee", { extra: '"Manchester City"' }),
  rep(3, "stone", "Simon Stone", "sistoney67", { extra: "BBC" }),
  rep(3, "sheth", "Dharmesh Sheth", "skysports_sheth"),
  rep(3, "solhekol", "Kaveh Solhekol", "SkyKaveh"),
  rep(3, "ransom", "Ben Ransom", "BenRansomSky", { extra: "Sky" }),
  rep(3, "berger", "Patrick Berger", "berger_pj"),
  rep(3, "mcgrath", "Mike McGrath", "mcgrathmike", { extra: "Telegraph" }),
  rep(3, "kinsella", "Nizaar Kinsella", "NizaarKinsella"),
  rep(3, "arancha", "Arancha Rodríguez", "AranchaMOBILE"),
  rep(3, "shrager", "Jonathan Shrager", "JonathanShrager"),
  rep(3, "aouna", "Santi Aouna", "Santi_J_FM"),
  rep(3, "suzgun", "Ertan Süzgün", "ertansuzgun", { tr: true }),
  rep(3, "boulma", "Abdellah Boulma", "AbdellahBoulma"),
  rep(3, "barzaghi", "Matteo Barzaghi", "MatteoBarzaghi"),
  rep(3, "djellit", "Nabil Djellit", "Nabil_djellit"),
  rep(3, "pedulla", "Alfredo Pedullà", "AlfredoPedulla"),
  rep(3, "romero", "Gerard Romero", "gerardromero"),
  rep(3, "balague", "Guillem Balagué", "GuillemBalague"),
];

const reporterFeed = (r: Reporter, tr: boolean): TpFeed => ({
  id: tr ? `tp-${r.id}` : r.tr ? `tp-${r.id}-en` : `tp-${r.id}`,
  url: tr ? gnUrl(r.query, "tr", "TR", "TR:tr") : gnUrl(r.query),
  lang: "en",
  kind: "gnews",
  trust: r.trust,
  source: "Google News",
  reporter: r.name,
  text: tr ? "tr" : "en",
});
const reporterFeeds: TpFeed[] = REPORTERS.flatMap((r) => (r.tr ? [reporterFeed(r, true), ...(r.alsoEn ? [reporterFeed(r, false)] : [])] : [reporterFeed(r, false)]));

// --- outlets -------------------------------------------------------------------------------------------------------------

export interface Outlet {
  /** Display name, printed in the caption ("Source: Sky Sports"). */
  name: string;
  /** Other spellings the publisher name of a Google News item may have (matched on the folded name, see source.ts). */
  aliases?: string[];
  /** Ids of feeds of src/ingest/feeds.ts (read only) that are this outlet's own RSS. */
  feedIds?: string[];
  /** The publisher's own RSS feed (fetched and parsed on 2026-12-14: valid RSS with items of the last day). */
  rss?: { id: string; url: string; trust?: number };
  /** Google News `site:` query (no usable RSS). */
  site?: string;
  /** Language of the outlet and its Google News edition. Default: English, GB. */
  text?: TextLang;
  trust?: number;
}

/** Google News edition [hl, gl, ceid] per language. */
const EDITION: Record<TextLang, [string, string, string]> = {
  en: ["en", "GB", "GB:en"],
  tr: ["tr", "TR", "TR:tr"],
  es: ["es", "ES", "ES:es"],
  it: ["it", "IT", "IT:it"],
  de: ["de", "DE", "DE:de"],
  fr: ["fr", "FR", "FR:fr"],
  pt: ["pt-PT", "PT", "PT:pt-150"],
  nl: ["nl", "NL", "NL:nl"],
};

/** Local words next to "transfer" in the `site:` query: a Spanish headline rarely says "transfer". */
const TERMS: Record<TextLang, string> = {
  en: "transfer",
  tr: "transfer",
  es: "transfer OR fichaje OR traspaso",
  it: "transfer OR calciomercato OR trattativa",
  de: "transfer OR wechsel OR verpflichtet",
  fr: "transfer OR transfert OR mercato",
  pt: "transfer OR transferência OR reforço",
  nl: "transfer OR overgang",
};

/** The media the owner approved. Own RSS where one was checked, else Google News `site:<domain> transfer when:1d` in the outlet's language edition. */
export const OUTLETS: Outlet[] = [
  { name: "Sky Sports", aliases: ["sky sports football", "sky sports news"], feedIds: ["sky-football", "sky-pl"] },
  { name: "BBC Sport", aliases: ["bbc", "bbc news", "bbc.com"], feedIds: ["bbc-football"] },
  { name: "The Athletic", aliases: ["athletic", "nytimes", "new york times"], feedIds: ["athletic-soccer"] },
  { name: "ESPN FC", aliases: ["espn", "espn.com", "espn uk"], feedIds: ["espn-soccer"] },
  { name: "The Guardian", aliases: ["guardian", "the guardian football"], feedIds: ["guardian-transfers"] },
  { name: "talkSPORT", site: "talksport.com" },
  { name: "GOAL", aliases: ["goal.com"], site: "goal.com" },
  { name: "90min", aliases: ["90min.com"], site: "90min.com" },
  { name: "Marca", aliases: ["marca english"], site: "marca.com", text: "es" },
  { name: "AS", aliases: ["as.com", "diario as", "as english"], site: "as.com", text: "es" },
  { name: "Mundo Deportivo", aliases: ["mundodeportivo.com"], site: "mundodeportivo.com", text: "es" },
  { name: "SPORT", aliases: ["sport.es", "diario sport"], site: "sport.es", text: "es" },
  { name: "Relevo", aliases: ["relevo.com"], site: "relevo.com", text: "es" },
  { name: "Fichajes", aliases: ["fichajes.net", "fichajes.com"], site: "fichajes.net", text: "es" },
  { name: "Football España", aliases: ["football espana", "football-espana.net"], feedIds: ["football-espana"] },
  { name: "La Gazzetta dello Sport", aliases: ["gazzetta dello sport", "gazzetta.it", "gazzetta"], site: "gazzetta.it", text: "it" },
  { name: "Corriere dello Sport", aliases: ["corrieredellosport.it"], site: "corrieredellosport.it", text: "it" },
  { name: "Tuttosport", aliases: ["tuttosport.com"], site: "tuttosport.com", text: "it" },
  { name: "Sky Sport Italia", aliases: ["sport.sky.it", "sky sport it", "skysport.it"], site: "sport.sky.it", text: "it" },
  { name: "Football Italia", aliases: ["football-italia.net"], feedIds: ["football-italia"] },
  { name: "Calciomercato.com", aliases: ["calciomercato"], site: "calciomercato.com", text: "it" },
  { name: "BILD", aliases: ["bild.de"], site: "bild.de", text: "de" },
  { name: "Kicker", aliases: ["kicker.de"], site: "kicker.de", text: "de" },
  { name: "Sky Sport DE", aliases: ["sky sport deutschland", "sport.sky.de", "sky sport de"], site: "sport.sky.de", text: "de" },
  { name: "SPORT1", aliases: ["sport1.de"], site: "sport1.de", text: "de" },
  { name: "Transfermarkt", aliases: ["transfermarkt.com", "transfermarkt.de", "transfermarkt.co.uk"], site: "transfermarkt.com" },
  { name: "L'Équipe", aliases: ["lequipe", "l equipe", "lequipe.fr"], site: "lequipe.fr", text: "fr" },
  { name: "RMC Sport", aliases: ["rmc", "rmcsport.bfmtv.com"], site: "rmcsport.bfmtv.com", text: "fr" },
  { name: "Foot Mercato", aliases: ["footmercato.net"], site: "footmercato.net", text: "fr" },
  { name: "Le Parisien", aliases: ["leparisien.fr"], site: "leparisien.fr", text: "fr" },
  { name: "A Bola", aliases: ["abola.pt"], site: "abola.pt", text: "pt" },
  { name: "Record", aliases: ["record.pt"], site: "record.pt", text: "pt" },
  { name: "O Jogo", aliases: ["ojogo.pt"], site: "ojogo.pt", text: "pt" },
  { name: "De Telegraaf", aliases: ["telegraaf", "telegraaf.nl"], site: "telegraaf.nl", text: "nl" },
  { name: "Voetbal International", aliases: ["vi.nl", "voetbalinternational"], site: "vi.nl", text: "nl" },
  { name: "Sporza", aliases: ["sporza.be"], site: "sporza.be", text: "nl" },
  { name: "TEAMtalk", aliases: ["teamtalk.com"], feedIds: ["teamtalk"] },
  { name: "CaughtOffside", aliases: ["caughtoffside.com"], feedIds: ["caughtoffside"] },
  { name: "Sport Witness", aliases: ["sportwitness", "sportwitness.co.uk"], site: "sportwitness.co.uk" },
  { name: "Football Transfers", aliases: ["footballtransfers.com"], site: "footballtransfers.com" },
  { name: "OneFootball", aliases: ["onefootball.com"], site: "onefootball.com" },
  // The publishers' own RSS (the owner's addition; tifolab.com only indexes them and is never read).
  // getfootballnewsspain / italy / france answered 520 / 520 / 403 (Cloudflare) on 2026-12-14 and are left out.
  { name: "Turkish Football", aliases: ["turkish-football.com"], rss: { id: "turkish-football", url: "https://www.turkish-football.com/feed" } },
  { name: "Bulinews", aliases: ["bulinews.com"], rss: { id: "bulinews", url: "https://www.bulinews.com/feed" } },
  { name: "Standard Sport", aliases: ["evening standard", "london evening standard", "standard", "standard.co.uk"], rss: { id: "standard-football", url: "https://www.standard.co.uk/sport/football/rss" } },
  { name: "Daily Record", aliases: ["dailyrecord.co.uk"], rss: { id: "dailyrecord-football", url: "https://www.dailyrecord.co.uk/sport/football/?service=rss" } },
  { name: "The Independent", aliases: ["independent", "independent.co.uk"], rss: { id: "independent-football", url: "https://www.independent.co.uk/sport/football/rss" } },
];

const outletFeeds: TpFeed[] = OUTLETS.flatMap((o): TpFeed[] => {
  const text = o.text ?? "en";
  if (o.feedIds) return FEEDS.filter((f) => o.feedIds!.includes(f.id) && f.trust >= 4).map((f) => ({ ...f, text: "en" as const, outlet: o.name }));
  if (o.rss) return [{ id: `tp-${o.rss.id}`, url: o.rss.url, lang: "en", kind: "rss", trust: o.rss.trust ?? 6, source: o.name, outlet: o.name, text }];
  if (o.site) {
    const [hl, gl, ceid] = EDITION[text];
    return [{ id: `tp-site-${o.site.replace(/[^a-z0-9]+/g, "-")}`, url: gnUrl(`site:${o.site} ${TERMS[text]} when:1d`, hl, gl, ceid), lang: "en", kind: "gnews", trust: o.trust ?? 6, source: o.name, outlet: o.name, text }];
  }
  return [];
});

/** Fabrizio Romano's YouTube feed of the news pipeline (reused as it is): his own channel, so a reporter feed. */
const romanoYoutube: TpFeed[] = FEEDS.filter((f) => f.id === "yt-romano").map((f) => ({ ...f, text: "en" as const, reporter: "Fabrizio Romano" }));

/** Which sources may carry a post: the reporter tiers of the list (1, 2, 3) and whether the approved outlets count. */
export interface SourceTiers {
  reporterTiers: Set<number>;
  outlets: boolean;
}

/** TP_SOURCE_TIERS: comma list of reporter tiers allowed ("1", "1,2"), plus "outlets" to let approved outlets count. Default "1" (top reporters only). */
export function sourceTiersFromEnv(env: NodeJS.ProcessEnv = process.env): SourceTiers {
  const parts = (env.TP_SOURCE_TIERS ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  const list = parts.length ? parts : ["1"];
  return { reporterTiers: new Set(list.filter((p) => /^[123]$/.test(p)).map(Number)), outlets: list.includes("outlets") };
}

/** Feeds kept under the source tiers: a reporter feed only for an allowed tier, an outlet feed only with "outlets". Fetching the rest is skipped. */
export const feedsForSourceTiers = (feeds: TpFeed[], tiers: SourceTiers): TpFeed[] =>
  feeds.filter((f) => {
    if (f.reporter) return tiers.reporterTiers.has(REPORTERS.find((r) => r.name === f.reporter)?.tier ?? 0);
    if (f.outlet) return tiers.outlets;
    return false;
  });

export const TP_FEEDS: TpFeed[] = [...reporterFeeds, ...romanoYoutube, ...outletFeeds];

export const reporterOfFeed = (feedId: string): string | undefined => TP_FEEDS.find((f) => f.id === feedId)?.reporter;
export const outletOfFeed = (feedId: string): string | undefined => TP_FEEDS.find((f) => f.id === feedId)?.outlet;

/** Names looked for in the item text when the feed itself is not a reporter query (folded comparison happens at the call site). */
export const REPORTER_NAMES = REPORTERS.map((r) => r.name);

/** TP_PRIORITY_REPORTERS: comma list of reporter ids or X handles whose items rank first (default "romano,sabuncuoglu"). Empty = no priority. */
export function priorityReporterKeys(env: NodeJS.ProcessEnv = process.env): string[] {
  return (env.TP_PRIORITY_REPORTERS ?? "romano,sabuncuoglu").split(",").map((s) => s.trim().replace(/^@/, "").toLowerCase()).filter(Boolean);
}

/** The named reporter (of the list, accents and case ignored) is a priority one: matched by id or X handle. */
export function isPriorityReporter(name: string | undefined, keys: string[] = priorityReporterKeys()): boolean {
  const k = name ? fold(name) : "";
  const r = k ? REPORTERS.find((x) => fold(x.name) === k) : undefined;
  return !!r && (keys.includes(r.id.toLowerCase()) || keys.includes(r.handle.toLowerCase()));
}
