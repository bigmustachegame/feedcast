// Ingest for @transferpacks: the transfer-relevant feeds of the news pipeline (src/ingest/feeds.ts, read only), the same betting / junk /
// listing filters, then a cheap wording filter so only items that look like a move are sent to the classifier. Items already sent
// (state.seen) are skipped, so a deal is classified once. Tabloid feeds (trust < 4) are left out: the stage evidence has to be good.

import { filterItems } from "../ingest/filter.js";
import { fetchAll } from "../ingest/rss.js";
import type { RawItem } from "../types.js";
import { fold } from "../util/text.js";
import { MAX_BATCH } from "./classify.js";
import { REPORTER_NAMES, TP_FEEDS, reporterOfFeed } from "./feeds.js";
import type { ItemSnapshot } from "./types.js";

/** Items older than this are never posted (item age at post time is checked again in the pipeline). */
export const MAX_ITEM_AGE_HOURS = 36;

export const tpFeeds = () => TP_FEEDS;

/** Wording that moves players. Deliberately wide: the classifier decides, this only saves quota. */
const MOVE_RE =
  /\b(transfer|sign(s|ed|ing|ings)?|bid|bids|offer(s|ed)?|deal|move|moves|join(s|ed|ing)?|talks|interest(ed)?|target(s|ed)?|loan|here we go|medical|agree[sd]?|agreement|swoop|approach(es|ed)?|enquir\w*|inquir\w*|linked|set to|close to|release clause|contract|fee|free agent|poised|eyes?|eyeing|want(s|ed)?|race for|battle for|unveil(s|ed)?|announce[sd]?|official(ly)?|reject(s|ed)?|turn(s|ed)? down|pull(s|ed)? out)\b|\b(transfer\w*|teklif\w*|anlas\w*|imza\w*|ilgi\w*|gorus\w*|saglik kontrol\w*|resmen|bonservis\w*|kiralik|sozlesme\w*|reddet\w*|hedef\w*|gozde|forma giy\w*|kadrosuna|katil\w*|ayril\w*)\b|[£€$]\s?\d/;

export interface IngestStats {
  feeds: string;
  fetched: number;
  afterFilter: number;
  looksLikeMove: number;
  unseen: number;
  sent: number;
}

const textReporter = (it: RawItem): string | undefined => REPORTER_NAMES.find((n) => fold(`${it.title} ${it.summary}`).includes(fold(n)));
const snap = (it: RawItem, reporter?: string): ItemSnapshot => ({ id: it.id, feedId: it.feedId, title: it.title, summary: it.summary, link: it.link, source: it.source, publishedAt: it.publishedAt, trust: it.trust, reporter: reporter ?? reporterOfFeed(it.feedId) ?? textReporter(it) });

/** Pure selection step (tests call it with fixture items). */
export function selectItems(raw: RawItem[], opts: { now: Date; seen: Set<string>; maxAgeHours?: number; max?: number }): { items: ItemSnapshot[]; stats: Omit<IngestStats, "feeds"> } {
  const mixed = new Set(tpFeeds().filter((f) => f.needsFootballCheck).map((f) => f.id));
  const { kept } = filterItems(raw, { now: opts.now, maxAgeHours: opts.maxAgeHours ?? MAX_ITEM_AGE_HOURS, mixedFeeds: mixed });
  const moves = kept.filter((it) => MOVE_RE.test(fold(`${it.title} ${it.summary}`)));
  const byId = new Map<string, RawItem>();
  /** Reporter per item id: the first feed that is a reporter query wins (the same headline can come from several feeds). */
  const reporters = new Map<string, string>();
  for (const it of moves) {
    const prev = byId.get(it.id);
    if (!prev || it.trust > prev.trust) byId.set(it.id, it);
    const r = reporterOfFeed(it.feedId);
    if (r && !reporters.has(it.id)) reporters.set(it.id, r);
  }
  const unseen = [...byId.values()].filter((it) => !opts.seen.has(it.id));
  // Trusted sources first, then newest: a first run with a long backlog classifies the best items, the rest follow on later runs.
  const ageH = (it: RawItem) => (opts.now.getTime() - Date.parse(it.publishedAt)) / 3_600_000;
  unseen.sort((a, b) => b.trust - a.trust - (ageH(b) - ageH(a)) / 12);
  const sent = unseen.slice(0, opts.max ?? MAX_BATCH);
  return { items: sent.map((it) => snap(it, reporters.get(it.id))), stats: { fetched: raw.length, afterFilter: kept.length, looksLikeMove: byId.size, unseen: unseen.length, sent: sent.length } };
}

export async function ingest(now: Date, seen: Set<string>, log: (m: string) => void): Promise<{ items: ItemSnapshot[]; stats: IngestStats }> {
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
