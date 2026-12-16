// state/transferpacks.json: everything the @transferpacks pipeline remembers, separate from state/published.json (the news page).
//   seen    item ids already sent to the classifier (3 days)
//   pool    classified candidates that passed the evidence rules and are still postable (36 h from the item time)
//   posts   what went out (the dedupe memory: key = player + buying club; a key posts again only when its stage changes)
//   inflight a post that may be live but was not recorded yet (a run died after media_publish): reconciled on the next run
//   dryRuns the log of dry runs (nothing else is recorded by a dry run)

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { stageIndex, type DealStage } from "../render/dealStage.js";
import { utcDate } from "../util/text.js";
import { MAX_ITEM_AGE_HOURS } from "./ingest.js";
import type { Candidate, DryRunRecord, InflightPost, PostRecord, TpState } from "./types.js";

export const STATE_FILE = "transferpacks.json";
const SEEN_DAYS = 3;
const KEEP_POSTS = 400;
const KEEP_DRYRUNS = 30;
/** A candidate that fails for transient reasons this many times is dropped. */
export const MAX_ATTEMPTS = 3;

export const emptyState = (): TpState => ({ version: 1, seen: {}, pool: [], posts: [], inflight: null, dryRuns: [] });

export class TpStore {
  state: TpState;
  readonly file: string;

  constructor(readonly dir: string) {
    this.file = join(dir, STATE_FILE);
    this.state = existsSync(this.file) ? { ...emptyState(), ...(JSON.parse(readFileSync(this.file, "utf8")) as Partial<TpState>) } : emptyState();
  }

  save(): void {
    mkdirSync(dirname(this.file), { recursive: true });
    writeFileSync(this.file, JSON.stringify(this.state, null, 2) + "\n");
  }

  seen(): Set<string> {
    return new Set(Object.keys(this.state.seen));
  }

  markSeen(ids: string[], now: Date): void {
    for (const id of ids) this.state.seen[id] = now.toISOString();
    const cutoff = now.getTime() - SEEN_DAYS * 86_400_000;
    for (const [id, t] of Object.entries(this.state.seen)) if (Date.parse(t) < cutoff) delete this.state.seen[id];
  }

  /** Adds new candidates to the pool. The same key keeps one entry: the newer item replaces the older one (see replaces()). */
  addToPool(cands: Candidate[]): void {
    for (const c of cands) {
      const i = this.state.pool.findIndex((p) => p.key === c.key);
      if (i < 0) this.state.pool.push(c);
      else if (replaces(c, this.state.pool[i])) this.state.pool[i] = { ...c, firstSeen: this.state.pool[i].firstSeen };
    }
  }

  /** Drops candidates whose item is older than the age limit. */
  prunePool(now: Date): void {
    this.state.pool = this.state.pool.filter((c) => ageHours(c, now) <= MAX_ITEM_AGE_HOURS && (c.attempts ?? 0) < MAX_ATTEMPTS);
  }

  /** The last post of a deal that is still up (a deleted post does not block posting the deal again). */
  lastPost(key: string): PostRecord | undefined {
    return [...this.state.posts].reverse().find((p) => sameDeal(p.key, key) && !p.deleted);
  }

  /** The last dry run of a deal (dry runs dedupe against each other so a local re-run shows the next candidate). */
  lastDryRun(key: string): { stage: DealStage } | undefined {
    return [...this.state.dryRuns].reverse().find((p) => sameDeal(p.key, key));
  }

  /** Automatic posts of a UTC day. Manual posts (evidence "manual ...") are extra and do not use up the daily cap. */
  postsOn(day: string): number {
    return this.state.posts.filter((p) => !p.deleted && !isManualPost(p) && utcDate(new Date(p.postedAt)) === day).length;
  }

  /** `base` when no record uses it (or its pack cards), else base-r2, base-r3 ...: a re-post of a deleted post gets fresh media paths (the CDN would serve the old reel under the old one) and a free record id. */
  freePostId(base: string): string {
    const used = (id: string) => this.state.posts.some((p) => p.id === id || p.id.startsWith(`${id}-c`));
    if (!used(base)) return base;
    for (let n = 2; ; n++) if (!used(`${base}-r${n}`)) return `${base}-r${n}`;
  }

  /** Marks every record of a reel (its pack cards share the media id) as deleted. Returns the records. */
  markDeleted(id: string, deleted: NonNullable<PostRecord["deleted"]>): PostRecord[] {
    const rec = this.state.posts.find((p) => p.id === id);
    if (!rec) throw new Error(`no post ${id} in state/${STATE_FILE}`);
    const same = this.state.posts.filter((p) => p.id === id || (rec.mediaId && p.mediaId === rec.mediaId));
    for (const p of same) p.deleted = deleted;
    return same;
  }

  appendPost(rec: PostRecord): void {
    if (this.state.posts.some((p) => p.id === rec.id)) throw new Error(`${rec.id} already recorded`);
    this.state.posts.push(rec);
    this.state.posts = this.state.posts.slice(-KEEP_POSTS);
    this.state.pool = this.state.pool.filter((c) => c.key !== rec.key);
  }

  appendDryRun(rec: DryRunRecord): void {
    this.state.dryRuns = [...this.state.dryRuns, rec].slice(-KEEP_DRYRUNS);
  }

  setInflight(i: InflightPost | null): void {
    this.state.inflight = i;
  }
}

export const ageHours = (c: Pick<Candidate, "item">, now: Date): number => (now.getTime() - Date.parse(c.item.publishedAt)) / 3_600_000;

/**
 * Does `next` replace `prev` (same deal key) in the pool? The newer item wins, except that a plain rewrite of the story with a lower
 * stage does not erase stronger evidence from the last 6 hours. A cold item (the move is off) always wins when it is newer.
 */
export function replaces(next: Candidate, prev: Candidate): boolean {
  if (Date.parse(next.item.publishedAt) <= Date.parse(prev.item.publishedAt)) return false;
  if (next.stage === "cold") return true;
  const prevAge = (Date.parse(next.item.publishedAt) - Date.parse(prev.item.publishedAt)) / 3_600_000;
  return stageIndex(next.stage) >= stageIndex(prev.stage) || prevAge > 6;
}

/**
 * Two deal keys name the same deal: same buying club, same surname, and the first initials agree when both keys carry one.
 * "v|osimhen>manutd" (typed as "Victor Osimhen") and "osimhen>manutd" (a report that only says "Osimhen") are one deal.
 */
export function sameDeal(a: string, b: string): boolean {
  if (a === b) return true;
  const parse = (k: string) => {
    const at = k.lastIndexOf(">");
    if (at < 0) return undefined;
    const player = k.slice(0, at).split("|");
    return { club: k.slice(at + 1), last: player[player.length - 1], initial: player.length > 1 ? player[0] : "" };
  };
  const x = parse(a), y = parse(b);
  if (!x || !y || !x.last || x.club !== y.club || x.last !== y.last) return false;
  return !x.initial || !y.initial || x.initial === y.initial;
}

export type PostDecision = { ok: true } | { ok: false; why: string };

/**
 * The dedupe rule. A deal (player + buying club) is posted when it was never posted, and again only when its stage changed. A move to a
 * LOWER stage than the last post is skipped unless the move is off (cold): "talks" after "bid" is the same story, "talks off" is news.
 */
export function canPost(last: Pick<PostRecord, "stage"> | undefined, stage: DealStage): PostDecision {
  if (!last) return { ok: true };
  if (last.stage === stage) return { ok: false, why: `already posted at stage ${stage}` };
  if (stage !== "cold" && stageIndex(stage) < stageIndex(last.stage)) return { ok: false, why: `would step back from ${last.stage} to ${stage}` };
  return { ok: true };
}

/** A post made from the tp-run manual form (its evidence is "manual <stage>"). */
export const isManualPost = (p: { evidence?: string }): boolean => /^manual\b/.test(p.evidence ?? "");
