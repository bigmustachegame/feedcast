// Ingest for @transferpacks: the transfer-relevant feeds of the news pipeline (src/ingest/feeds.ts, read only), the same betting / junk /
// listing filters, then a cheap wording filter so only items that look like a move are sent to the classifier. Items already sent
// (state.seen) are skipped, so a deal is classified once. Tabloid feeds (trust < 4) are left out: the stage evidence has to be good.

import { filterItems } from "../ingest/filter.js";
import { fetchAll } from "../ingest/rss.js";
import type { RawItem } from "../types.js";
import { fold } from "../util/text.js";
import { MAX_BATCH } from "./classify.js";
import { REPORTER_NAMES, TP_FEEDS, feedsForSourceTiers, isPriorityReporter, outletOfFeed, priorityReporterKeys, reporterOfFeed, sourceTiersFromEnv } from "./feeds.js";
import { outletFromName, sourceOf } from "./source.js";
import type { ItemSnapshot } from "./types.js";

/** Items older than this are never posted (item age at post time is checked again in the pipeline). */
export const MAX_ITEM_AGE_HOURS = 36;

/** The feeds read on a run: TP_FEEDS under the TP_SOURCE_TIERS rule (a feed that can never carry a source is not fetched). */
export const tpFeeds = () => feedsForSourceTiers(TP_FEEDS, sourceTiersFromEnv());

/** Wording that moves players. Deliberately wide: the classifier decides, this only saves quota. */
const MOVE_RE =
  /\b(transfer|sign(s|ed|ing|ings)?|bid|bids|offer(s|ed)?|deal|move|moves|join(s|ed|ing)?|talks|interest(ed)?|target(s|ed)?|loan|here we go|medical|agree[sd]?|agreement|swoop|approach(es|ed)?|enquir\w*|inquir\w*|linked|set to|close to|release clause|contract|fee|free agent|poised|eyes?|eyeing|want(s|ed)?|race for|battle for|unveil(s|ed)?|announce[sd]?|official(ly)?|reject(s|ed)?|turn(s|ed)? down|pull(s|ed)? out)\b|\b(transfer\w*|teklif\w*|anlas\w*|imza\w*|ilgi\w*|gorus\w*|saglik kontrol\w*|resmen|bonservis\w*|kiralik|sozlesme\w*|reddet\w*|hedef\w*|gozde|forma giy\w*|kadrosuna|katil\w*|ayril\w*)\b|[£€$]\s?\d/;

/** The same for the other languages of the outlets (folded, accents dropped): Spanish, Italian, German, French, Portuguese, Dutch. Wide on purpose, the classifier decides. */
const MOVE_INTL_RE =
  /\b(fichaj\w*|ficha(r|n|ra|ria|do)?|traspas\w*|cesion|cedid\w*|oferta\w*|ofrece\w*|clausula|acuerdo|refuerzo\w*|incorpor\w*|pretende|apunta|negoci\w+|reconocimiento medico|llega|calciomercato|trattativ\w*|acquist\w*|colpo|prestito|cessione|ingaggi\w*|offerta|accordo|ufficial\w*|visite mediche|firma\w*|vuole|nel mirino|riscatto|svincolat\w*|rinforz\w*|wechsel\w*|verpflicht\w*|einigung|angebot|ablose|leihe|verleih\w*|medizincheck|unterschreibt|offiziell|neuzugang|im visier|auf dem zettel|transfert\w*|recrue|recrut\w*|mercato|offre|accord|officiel\w*|visite medicale|signature|piste|dans le viseur|cible|arrivee|transferenc\w*|contrata\w*|reforco\w*|proposta|emprestimo|acordo|oficial\w*|exames medicos|assina\w*|alvo|negocia\w*|overgang|bod|akkoord|huur\w*|medische keuring|officieel|aanwinst|versterking|op het oog)\b/;

/** Roundups, live blogs and paper columns: never a single move, dropped whatever else they say. Folded text. */
const ROUNDUP_RE = /\b(paper talk|the papers|(monday|tuesday|wednesday|thursday|friday|saturday|sunday)'?s papers|newspaper (round-?up|talk|gossip)|transfer (news )?(live|centre|center|talk|gossip|round-?up|blog)|(transfer )?gossip|live blog|live updates|latest news live|rumou?r mill)\b|\blive\b\s*[:|-]|[:|-]\s*live\b/;

/** News that is not about a move: injuries and return dates, press conferences, statements and reactions, match reports, manager hires. Folded text, several languages. */
const NOT_A_MOVE_RE =
  /\b(injur\w*|ruled out|rules? out|sidelined|return date|returns? (to|from) (training|action)|back in training|fitness (doubt|update|test|worry|boost)|doubtful|hamstring|ligament|surgery|suspen(ded|sion)|press conference|pre-?match|post-?match|match report|player ratings|man of the match|reacts?|reaction|statement|speaks? (out|after)|said after|touchline|sacked|sacks|dismissed|new (head )?(coach|manager)|(head )?coach appointed|appoints?|appointed|lesion\w*|lesionad\w*|infortun\w*|rueda de prensa|conferenza stampa|verletz\w*|ausfall\w*|pressekonferenz|blessure\w*|blesse\w*|conference de presse|lesao|lesoes|conferencia de imprensa|geblesseerd|persconferentie|sakatl\w*|aciklama\w*|basin toplantisi|teknik direktor\w*)\b/;

/** Wording of a move that outweighs the words above ("Chelsea injury blow: club bid for striker"). Deliberately narrower than MOVE_RE: no "contract", "deal", "move". Folded text. */
const CLEAR_MOVE_RE =
  /\b(sign(s|ed|ing|ings)?|signing|bid|bids|loan|here we go|medical|swoop|release clause|free agent|fee|transfer\w*|joins?|joined|joining|offer(s|ed)?|enquir\w*|inquir\w*|approach(es|ed)?|unveil\w*|agree[sd]? (a |the )?(deal|fee|terms|move)|bonservis\w*|imza\w*|teklif\w*|anlas\w*|kiralik|resmen|resmi (aciklama|duyuru)|ofert\w*|ofrece\w*|propuesta|offerta|proposta|fichaj\w*|traspas\w*|calciomercato|trattativ\w*|ingaggi\w*|prestito|wechsel\w*|verpflicht\w*|angebot|transfert\w*|recrut\w*|transferenc\w*|contrata\w*|reforco\w*|emprestimo|overgang)\b|[£€$]\s?\d/;

/** True when the item is about injuries, statements, match reports, manager hires or is a roundup / live blog, and is not clearly a move. */
export function isNotAMove(it: Pick<RawItem, "title" | "summary" | "link">): boolean {
  const f = fold(`${it.title} ${it.summary}`);
  if (ROUNDUP_RE.test(f) || /\/live(-blog)?\//.test(it.link ?? "")) return true;
  return NOT_A_MOVE_RE.test(f) && !CLEAR_MOVE_RE.test(f);
}

export interface IngestStats {
  feeds: string;
  fetched: number;
  afterFilter: number;
  /** Dropped as injuries, statements, match reports, manager hires, roundups (isNotAMove). */
  notMoves: number;
  looksLikeMove: number;
  unseen: number;
  /** Unseen moves of no known source (requireSource): left out. */
  unknownSource: number;
  sent: number;
}

const REPORTER_RES = REPORTER_NAMES.map((n) => ({ name: n, re: new RegExp(`\\b${fold(n).replace(/[^a-z0-9]+/g, " ")}\\b`) }));
/** A reporter of the list named in the item text (whole words: "Matt Law" is not "Matt Lawson"). */
const textReporter = (it: RawItem): string | undefined => {
  const f = fold(`${it.title} ${it.summary}`).replace(/[^a-z0-9]+/g, " ");
  return REPORTER_RES.find((r) => r.re.test(f))?.name;
};
const snap = (it: RawItem, reporter?: string, outlet?: string): ItemSnapshot => {
  const rep = reporter ?? reporterOfFeed(it.feedId) ?? textReporter(it);
  const out = outlet ?? outletOfFeed(it.feedId) ?? outletFromName(it.source);
  return { id: it.id, feedId: it.feedId, title: it.title, summary: it.summary, link: it.link, source: it.source, publishedAt: it.publishedAt, trust: it.trust, ...(rep ? { reporter: rep } : {}), ...(out ? { outlet: out } : {}) };
};

/** Pure selection step (tests call it with fixture items). requireSource: only items of a known source (reporter of the list, approved outlet) go on. */
export function selectItems(raw: RawItem[], opts: { now: Date; seen: Set<string>; maxAgeHours?: number; max?: number; requireSource?: boolean }): { items: ItemSnapshot[]; stats: Omit<IngestStats, "feeds"> } {
  const mixed = new Set(tpFeeds().filter((f) => f.needsFootballCheck).map((f) => f.id));
  const { kept } = filterItems(raw, { now: opts.now, maxAgeHours: opts.maxAgeHours ?? MAX_ITEM_AGE_HOURS, mixedFeeds: mixed });
  const notMoves = kept.filter(isNotAMove);
  const moves = kept.filter((it) => !notMoves.includes(it) && (MOVE_RE.test(fold(`${it.title} ${it.summary}`)) || MOVE_INTL_RE.test(fold(`${it.title} ${it.summary}`))));
  const byId = new Map<string, RawItem>();
  /** Reporter and outlet per item id: the first feed that is a reporter query (an outlet feed) wins (the same headline can come from several feeds). */
  const reporters = new Map<string, string>();
  const outlets = new Map<string, string>();
  for (const it of moves) {
    const prev = byId.get(it.id);
    if (!prev || it.trust > prev.trust) byId.set(it.id, it);
    const r = reporterOfFeed(it.feedId);
    if (r && !reporters.has(it.id)) reporters.set(it.id, r);
    const o = outletOfFeed(it.feedId);
    if (o && !outlets.has(it.id)) outlets.set(it.id, o);
  }
  const snaps = new Map([...byId.values()].filter((it) => !opts.seen.has(it.id)).map((it) => [it.id, snap(it, reporters.get(it.id), outlets.get(it.id))] as const));
  const unseen = [...snaps.keys()].map((id) => byId.get(id)!);
  const known = opts.requireSource ? unseen.filter((it) => sourceOf(snaps.get(it.id)!)) : unseen;
  // Priority reporters (TP_PRIORITY_REPORTERS) first, then trusted sources, then newest: a first run with a long backlog classifies the best items, the rest follow on later runs.
  const ageH = (it: RawItem) => (opts.now.getTime() - Date.parse(it.publishedAt)) / 3_600_000;
  const prio = priorityReporterKeys();
  const priority = (it: RawItem) => (isPriorityReporter(snaps.get(it.id)?.reporter, prio) ? 1 : 0);
  known.sort((a, b) => priority(b) - priority(a) || b.trust - a.trust - (ageH(b) - ageH(a)) / 12);
  const sent = known.slice(0, opts.max ?? MAX_BATCH);
  return {
    items: sent.map((it) => snaps.get(it.id)!),
    stats: { fetched: raw.length, afterFilter: kept.length, notMoves: notMoves.length, looksLikeMove: byId.size, unseen: unseen.length, unknownSource: unseen.length - known.length, sent: sent.length },
  };
}

export async function ingest(now: Date, seen: Set<string>, log: (m: string) => void, opts: { requireSource?: boolean } = {}): Promise<{ items: ItemSnapshot[]; stats: IngestStats }> {
  const feeds = tpFeeds();
  const results = await fetchAll(feeds);
  for (const r of results) if (r.error) log(`feed ${r.feed.id} failed: ${r.error}`);
  const ok = results.filter((r) => !r.error).length;
  if (ok === 0) throw new Error("no feed could be fetched");
  const sel = selectItems(
    results.flatMap((r) => r.items),
    { now, seen },
  );
  return { items: sel.items, stats: { feeds: `${ok}/${results.length}`, ...sel.stats } };
}
