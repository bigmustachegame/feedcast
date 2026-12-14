// One @transferpacks run: ingest -> one batched classification -> evidence rules -> pool -> rank -> resolve (Wikipedia, photo, cutout,
// crests) -> voice line -> reel -> caption -> publish (or dry run). At most 1 post per run (MAX_PER_RUN), 6 per UTC day.

import { copyFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { GITHUB } from "../config.js";
import { type Logger } from "../publish/http.js";
import { checkPublishingQuota, listRecentMedia, PublishSkipped } from "../publish/instagram.js";
import { createMediaHost, verifyPublicUrls, type MediaFile } from "../publish/mediaHost.js";
import { cardStats } from "../data/playerStats.js";
import { renderTransferCard, renderTransferPack, type TransferCardResult } from "../render/transferCard.js";
import { isK9Theme } from "../render/k9Theme.js";
import { TRANSFERPACKS } from "../render/transferPacksBrand.js";
import { sha, utcDate } from "../util/text.js";
import { buildCaption, buildPackCaption, buildPackThreadsText, buildThreadsText, type CaptionInput } from "./caption.js";
import { editorialFacts, writeEditorial, type EditorialCall } from "./editorial.js";
import { classifyItems, type Classify } from "./classify.js";
import { cardMoney, cardMoneyText } from "./money.js";
import { ingest, MAX_ITEM_AGE_HOURS } from "./ingest.js";
import { seedOf } from "../render/sfx.js";
import { headlineLine, voiceLine, type DealFacts } from "./lines.js";
import { fameWord, MIN_SCORE, popularityBonus, preScore } from "./rank.js";
import { regionBonus, regionGate } from "./region.js";
import { candidateSource, sourceLine } from "./source.js";
import { averageViews, findPlayerPage, resolveDeal, SkipDefinitive, type PlayerPage, type ResolvedDeal } from "./resolve.js";
import { facebookPublisher, instagramPublisher, PUBLISHERS, threadsPublisher, tiktokPublisher, youtubePublisher, type MediaUrls } from "./publishers.js";
import { ageHours, canPost, MAX_ATTEMPTS, type TpStore } from "./state.js";
import { loadK9Assets } from "./k9Assets.js";
import { AI_CALLS_PER_DAY, faceOnCdn, k9AiCalls, k9CacheDir, resetK9Ai } from "./k9Face.js";
import { buildK9Card, fmPortraitCheck, type K9CardParts } from "./k9Card.js";
import { manualCandidates, type ManualDeal } from "./manual.js";
import { buyerKey, packKeys, packMates } from "./pack.js";
import type { Candidate, ItemSnapshot, PostRecord } from "./types.js";

export const MAX_PER_RUN = Number(process.env.TP_MAX_PER_RUN || 1);
/** After this many real Cloudflare failures (not quota / budget) for one rumour Cloudflare is not asked again; the rumour keeps waiting for the Kaggle face job until the item expires. */
export const MAX_FACE_TRIES = 3;
export const MAX_PER_DAY = Number(process.env.TP_MAX_PER_DAY || 6);
/**
 * Automatic runs post only deals of a known source: a reporter of the owner's list or an approved outlet (feeds.ts, source.ts). TP_REQUIRE_SOURCE=off disables;
 * the old name TP_REQUIRE_REPORTER still works (the new one wins when both are set). Manual posts are not affected.
 */
export const requireSourceFrom = (env: NodeJS.ProcessEnv = process.env): boolean => !/^(0|off|false|no)$/i.test(env.TP_REQUIRE_SOURCE ?? env.TP_REQUIRE_REPORTER ?? "");
export const REQUIRE_SOURCE = requireSourceFrom();
/** The source gate: with `require`, only candidates of a known source (reporter of the list or approved outlet, or a manual source) stay. */
export const sourceGate = <T extends Pick<Candidate, "item" | "source">>(list: T[], require = REQUIRE_SOURCE): T[] => (require ? list.filter((c) => candidateSource(c)) : list);
/** @deprecated old name of REQUIRE_SOURCE (the rule used to be "a reporter of the list"). */
export const REQUIRE_REPORTER = REQUIRE_SOURCE;
/** The `--max` / max input: an integer from 1 to the daily cap. undefined when not given; anything else (NaN, 0, 2.5, over the cap) throws, so a typo never silently posts nothing or too much. */
export function parseMaxPosts(raw: string | undefined, cap: number = MAX_PER_DAY): number | undefined {
  if (raw === undefined || raw.trim() === "") return undefined;
  const n = Number(raw.trim());
  if (!Number.isInteger(n) || n < 1 || n > cap) throw new Error(`max must be a whole number from 1 to ${cap} (TP_MAX_PER_DAY), got "${raw}"`);
  return n;
}

/** How many top candidates get the cheap Wikipedia lookup (page + pageviews) before the heavy resolution. */
const LOOKUPS = 8;

export interface RunOptions {
  store: TpStore;
  log: Logger;
  now: Date;
  dryRun: boolean;
  outRoot: string;
  maxPerRun?: number;
  maxPerDay?: number;
  /** Fixture mode: these items and this classifier instead of the live feeds and Gemini. */
  fixture?: { items: ItemSnapshot[]; classify: Classify };
  /** Classifier for live runs (Gemini); absent = no key, the run still renders from the pool. */
  classify?: Classify;
  /** The editorial caption writer (Gemini, one call per post); absent = the deterministic templates. */
  editorial?: EditorialCall;
  /**
   * Persists the state NOW (live runs only; the script saves state/ and commits + pushes it to main). Called with the in-flight marker right before
   * media_publish and again right after the post is recorded, so a run killed at any point leaves a state the next run can reconcile from.
   * A failure at "publishing" aborts the post (nothing is live yet); a failure after it is logged, the final commit retries.
   */
  checkpoint?: (why: string) => void;
  /** Tests: false = never call Cloudflare (a missing portrait is then a deferral). */
  allowAi?: boolean;
  /** Manual post (workflow_dispatch inputs, see manual.ts): no news discovery, these deals are built directly (one reel, up to 3 cards of one buyer). */
  manual?: ManualDeal[];
}

export interface RunSummary {
  /** One entry per reel: a pack reel lists its players joined with " + " and its cards in `cards`. */
  posted: { cards?: number; postId: string; key: string; player: string; from: string; to: string; stage: string; evidence: string; voiceLine: string; caption: string; threadsText: string; dir: string; permalink?: string }[];
  note: string;
}

/**
 * Posts a candidate may be considered for: not failed, stage rule passed, strong enough. `faceReady`: keys of rumours that were waiting for their portrait and whose
 * portrait is in the media repo now: they go first (a small deal that waited for the Kaggle job must not starve behind higher-scored rumours that still have no face).
 */
export function eligible(pool: Candidate[], store: TpStore, now: Date, dryRun: boolean, faceReady: ReadonlySet<string> = new Set()): { c: Candidate; score: number }[] {
  return pool
    .filter((c) => !c.failed && ageHours(c, now) <= MAX_ITEM_AGE_HOURS)
    .filter((c) => {
      const last = store.lastPost(c.key) ?? (dryRun ? store.lastDryRun(c.key) : undefined);
      return canPost(last, c.stage).ok;
    })
    .map((c) => ({ c, score: preScore(c, now) }))
    .filter((x) => x.score >= MIN_SCORE)
    // Europe (Turkey included) is preferred: a small bonus after the threshold, so it orders the deals but never lets a weak one in
    .map((x) => ({ c: x.c, score: x.score + regionBonus(x.c.cls.toClub, `${x.c.item.title} ${x.c.item.summary}`) }))
    // rumours waiting for their k9 portrait go behind fresh ones (they must not crowd the lookups out while the AI budget is used up), unless the portrait is there now
    .sort((a, b) => faceRank(a.c, faceReady) - faceRank(b.c, faceReady) || b.score - a.score);
}

const faceRank = (c: Candidate, faceReady: ReadonlySet<string>): number => (faceReady.has(c.key) ? 0 : c.deferred ? 2 : 1);

/** Keys of the rumours waiting for a portrait that exists now (generated by the Kaggle job into the media repo, or found in the local cache). */
export async function waitingWithFace(pool: Candidate[], log: Logger, has: (uid: string) => Promise<boolean> = faceOnCdn): Promise<Set<string>> {
  const ready = new Set<string>();
  for (const c of pool) {
    const uid = c.deferred?.uid;
    if (!uid || c.failed) continue;
    if (existsSync(join(k9CacheDir(), `${uid}.png`)) || (await has(uid))) {
      ready.add(c.key);
      log.info(`k9: the portrait of ${c.cls.player} (FM ${uid}) is available now, he goes first`);
    }
  }
  return ready;
}

/** Cloudflare calls a DRY run may spend (it shares the live daily total, but its calls are not recorded in the committed state, so it is kept small). */
export const AI_CALLS_PER_DRY_RUN = Number(process.env.TP_K9_AI_DRYRUN ?? 2);

/** Cloudflare calls a run may still make: what is left of the day's total; a dry run only a small part of it. */
export const aiBudget = (dryRun: boolean, usedToday: number): number => {
  const left = Math.max(0, AI_CALLS_PER_DAY - usedToday);
  return dryRun ? Math.min(left, AI_CALLS_PER_DRY_RUN) : left;
};

/** Cards a run may still post: the daily cap counts CARDS (every card of a pack is one recorded post), so a pack is trimmed to what is left. A manual post is not capped. */
export const cardsAllowed = (perDay: number, recordedToday: number, doneThisRun: number, manual: boolean): number => (manual ? Infinity : perDay - recordedToday - doneThisRun);

/** One run. The Cloudflare calls of the run are ALWAYS added to the day's count in the state (in a finally), whatever the run ends with. */
export async function runPipeline(o: RunOptions): Promise<RunSummary> {
  const day = utcDate(o.now);
  const before = o.store.state.aiUsage?.day === day ? o.store.state.aiUsage.calls : 0;
  resetK9Ai(aiBudget(o.dryRun, before));
  try {
    return await runCore(o, before);
  } finally {
    if (isK9Theme()) o.store.state.aiUsage = { day, calls: before + k9AiCalls() };
  }
}

async function runCore(o: RunOptions, aiToday: number): Promise<RunSummary> {
  const { store, log, now, dryRun } = o;
  const summary: RunSummary = { posted: [], note: "" };
  const day = utcDate(now);
  const perDay = o.maxPerDay ?? MAX_PER_DAY;
  const perRun = o.maxPerRun ?? MAX_PER_RUN;
  // k9 theme: every reel carries the illustrated FM-based portrait, nothing else. Without the assets folder nothing can be posted: fail loudly, touch no state.
  const k9 = isK9Theme();
  const assets = k9 ? loadK9Assets() : null;
  if (k9 && !assets) throw new Error("the k9 theme needs the FM assets: TP_ASSETS_DIR must point at a checkout of transferpacks-assets (data/*.csv, faces/, logos/). Nothing was posted. TP_THEME=classic brings back the old look.");
  if (k9) log.info(`k9 assets: ${assets!.players.length} players, ${assets!.clubs.length} clubs, ${assets!.extra.size} extra rows; AI portraits today ${aiToday}/${AI_CALLS_PER_DAY}`);

  const manual = o.manual?.length ? manualCandidates(o.manual, now) : null;
  store.prunePool(now);
  if (store.state.inflight && !dryRun) {
    // a post of an earlier run may be live without a record (killed after media_publish): settle that first; if it cannot be settled, post nothing (it could be posted twice)
    try {
      await reconcileInflight(store, log);
      o.checkpoint?.("in-flight marker settled");
    } catch (err) {
      summary.note = `could not settle the in-flight post ${store.state.inflight.postId}: ${(err as Error).message}; nothing is posted until it is settled`;
      log.warn(summary.note);
      return summary;
    }
  }
  // a manual post is an explicit request: the daily cap of the automatic runs does not stop it (the Instagram publishing quota still does)
  if (!manual && store.postsOn(day) >= perDay) {
    summary.note = `daily cap reached (${store.postsOn(day)}/${perDay})`;
    log.info(summary.note);
    return summary;
  }

  // 1-3. ingest, classify once, evidence rules, pool
  if (manual) log.info(`manual post: ${manual.map((c) => `${c.cls.player} (${c.cls.fromClub ?? "?"} -> ${c.cls.toClub}, ${c.stage})`).join("; ")}`);
  const src = manual ? { items: [], stats: null } : o.fixture ? { items: o.fixture.items, stats: null } : await ingest(now, store.seen(), (m) => log.warn(m), { requireSource: REQUIRE_SOURCE });
  if (src.stats) log.info(`ingest: feeds ${src.stats.feeds}, ${src.stats.fetched} items, ${src.stats.afterFilter} after filters, ${src.stats.notMoves} not transfers (injury, statement, roundup ...), ${src.stats.looksLikeMove} look like a move, ${src.stats.unseen} unseen, ${src.stats.unknownSource} of no known source, ${src.stats.sent} to classify`);
  const classify = o.fixture?.classify ?? o.classify;
  if (src.items.length && classify) {
    try {
      const res = await classifyItems(src.items, classify, now);
      for (const d of res.dropped) log.info(`classify: dropped [${d.index}] ${src.items[d.index]?.title.slice(0, 60) ?? "?"}: ${d.why}`);
      for (const d of res.moneyNotes) log.info(`classify: money dropped [${d.index}] ${src.items[d.index]?.title.slice(0, 60) ?? "?"}: ${d.why}`);
      for (const c of res.candidates) log.info(`classify: ${c.cls.player} ${c.cls.fromClub ?? "?"} -> ${c.cls.toClub} ${c.stage.toUpperCase()}${c.stageNote ? ` (${c.stageNote})` : ""}${c.money ? ` {${cardMoneyText(c.money)}}` : ""}${candidateSource(c) ? ` [${candidateSource(c)}]` : ""} | "${c.cls.quote}"`);
      // owner rule: only deals of a known source are posted (a reporter of the list, or an approved outlet, see feeds.ts); anything else is dropped
      const kept = sourceGate(res.candidates);
      for (const c of res.candidates) if (!kept.includes(c)) log.info(`skip (no known source): ${c.cls.player} ${c.cls.fromClub ?? "?"} -> ${c.cls.toClub} | ${c.item.feedId} / ${c.item.source}`);
      store.addToPool(kept);
      store.markSeen(src.items.map((i) => i.id), now);
    } catch (err) {
      log.warn(`classify failed, the items stay unseen for the next run: ${(err as Error).message}`);
    }
  } else if (src.items.length) log.info("classify: no GEMINI_API_KEY, only the pool is used");

  // 4. rank: cheap score, then the Wikipedia page + pageviews of the best few
  // manual: the typed deals in the order typed (the first opens the pack), no score gate and no dedupe against earlier posts
  // k9: rumours that waited for a portrait which has appeared in the media repo since (Kaggle face job) are tried first
  const faceReady = k9 && !manual ? await waitingWithFace(store.state.pool, log) : new Set<string>();
  const allEligible = manual ? [] : eligible(store.state.pool, store, now, dryRun, faceReady).filter((e) => sourceGate([e.c]).length > 0);
  const ranked = manual ? manual.map((c, i) => ({ c, score: 1000 - i })) : allEligible.slice(0, LOOKUPS);
  if (!manual) log.info(`pool: ${store.state.pool.length} candidates, ${allEligible.length} eligible (score >= ${MIN_SCORE})`);
  const looked: { c: Candidate; page: PlayerPage; views: number; score: number }[] = [];
  const lookUp = async (c: Candidate, score: number) => {
    try {
      const page = await findPlayerPage(c.cls.player);
      if (!page) {
        c.failed = "no English Wikipedia footballer article with a football infobox";
        log.info(`skip ${c.cls.player}: ${c.failed}`);
        return;
      }
      const views = await averageViews(page.title, now);
      // region rule: a buying club outside Europe (or on no list) only for a big player; a manual post is an explicit request and is not gated
      if (!manual) {
        const g = regionGate(c, views);
        if (!g.ok) {
          c.failed = `${g.why}`;
          log.info(`skip ${c.cls.player} -> ${c.cls.toClub}: ${g.why}`);
          return;
        }
        if (g.region !== "europe") log.info(`region: ${c.cls.player} -> ${c.cls.toClub}: ${g.why}`);
      }
      looked.push({ c, page, views, score: score + popularityBonus(views) });
    } catch (err) {
      c.attempts = (c.attempts ?? 0) + 1;
      log.warn(`lookup ${c.cls.player}: ${(err as Error).message}`);
    }
  };
  for (const { c, score } of ranked) await lookUp(c, score);
  // k9 packs: rumours of the same buying club as the best three, just outside the lookup window, are looked up too so they can join a pack
  if (isK9Theme() && !manual) {
    const buyers = new Set([...looked].sort((a, b) => b.score - a.score).slice(0, 3).map((x) => buyerKey(x.c.cls.toClub)));
    for (const { c, score } of allEligible.slice(LOOKUPS).filter((x) => buyers.has(buyerKey(x.c.cls.toClub))).slice(0, 4)) await lookUp(c, score);
  }
  looked.sort((a, b) => b.score - a.score);
  if (manual && looked.length < manual.length) log.warn(`manual post: ${manual.length - looked.length} of ${manual.length} players have no English Wikipedia footballer article and are left out`);

  // 5-9. build and publish, best first, until the run limit. In the k9 theme the best rumour opens a pack together with the other rumours of the same
  // buying club (up to 3 cards, see pack.ts); every other rumour is a single-card reel.
  const portraitOpts = assets ? fmPortraitCheck(assets) : {};
  const packs = k9 && (process.env.TP_PACKS ?? "on") !== "off";
  const consumed = new Set<string>();
  // The daily cap counts CARDS (every card of a pack is a recorded post, see store.postsOn), not reels: a pack is trimmed to what is left of the day.
  let cardsDone = 0;
  const allowance = () => cardsAllowed(perDay, store.postsOn(day), cardsDone, !!manual);
  for (const l of looked) {
    if (summary.posted.length >= perRun) break;
    if (allowance() < 1) break;
    if (consumed.has(l.c.key)) continue;
    consumed.add(l.c.key);
    const { c } = l;
    const postId = store.freePostId(`${day.replaceAll("-", "")}-tp${sha(`${c.key}:${c.stage}`, 6)}`);
    const dir = resolve(o.outRoot, postId);
    mkdirSync(dir, { recursive: true });
    log.info(`\n== ${c.cls.player} -> ${c.cls.toClub} ${c.stage.toUpperCase()} (score ${l.score.toFixed(1)}, ${Math.round(l.views)} views/day)`);
    let deal: ResolvedDeal;
    try {
      deal = await resolveDeal(c, l.page, l.views, dir, log, portraitOpts);
    } catch (err) {
      noteResolveFailure(c, err, log);
      continue;
    }
    const seed = seedOf(postId);
    const leadCard = await readyCard(o, c, deal, seed, assets);
    if (!leadCard) continue; // deferred (the rumour stays in the pool) or skipped; the next rumour may open a pack of its own
    const cards: PackCard[] = packs
      ? await gatherPack(leadCard, packMates(l, looked.filter((x) => !consumed.has(x.c.key))).slice(1), async (m) => {
          consumed.add(m.c.key);
          log.info(`pack: + ${m.c.cls.player} -> ${m.c.cls.toClub} ${m.c.stage.toUpperCase()} (score ${m.score.toFixed(1)})`);
          const cdir = join(dir, `card-${sha(m.c.key, 6)}-src`);
          mkdirSync(cdir, { recursive: true });
          try {
            return await readyCard(o, m.c, await resolveDeal(m.c, m.page, m.views, cdir, log, portraitOpts), seed, assets);
          } catch (err) {
            noteResolveFailure(m.c, err, log);
            return null;
          }
        })
      : [leadCard];
    if (cards.length > allowance()) {
      log.info(`pack: ${cards.length} cards, ${allowance()} left of today's ${perDay}: trimmed (the rest stay in the pool)`);
      cards.length = allowance();
    }
    // a pack posts under the id of its cards together, a single card under its own id (unchanged)
    const nonce = manual ? `:m${now.getTime()}` : "";
    const reelId = cards.length > 1 || manual ? `${day.replaceAll("-", "")}-tp${sha(packKeys(cards) + nonce, 6)}` : postId;
    try {
      const rec = await buildAndPublish(o, cards, reelId, dir);
      summary.posted.push(rec);
      cardsDone += cards.length;
    } catch (err) {
      if (err instanceof PublishSkipped) {
        log.info(`publish skipped: ${err.message}`);
        break;
      }
      for (const x of cards) x.c.attempts = (x.c.attempts ?? 0) + 1;
      log.warn(`build/publish failed (attempt ${c.attempts}/${MAX_ATTEMPTS}): ${(err as Error).message}`);
      if (!dryRun) break; // publishing problems hit every candidate alike
    }
  }
  if (k9) {
    const deferred = (manual ?? store.state.pool).filter((c) => c.deferred && !c.failed);
    if (deferred.length) log.info(`k9: ${deferred.length} rumour(s) waiting for their portrait: ${deferred.map((c) => `${c.cls.player} (${c.deferred!.reason})`).join("; ")}`);
    // a manual post is an explicit request: if it could not be built, the run must say so (red), not end quietly
    if (manual && !summary.posted.length && manual.some((c) => c.deferred || c.failed)) throw new Error(`manual post not published: ${manual.map((c) => `${c.cls.player}: ${c.deferred?.reason ?? c.failed ?? "not built"}`).join("; ")}`);
  }
  summary.note = summary.posted.length ? `${summary.posted.length} post(s) ${dryRun ? "prepared (dry run)" : "published"}` : "nothing posted this run";
  log.info(summary.note);
  return summary;
}

/**
 * The cards of a pack: the lead, then every companion that is READY (a companion whose portrait is deferred or skipped, or that failed to resolve, is left out:
 * a pack never holds a card without its k9 portrait). One card left = a single-card reel.
 */
export async function gatherPack<T>(lead: PackCard, mates: T[], prepare: (m: T) => Promise<PackCard | null>): Promise<PackCard[]> {
  const cards = [lead];
  for (const m of mates) {
    const card = await prepare(m);
    if (card) cards.push(card);
  }
  return cards;
}

/** A rumour that was resolved: the candidate and everything the card needs (k9: the card input with its illustrated portrait). */
export interface PackCard {
  c: Candidate;
  deal: ResolvedDeal;
  parts?: K9CardParts;
}

/** The numbers and lines of one card, from the Wikipedia facts (only trustworthy numbers: a stat with no plausible value is left out, never guessed). */
function describeCard(c: Candidate, deal: ResolvedDeal, log: Logger) {
  const facts: DealFacts = { stage: c.stage, from: deal.from, to: deal.to, name: deal.spokenName, role: deal.role, fame: fameWord(deal.views), quote: c.cls.quote };
  const f = deal.facts;
  const stats = cardStats(f);
  if (f.checks.length) log.info(`facts: ${f.checks.join("; ")}`);
  if (stats.length < 4) log.warn(`facts: ${4 - stats.length} stat(s) left off the card (no trustworthy value)`);
  return { c, deal, f, facts, stats, line: voiceLine(facts), headline: headlineLine({ ...facts, fame: "" }).slice(0, 40) };
}

/**
 * Turns a resolved rumour into a card that may be published, or null. Classic theme: always. k9 theme: only with the illustrated portrait; when it cannot
 * be made now the rumour is DEFERRED (kept in the pool, retried on a later run, never published without it), and a player with no FM face is SKIPPED.
 */
export async function readyCard(o: RunOptions, c: Candidate, deal: ResolvedDeal, seed: number, assets: ReturnType<typeof loadK9Assets>): Promise<PackCard | null> {
  if (!isK9Theme() || !assets) return { c, deal };
  const d = describeCard(c, deal, o.log);
  // after MAX_FACE_TRIES real Cloudflare failures Cloudflare is not asked again for this rumour (it would only burn the daily budget), the rumour waits for the Kaggle portrait job
  const cfTries = c.deferred?.tries ?? 0;
  const out = await buildK9Card({ deal, stage: c.stage, stats: d.stats, money: cardMoney(c.money, c.stage), headline: d.headline, seed, assets, log: o.log, spokenName: c.cls.player, allowAi: (o.allowAi ?? true) && cfTries < MAX_FACE_TRIES });
  if (out.status === "ready") return { c, deal, parts: out.parts };
  if (out.status === "skip") {
    c.failed = out.reason;
    o.log.info(`skip ${c.cls.player}: ${out.reason}`);
    return null;
  }
  const tries = cfTries + (out.counts ? 1 : 0);
  c.deferred = { reason: out.reason, at: o.now.toISOString(), tries, uid: out.uid ?? c.deferred?.uid };
  if (tries >= MAX_FACE_TRIES) o.log.warn(`waiting for a face: ${c.cls.player}: ${out.reason} (Cloudflare failed ${tries} times and is not asked again; not published without its k9 portrait, kept until the item expires for the Kaggle face job)`);
  else o.log.warn(`waiting for a face: ${c.cls.player}: ${out.reason} (not published without its k9 portrait; Cloudflare tries ${tries}/${MAX_FACE_TRIES}, kept for a later run)`);
  return null;
}

/** A resolve failure is either final (no photo, not a footballer) or counts as one attempt. */
function noteResolveFailure(c: Candidate, err: unknown, log: Logger): void {
  if (err instanceof SkipDefinitive) {
    c.failed = err.message;
    log.info(`skip ${c.cls.player}: ${err.message}`);
  } else {
    c.attempts = (c.attempts ?? 0) + 1;
    log.warn(`resolve ${c.cls.player} failed (attempt ${c.attempts}/${MAX_ATTEMPTS}): ${(err as Error).message}`);
  }
}

/** Post id of the n-th card of a reel: the first keeps the reel id, the others get a suffix (each deal is recorded under its own key). */
export const cardPostId = (reelId: string, n: number): string => (n === 0 ? reelId : `${reelId}-c${n + 1}`);

async function buildAndPublish(o: RunOptions, cards: PackCard[], postId: string, dir: string): Promise<RunSummary["posted"][number]> {
  const { store, log, dryRun, now } = o;
  const k9 = isK9Theme();
  const pack = cards.length > 1;
  const lead = cards[0];
  const per = cards.map((x) => describeCard(x.c, x.deal, log));
  const seed = seedOf(postId);
  let render: TransferCardResult;
  const k9Parts: K9CardParts[] = [];
  if (k9) {
    // k9: always through the pack renderer (one card = the single-card reel). No voice-over: effects plus a music bed, seeded by the post id.
    for (const x of cards) {
      if (!x.parts) throw new Error(`${x.deal.fullName}: no k9 portrait, nothing is published without it`);
      k9Parts.push(x.parts);
    }
    render = await renderTransferPack(k9Parts.map((x) => x.input), dir, log);
  } else {
    const p = per[0];
    render = await renderTransferCard(
      {
        name: p.deal.fullName,
        position: p.deal.position,
        nationality: p.f.nationality,
        countryCode: p.f.countryCode,
        from: { name: p.deal.from, crestPath: p.deal.crests.from?.path },
        to: { name: p.deal.to, crestPath: p.deal.crests.to?.path },
        stage: p.c.stage,
        stats: p.stats,
        money: cardMoney(p.c.money),
        headline: p.headline,
        // no voice-over: the sound is synthesised effects plus a music bed, seeded by the post id (same id, same sound)
        voice: false,
        music: true,
        seed,
        cutoutPath: p.deal.cutoutPath,
        cutoutZoom: p.deal.cutoutStyle.zoom,
        cutoutFace: p.deal.cutoutFace,
        brand: TRANSFERPACKS,
      },
      dir,
      log,
    );
  }
  const capIns: CaptionInput[] = per.map((p, i) => {
    const shown = (label: string) => p.stats.find((x) => x.label === label)?.value;
    // an illustrated portrait is not the Commons photo: nothing to credit for it
    const photo = k9 ? undefined : { author: p.deal.photo.author, license: p.deal.photo.license };
    return { facts: p.facts, fullName: p.deal.fullName, age: shown("AGE"), nationality: p.f.nationality, apps: shown("MATCHES"), goals: shown("GOALS"), money: p.c.money, photo, source: candidateSource(p.c), seed: `${p.c.key}|${new Date().toISOString().slice(0, 10)}` };
  });
  // one editorial call per post (a pack = one call); anything the fact guard rejects, or a quota error, falls back to the templates
  const written = await writeEditorial(editorialFacts(capIns, per.map((p) => p.c.cls.quote)), o.editorial, log);
  if (written.editorial) capIns[0].editorial = written.editorial;
  const editorial = { angle: written.editorial?.angle ?? "", path: written.path, ...(written.notes.length ? { notes: written.notes } : {}) };
  const caption = pack ? buildPackCaption(capIns) : buildCaption(capIns[0]);
  const threadsText = pack ? buildPackThreadsText(capIns) : buildThreadsText(capIns[0]);
  const reelPath = resolve(dir, "reel.mp4");
  copyFileSync(render.path, reelPath);
  copyFileSync(render.coverJpgPath, resolve(dir, "cover-upload.jpg"));
  writeFileSync(resolve(dir, "caption.txt"), caption + "\n");
  writeFileSync(resolve(dir, "threads.txt"), threadsText + "\n");
  const names = per.map((p) => p.deal.fullName).join(" + ");
  const record = { postId, key: lead.c.key, player: names, from: pack ? [...new Set(per.map((p) => p.deal.from))].join(" / ") : lead.deal.from, to: lead.deal.to, stage: lead.c.stage, evidence: lead.c.cls.quote, voiceLine: per[0].line, caption, threadsText, editorial, dir };
  // Internal facts (item, evidence) stay in this JSON in the artifact / state, never in the caption; the caption only carries the source line.
  const detail = (p: (typeof per)[number], i: number) => ({ key: p.c.key, player: p.deal.fullName, from: p.deal.from, to: p.deal.to, stage: p.c.stage, reporter: p.c.item.reporter ?? null, source: candidateSource(p.c) ?? null, stageNote: p.c.stageNote ?? null, claimedStage: p.c.cls.stage, evidence: p.c.cls.quote, item: { title: p.c.item.title, feedId: p.c.item.feedId, publishedAt: p.c.item.publishedAt }, money: p.c.money ?? null, photo: p.deal.photo, photoTier: p.deal.photoTier, cutoutFace: p.deal.cutoutFace ?? null, cutoutStyle: p.deal.cutoutStyle, facts: { apps: p.f.career.apps, goals: p.f.career.goals, age: p.f.age, birthDate: p.f.birthDate, heightCm: p.f.heightCm, checks: p.f.checks, source: p.f.source, rows: p.f.career.rows }, crests: { from: p.deal.crests.from?.source ?? null, to: p.deal.crests.to?.source ?? null }, views: p.deal.views, k9: k9Parts[i]?.audit ?? null });
  writeFileSync(resolve(dir, "post.json"), JSON.stringify({ ...record, theme: k9 ? "k9" : "classic", cards: per.map(detail), reporter: lead.c.item.reporter ?? null, source: sourceLine(cards.map((x) => candidateSource(x.c))).replace(/^Source: /, "") || null, stageNote: lead.c.stageNote ?? null, claimedStage: lead.c.cls.stage, voiced: render.voiced, durationSec: render.durationSec }, null, 2));
  log.info(`reel: ${pack ? `pack of ${cards.length} cards, ` : ""}${render.durationSec.toFixed(1)} s, ${(render.bytes / 1048576).toFixed(1)} MB, no voice-over, music bed`);

  const pendings: Omit<PostRecord, "mediaId" | "permalink" | "postedAt">[] = per.map((p, i) => ({
    id: cardPostId(postId, i),
    key: p.c.key,
    player: p.deal.fullName,
    fromClub: p.deal.from,
    toClub: p.deal.to,
    stage: p.c.stage,
    evidence: p.c.cls.quote,
    reporter: p.c.item.reporter,
    ...(candidateSource(p.c) ? { source: candidateSource(p.c) } : {}),
    caption,
    editorial,
    photo: { author: p.deal.photo.author, license: p.deal.photo.license, pageUrl: p.deal.photo.pageUrl },
  }));
  const pending = pendings[0];
  const more = pendings.slice(1);
  // --- publish (dry run: the same calls are printed, nothing is sent and nothing but the dry-run log is recorded)
  const live = !dryRun;
  const checkpoint = (why: string, fatal: boolean) => {
    if (!live) return;
    try {
      store.save();
      o.checkpoint?.(why);
    } catch (err) {
      if (fatal) throw new Error(`could not persist the state (${why}): ${(err as Error).message}; nothing was published`);
      log.warn(`state checkpoint (${why}) failed: ${(err as Error).message}; the final commit will retry`);
    }
  };
  if (live) await checkPublishingQuota({ dryRun, log });
  const host = createMediaHost();
  const files: MediaFile[] = [
    { localPath: reelPath, remotePath: `${postId}/reel.mp4`, contentType: "video/mp4" },
    { localPath: resolve(dir, "cover-upload.jpg"), remotePath: `${postId}/cover.jpg`, contentType: "image/jpeg" },
    // generated k9 portraits (illustrations, never the FM face) join the same push: the media repo is the cache, so a player is generated once
    ...k9Parts.flatMap((x) => (x.upload ? [{ localPath: x.upload.localPath, remotePath: x.upload.remotePath, contentType: "image/png" as const }] : [])),
  ];
  const inflightBase = { postId, startedAt: "", captionHead: caption.slice(0, 80), pending, ...(more.length ? { more } : {}) };
  if (live) store.setInflight({ ...inflightBase, stage: "uploading", startedAt: new Date().toISOString() });
  try {
    const urls = await host.upload(files, { dryRun, log });
    const reachable = async (remotePath: string, contentType: MediaFile["contentType"]): Promise<string> => {
      const url = urls.get(remotePath)!;
      try {
        await verifyPublicUrls([{ url, contentType }], { dryRun, log, attempts: 8 });
        return url;
      } catch (err) {
        const alt = host.alternates(remotePath, dryRun)[0];
        if (!alt) throw err;
        log.warn(`${(err as Error).message}; trying ${alt}`);
        await verifyPublicUrls([{ url: alt, contentType }], { dryRun, log, attempts: 6 });
        return alt;
      }
    };
    const media: MediaUrls = { video: await reachable(`${postId}/reel.mp4`, "video/mp4"), cover: await reachable(`${postId}/cover.jpg`, "image/jpeg") };
    log.info(`media: ${GITHUB.mediaRepo || "(MEDIA_REPO unset)"} ${media.video}`);
    const payload = { postId, caption, threadsText, videoPath: reelPath, coverPath: resolve(dir, "cover-upload.jpg") };
    const ig = await instagramPublisher.publish(payload, media, {
      dryRun,
      log,
      beforePublish: () => {
        // persisted (saved, committed and pushed) BEFORE media_publish: a kill after it leaves a marker the next run reconciles against the account
        if (live) {
          store.setInflight({ ...inflightBase, stage: "publishing", startedAt: new Date().toISOString() });
          checkpoint("publishing marker", true);
        }
      },
    });
    const rec: PostRecord = { ...pending, postedAt: now.toISOString(), mediaId: ig.mediaId ?? "", permalink: ig.permalink ?? "" };
    const recs: PostRecord[] = [rec, ...more.map((m) => ({ ...m, postedAt: rec.postedAt, mediaId: rec.mediaId, permalink: rec.permalink }))];
    if (live) {
      for (const r of recs) store.appendPost(r);
      store.setInflight(null);
      // the post is live and recorded: save and push the state before Threads / Facebook / YouTube run (slow, and they may hang or be killed)
      checkpoint("post recorded", false);
    } else for (const p of per) store.appendDryRun({ at: now.toISOString(), postId, key: p.c.key, player: p.deal.fullName, fromClub: p.deal.from, toClub: p.deal.to, stage: p.c.stage, evidence: p.c.cls.quote, voiceLine: p.line, caption });
    // Other networks: never fatal, the Instagram record stands.
    for (const p of PUBLISHERS.filter((x) => x.implemented && x.id !== "instagram")) {
      if (!dryRun && !p.configured()) {
        log.info(`${p.id}: not configured, skipped`);
        continue;
      }
      try {
        const r = await p.publish(payload, media, { dryRun, log });
        if (p === threadsPublisher && live) for (const x of recs) x.threads = { at: new Date().toISOString(), id: r.mediaId, permalink: r.permalink, error: r.error };
        if (p === facebookPublisher && live) for (const x of recs) x.fb = { at: new Date().toISOString(), id: r.mediaId, permalink: r.permalink, error: r.error };
        if (p === youtubePublisher && live) for (const x of recs) x.yt = { at: new Date().toISOString(), id: r.mediaId, permalink: r.permalink, error: r.error };
        if (p === tiktokPublisher && live) for (const x of recs) x.tiktok = { at: new Date().toISOString(), id: r.mediaId, publishId: r.publishId, privacy: r.privacy, permalink: r.permalink, error: r.error };
      } catch (err) {
        log.warn(`${p.id}: failed (Instagram is unaffected): ${(err as Error).message}`);
      }
    }
    if (live) store.save();
    return { ...record, cards: cards.length, permalink: rec.permalink };
  } catch (err) {
    // Before media_publish nothing is live: clear the marker. After it the marker stays and the next run reconciles.
    if (live && store.state.inflight?.stage !== "publishing") store.setInflight(null);
    throw err;
  }
}

/** A previous run may have died after media_publish: look for the post on the account and record it, else clear the marker. */
export async function reconcileInflight(store: TpStore, log: Logger): Promise<void> {
  const inf = store.state.inflight;
  if (!inf) return;
  log.info(`reconcile: marker for ${inf.postId} (stage ${inf.stage}, started ${inf.startedAt})`);
  const media = await listRecentMedia({ dryRun: false, log });
  const norm = (s: string) => s.replace(/\s+/g, " ").trim();
  const known = new Set(store.state.posts.map((p) => p.mediaId));
  const parse = (t: string) => Date.parse(t.replace(/([+-]\d{2})(\d{2})$/, "$1:$2"));
  const hit = media.find((m) => !known.has(m.id) && norm(m.caption ?? "").startsWith(norm(inf.captionHead)) && parse(m.timestamp) >= Date.parse(inf.startedAt) - 60_000);
  if (hit) {
    for (const p of [inf.pending, ...(inf.more ?? [])]) store.appendPost({ ...p, mediaId: hit.id, permalink: hit.permalink, postedAt: hit.timestamp });
    log.info(`reconcile: ${inf.postId} was live as ${hit.id}, recorded`);
  } else log.info(`reconcile: ${inf.postId} not live, marker cleared`);
  store.setInflight(null);
}
