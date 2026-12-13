// One @transferpacks run: ingest -> one batched classification -> evidence rules -> pool -> rank -> resolve (Wikipedia, photo, cutout,
// crests) -> voice line -> reel -> caption -> publish (or dry run). At most 1 post per run (MAX_PER_RUN), 6 per UTC day.

import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { GITHUB } from "../config.js";
import { type Logger } from "../publish/http.js";
import { checkPublishingQuota, listRecentMedia, PublishSkipped } from "../publish/instagram.js";
import { createMediaHost, verifyPublicUrls, type MediaFile } from "../publish/mediaHost.js";
import { cardStats } from "../data/playerStats.js";
import { renderTransferCard } from "../render/transferCard.js";
import { TRANSFERPACKS } from "../render/transferPacksBrand.js";
import { sha, utcDate } from "../util/text.js";
import { buildCaption, buildThreadsText, type CaptionInput } from "./caption.js";
import { classifyItems, type Classify } from "./classify.js";
import { cardMoney, cardMoneyText } from "./money.js";
import { ingest, MAX_ITEM_AGE_HOURS } from "./ingest.js";
import { seedOf } from "../render/sfx.js";
import { headlineLine, voiceLine, type DealFacts } from "./lines.js";
import { fameWord, MIN_SCORE, popularityBonus, preScore } from "./rank.js";
import { averageViews, findPlayerPage, resolveDeal, SkipDefinitive, type PlayerPage, type ResolvedDeal } from "./resolve.js";
import { facebookPublisher, instagramPublisher, PUBLISHERS, threadsPublisher, type MediaUrls } from "./publishers.js";
import { ageHours, canPost, MAX_ATTEMPTS, type TpStore } from "./state.js";
import type { Candidate, ItemSnapshot, PostRecord } from "./types.js";

export const MAX_PER_RUN = Number(process.env.TP_MAX_PER_RUN || 1);
export const MAX_PER_DAY = Number(process.env.TP_MAX_PER_DAY || 6);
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
}

export interface RunSummary {
  posted: { postId: string; key: string; player: string; from: string; to: string; stage: string; evidence: string; voiceLine: string; caption: string; threadsText: string; dir: string; permalink?: string }[];
  note: string;
}

/** Posts a candidate may be considered for: not failed, stage rule passed, strong enough. */
export function eligible(pool: Candidate[], store: TpStore, now: Date, dryRun: boolean): { c: Candidate; score: number }[] {
  return pool
    .filter((c) => !c.failed && ageHours(c, now) <= MAX_ITEM_AGE_HOURS)
    .filter((c) => {
      const last = store.lastPost(c.key) ?? (dryRun ? store.lastDryRun(c.key) : undefined);
      return canPost(last, c.stage).ok;
    })
    .map((c) => ({ c, score: preScore(c, now) }))
    .filter((x) => x.score >= MIN_SCORE)
    .sort((a, b) => b.score - a.score);
}

export async function runPipeline(o: RunOptions): Promise<RunSummary> {
  const { store, log, now, dryRun } = o;
  const summary: RunSummary = { posted: [], note: "" };
  const day = utcDate(now);
  const perDay = o.maxPerDay ?? MAX_PER_DAY;
  const perRun = o.maxPerRun ?? MAX_PER_RUN;

  store.prunePool(now);
  if (store.state.inflight && !dryRun) await reconcileInflight(store, log);
  if (store.postsOn(day) >= perDay) {
    summary.note = `daily cap reached (${store.postsOn(day)}/${perDay})`;
    log.info(summary.note);
    return summary;
  }

  // 1-3. ingest, classify once, evidence rules, pool
  const src = o.fixture ? { items: o.fixture.items, stats: null } : await ingest(now, store.seen(), (m) => log.warn(m));
  if (src.stats) log.info(`ingest: feeds ${src.stats.feeds}, ${src.stats.fetched} items, ${src.stats.afterFilter} after filters, ${src.stats.looksLikeMove} look like a move, ${src.stats.unseen} unseen, ${src.stats.sent} to classify`);
  const classify = o.fixture?.classify ?? o.classify;
  if (src.items.length && classify) {
    try {
      const res = await classifyItems(src.items, classify, now);
      for (const d of res.dropped) log.info(`classify: dropped [${d.index}] ${src.items[d.index]?.title.slice(0, 60) ?? "?"}: ${d.why}`);
      for (const d of res.moneyNotes) log.info(`classify: money dropped [${d.index}] ${src.items[d.index]?.title.slice(0, 60) ?? "?"}: ${d.why}`);
      for (const c of res.candidates) log.info(`classify: ${c.cls.player} ${c.cls.fromClub ?? "?"} -> ${c.cls.toClub} ${c.stage.toUpperCase()}${c.stageNote ? ` (${c.stageNote})` : ""}${c.money ? ` {${cardMoneyText(c.money)}}` : ""}${c.item.reporter ? ` [${c.item.reporter}]` : ""} | "${c.cls.quote}"`);
      store.addToPool(res.candidates);
      store.markSeen(src.items.map((i) => i.id), now);
    } catch (err) {
      log.warn(`classify failed, the items stay unseen for the next run: ${(err as Error).message}`);
    }
  } else if (src.items.length) log.info("classify: no GEMINI_API_KEY, only the pool is used");

  // 4. rank: cheap score, then the Wikipedia page + pageviews of the best few
  const ranked = eligible(store.state.pool, store, now, dryRun).slice(0, LOOKUPS);
  log.info(`pool: ${store.state.pool.length} candidates, ${ranked.length} eligible (score >= ${MIN_SCORE})`);
  const looked: { c: Candidate; page: PlayerPage; views: number; score: number }[] = [];
  for (const { c, score } of ranked) {
    try {
      const page = await findPlayerPage(c.cls.player);
      if (!page) {
        c.failed = "no English Wikipedia footballer article with a football infobox";
        log.info(`skip ${c.cls.player}: ${c.failed}`);
        continue;
      }
      const views = await averageViews(page.title, now);
      looked.push({ c, page, views, score: score + popularityBonus(views) });
    } catch (err) {
      c.attempts = (c.attempts ?? 0) + 1;
      log.warn(`lookup ${c.cls.player}: ${(err as Error).message}`);
    }
  }
  looked.sort((a, b) => b.score - a.score);

  // 5-9. build and publish, best first, until the run limit
  for (const l of looked) {
    if (summary.posted.length >= perRun) break;
    if (store.postsOn(day) + (dryRun ? 0 : summary.posted.length) >= perDay) break;
    const { c } = l;
    const postId = `${day.replaceAll("-", "")}-tp${sha(`${c.key}:${c.stage}`, 6)}`;
    const dir = resolve(o.outRoot, postId);
    mkdirSync(dir, { recursive: true });
    log.info(`\n== ${c.cls.player} -> ${c.cls.toClub} ${c.stage.toUpperCase()} (score ${l.score.toFixed(1)}, ${Math.round(l.views)} views/day)`);
    let deal: ResolvedDeal;
    try {
      deal = await resolveDeal(c, l.page, l.views, dir, log);
    } catch (err) {
      if (err instanceof SkipDefinitive) {
        c.failed = err.message;
        log.info(`skip: ${err.message}`);
      } else {
        c.attempts = (c.attempts ?? 0) + 1;
        log.warn(`resolve failed (attempt ${c.attempts}/${MAX_ATTEMPTS}): ${(err as Error).message}`);
      }
      continue;
    }
    try {
      const rec = await buildAndPublish(o, c, deal, postId, dir);
      summary.posted.push(rec);
    } catch (err) {
      if (err instanceof PublishSkipped) {
        log.info(`publish skipped: ${err.message}`);
        break;
      }
      c.attempts = (c.attempts ?? 0) + 1;
      log.warn(`build/publish failed (attempt ${c.attempts}/${MAX_ATTEMPTS}): ${(err as Error).message}`);
      if (!dryRun) break; // publishing problems hit every candidate alike
    }
  }
  summary.note = summary.posted.length ? `${summary.posted.length} post(s) ${dryRun ? "prepared (dry run)" : "published"}` : "nothing posted this run";
  log.info(summary.note);
  return summary;
}

async function buildAndPublish(o: RunOptions, c: Candidate, deal: ResolvedDeal, postId: string, dir: string): Promise<RunSummary["posted"][number]> {
  const { store, log, dryRun, now } = o;
  const facts: DealFacts = { stage: c.stage, from: deal.from, to: deal.to, name: deal.spokenName, role: deal.role, fame: fameWord(deal.views), quote: c.cls.quote };
  const line = voiceLine(facts);
  const f = deal.facts;
  // only trustworthy numbers: a stat with no plausible value is left out, never guessed (see cardStats / reconcileAgeHeight)
  const stats = cardStats(f);
  if (f.checks.length) log.info(`facts: ${f.checks.join("; ")}`);
  if (stats.length < 4) log.warn(`facts: ${4 - stats.length} stat(s) left off the card (no trustworthy value)`);
  const render = await renderTransferCard(
    {
      name: deal.fullName,
      position: deal.position,
      nationality: f.nationality,
      countryCode: f.countryCode,
      from: { name: deal.from, crestPath: deal.crests.from?.path },
      to: { name: deal.to, crestPath: deal.crests.to?.path },
      stage: c.stage,
      stats,
      money: cardMoney(c.money),
      headline: headlineLine({ ...facts, fame: "" }).slice(0, 40),
      // no voice-over: the sound is synthesised effects plus a music bed, seeded by the post id (same id, same sound)
      voice: false,
      music: true,
      seed: seedOf(postId),
      cutoutPath: deal.cutoutPath,
      cutoutZoom: deal.cutoutStyle.zoom,
      cutoutFace: deal.cutoutFace,
      brand: TRANSFERPACKS,
    },
    dir,
    log,
  );
  const shown = (label: string) => stats.find((x) => x.label === label)?.value;
  const capIn: CaptionInput = { facts, fullName: deal.fullName, age: shown("AGE"), nationality: f.nationality, apps: shown("MATCHES"), goals: shown("GOALS"), money: c.money, photo: { author: deal.photo.author, license: deal.photo.license } };
  const caption = buildCaption(capIn);
  const threadsText = buildThreadsText(capIn);
  const reelPath = resolve(dir, "reel.mp4");
  copyFileSync(render.path, reelPath);
  copyFileSync(render.coverJpgPath, resolve(dir, "cover-upload.jpg"));
  writeFileSync(resolve(dir, "caption.txt"), caption + "\n");
  writeFileSync(resolve(dir, "threads.txt"), threadsText + "\n");
  const record = { postId, key: c.key, player: deal.fullName, from: deal.from, to: deal.to, stage: c.stage, evidence: c.cls.quote, voiceLine: line, caption, threadsText, dir };
  // Internal facts (reporter, item, evidence) stay in this JSON in the artifact / state, never in the caption.
  writeFileSync(resolve(dir, "post.json"), JSON.stringify({ ...record, reporter: c.item.reporter ?? null, stageNote: c.stageNote ?? null, claimedStage: c.cls.stage, item: { title: c.item.title, feedId: c.item.feedId, publishedAt: c.item.publishedAt }, money: c.money ?? null, photo: deal.photo, photoTier: deal.photoTier, cutoutFace: deal.cutoutFace ?? null, cutoutStyle: deal.cutoutStyle, facts: { apps: f.career.apps, goals: f.career.goals, age: f.age, birthDate: f.birthDate, heightCm: f.heightCm, checks: f.checks, source: f.source, rows: f.career.rows }, crests: { from: deal.crests.from?.source ?? null, to: deal.crests.to?.source ?? null }, views: deal.views, voiced: render.voiced, durationSec: render.durationSec }, null, 2));
  log.info(`reel: ${render.durationSec.toFixed(1)} s, ${(render.bytes / 1048576).toFixed(1)} MB, no voice-over, music bed`);

  const pending: Omit<PostRecord, "mediaId" | "permalink" | "postedAt"> = {
    id: postId,
    key: c.key,
    player: deal.fullName,
    fromClub: deal.from,
    toClub: deal.to,
    stage: c.stage,
    evidence: c.cls.quote,
    reporter: c.item.reporter,
    caption,
    photo: { author: deal.photo.author, license: deal.photo.license, pageUrl: deal.photo.pageUrl },
  };
  // --- publish (dry run: the same calls are printed, nothing is sent and nothing but the dry-run log is recorded)
  const live = !dryRun;
  if (live) await checkPublishingQuota({ dryRun, log });
  const host = createMediaHost();
  const files: MediaFile[] = [
    { localPath: reelPath, remotePath: `${postId}/reel.mp4`, contentType: "video/mp4" },
    { localPath: resolve(dir, "cover-upload.jpg"), remotePath: `${postId}/cover.jpg`, contentType: "image/jpeg" },
  ];
  if (live) store.setInflight({ postId, stage: "uploading", startedAt: new Date().toISOString(), captionHead: caption.slice(0, 80), pending });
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
    const payload = { postId, caption, threadsText };
    const ig = await instagramPublisher.publish(payload, media, {
      dryRun,
      log,
      beforePublish: () => {
        if (live) store.setInflight({ postId, stage: "publishing", startedAt: new Date().toISOString(), captionHead: caption.slice(0, 80), pending });
      },
    });
    const rec: PostRecord = { ...pending, postedAt: now.toISOString(), mediaId: ig.mediaId ?? "", permalink: ig.permalink ?? "" };
    if (live) {
      store.appendPost(rec);
      store.setInflight(null);
    } else store.appendDryRun({ at: now.toISOString(), postId, key: c.key, player: deal.fullName, fromClub: deal.from, toClub: deal.to, stage: c.stage, evidence: c.cls.quote, voiceLine: line, caption });
    // Other networks: never fatal, the Instagram record stands.
    for (const p of PUBLISHERS.filter((x) => x.implemented && x.id !== "instagram")) {
      if (!dryRun && !p.configured()) {
        log.info(`${p.id}: not configured, skipped`);
        continue;
      }
      try {
        const r = await p.publish(payload, media, { dryRun, log });
        if (p === threadsPublisher && live) rec.threads = { at: new Date().toISOString(), id: r.mediaId, permalink: r.permalink, error: r.error };
        if (p === facebookPublisher && live) rec.fb = { at: new Date().toISOString(), id: r.mediaId, permalink: r.permalink, error: r.error };
      } catch (err) {
        log.warn(`${p.id}: failed (Instagram is unaffected): ${(err as Error).message}`);
      }
    }
    if (live) store.save();
    return { ...record, permalink: rec.permalink };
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
    store.appendPost({ ...inf.pending, mediaId: hit.id, permalink: hit.permalink, postedAt: hit.timestamp });
    log.info(`reconcile: ${inf.postId} was live as ${hit.id}, recorded`);
  } else log.info(`reconcile: ${inf.postId} not live, marker cleared`);
  store.setInflight(null);
}
