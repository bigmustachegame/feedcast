// The face queue of the Kaggle portrait job (scripts/tp-faces-kaggle.ts): which FM uids still need a generated k9 portrait.
// Sources, in priority order:
//   1. a manual list (the workflow input `uids`),
//   2. rumours of the pool that are eligible to post now (same gates as the run: stage rule, TP_MIN_SCORE, known source), the ones already WAITING for their
//      portrait first, then by score,
//   3. the other live rumours of the pool (not failed, not expired, the stage rule passes, but below the score threshold or not ranked yet).
// A uid is queued only when the FM face file exists in the private assets, no generated portrait is in the media repo (or the local cache) yet and the uid was
// not rejected too often (skin tone off after the correction: the same seed would answer the same, so a retry uses the next seed, and after MAX_FACE_REJECTS
// the job stops spending GPU time on it). Small players are queued like stars: nothing here looks at views or fame.
// state/tp-faces.json holds the reject memory; it is separate from state/transferpacks.json so the two workflows never conflict.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { MAX_ITEM_AGE_HOURS } from "./ingest.js";
import { facePathOf, findPlayer, type K9Assets } from "./k9Assets.js";
import { k9CacheDir } from "./k9Face.js";
import { eligible, sourceGate } from "./pipeline.js";
import { ageHours, canPost, type TpStore } from "./state.js";
import type { Candidate } from "./types.js";

/** Uids per job (a T4 makes about one portrait every 5-10 s after the model load; the kernel has a 60 minute budget in the job). */
export const FACE_QUEUE_CAP = Number(process.env.TP_FACES_CAP || 40);
/** A uid whose portrait was rejected this many times is not queued again by the schedule (a manual list still forces it). */
export const MAX_FACE_REJECTS = 2;
export const FACES_STATE_FILE = "tp-faces.json";

export type QueueSource = "manual" | "waiting" | "eligible" | "pool";
export interface QueueEntry {
  uid: string;
  source: QueueSource;
  /** For the log: player name and club of the rumour, or "manual". */
  label: string;
  /** Times this uid was rejected before; the job uses it as the seed of the next try. */
  rejects: number;
}

export interface FaceJobState {
  version: 1;
  rejects: Record<string, { tries: number; dE: number; at: string }>;
}
export const emptyFaceState = (): FaceJobState => ({ version: 1, rejects: {} });

export function loadFaceState(dir: string): FaceJobState {
  const f = join(dir, FACES_STATE_FILE);
  if (!existsSync(f)) return emptyFaceState();
  try {
    const j = JSON.parse(readFileSync(f, "utf8")) as Partial<FaceJobState>;
    return { version: 1, rejects: j.rejects && typeof j.rejects === "object" ? j.rejects : {} };
  } catch {
    return emptyFaceState();
  }
}
export function saveFaceState(dir: string, s: FaceJobState): void {
  const f = join(dir, FACES_STATE_FILE);
  mkdirSync(dirname(f), { recursive: true });
  writeFileSync(f, JSON.stringify(s, null, 2) + "\n");
}
export function recordReject(s: FaceJobState, uid: string, dE: number, now: Date): void {
  s.rejects[uid] = { tries: (s.rejects[uid]?.tries ?? 0) + 1, dE: Number.isFinite(dE) ? dE : -1, at: now.toISOString() };
}
/** A portrait was accepted: its reject memory is gone. */
export const clearReject = (s: FaceJobState, uid: string): void => {
  delete s.rejects[uid];
};

/** The FM uid behind a rumour: the one the pipeline resolved when it deferred the card (exact), else the FM player found by the name the news uses and the club he comes from. */
export function candidateUid(c: Candidate, assets: K9Assets): string | null {
  if (c.deferred?.uid) return c.deferred.uid;
  const m = findPlayer(assets, { names: [c.cls.player], club: c.cls.fromClub ?? undefined });
  return m?.player.uid ?? null;
}

export interface QueueInput {
  store: TpStore;
  now: Date;
  assets: K9Assets;
  /** Does a generated portrait exist already (media repo, local cache)? Asked lazily, in queue order, until the cap is reached. */
  has: (uid: string) => Promise<boolean>;
  manual?: string[];
  rejects?: FaceJobState["rejects"];
  cap?: number;
}

/** Uids from the free text of the workflow input / --uids: digits only, separated by anything else, no duplicates. */
export const parseUidList = (raw: string | undefined): string[] => [...new Set((raw ?? "").split(/[^0-9]+/).filter(Boolean))];

export async function selectFaceQueue(i: QueueInput): Promise<QueueEntry[]> {
  const cap = i.cap ?? FACE_QUEUE_CAP;
  const rejects = i.rejects ?? {};
  const out: QueueEntry[] = [];
  const done = new Set<string>();
  const add = async (uid: string, source: QueueSource, label: string, force = false): Promise<void> => {
    if (out.length >= cap || done.has(uid)) return;
    done.add(uid);
    const r = rejects[uid]?.tries ?? 0;
    if (!facePathOf(i.assets, uid)) return;
    if (!force && r >= MAX_FACE_REJECTS) return;
    if (await i.has(uid)) return;
    out.push({ uid, source, label, rejects: r });
  };

  for (const uid of i.manual ?? []) await add(uid, "manual", "manual", true);

  const pool = i.store.state.pool;
  const live = pool.filter((c) => !c.failed && ageHours(c, i.now) <= MAX_ITEM_AGE_HOURS && canPost(i.store.lastPost(c.key), c.stage).ok);
  const ok = new Set(sourceGate(live).map((c) => c.key));
  const elig = eligible(pool, i.store, i.now, false).map((x) => x.c).filter((c) => ok.has(c.key));
  // rumours already waiting for a portrait first (a reel is held back for them), then the rest in score order
  const eligibleOrder = [...elig.filter((c) => c.deferred), ...elig.filter((c) => !c.deferred)];
  const eligibleKeys = new Set(eligibleOrder.map((c) => c.key));
  const rest = live.filter((c) => ok.has(c.key) && !eligibleKeys.has(c.key));

  const label = (c: Candidate) => `${c.cls.player} (${c.cls.fromClub ?? "?"} -> ${c.cls.toClub})`;
  for (const c of eligibleOrder) {
    const uid = candidateUid(c, i.assets);
    if (uid) await add(uid, c.deferred ? "waiting" : "eligible", label(c));
  }
  for (const c of rest) {
    const uid = candidateUid(c, i.assets);
    if (uid) await add(uid, "pool", label(c));
  }
  return out;
}

/** job.json of the queue dataset, read by scripts/kaggle/k9_gen.py. The seed of a uid is the number of its earlier rejections, so a retry draws something else. */
export function buildJobSpec(queue: Pick<QueueEntry, "uid" | "rejects">[]) {
  return {
    uids: queue.map((q) => q.uid),
    seeds: Object.fromEntries(queue.map((q) => [q.uid, q.rejects])),
    tries: ["t1"],
    steps: 4,
    guidance: 1.0,
    size: 768,
  };
}

/** Local check used before a (HEAD) request: the generated portrait in the local cache folder. */
export const localFaceExists = (uid: string, dir: string = k9CacheDir()): boolean => existsSync(join(dir, `${uid}.png`));
