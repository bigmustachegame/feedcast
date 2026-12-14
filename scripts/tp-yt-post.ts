// Uploads already posted @transferpacks reels to YouTube ONLY and records the video id / permalink in state/transferpacks.json (tp-yt-post.yml runs this).
// For posts whose YouTube upload failed at the time (the channel's daily upload limit); Instagram, Threads, Facebook and TikTok are never touched,
// and a post that already has a YouTube id is skipped.
//
//   TP_YT_POST_IDS="20261214-tpc57509" (or "pending": every post of the last 3 days without a YouTube id, oldest first)
//   TP_YT_CLIENT_ID=... TP_YT_CLIENT_SECRET=... TP_YT_REFRESH_TOKEN=... MEDIA_REPO=owner/repo npx tsx scripts/tp-yt-post.ts [--no-commit]
//
// Stops at the first upload/quota limit answer (the rest waits for the next run). Exit code 1 when a post failed for another reason.
import "../src/transferpacks/env.js";

import { resolve } from "node:path";
import { REPO_ROOT } from "../src/config.js";
import { consoleLogger } from "../src/publish/http.js";
import { MEDIA_KEEP_VIDEO_DAYS, publicMediaUrl } from "../src/publish/mediaHost.js";
import { commitState } from "../src/state/commit.js";
import { held } from "../src/transferpacks/pipeline.js";
import { STATE_FILE, TpStore } from "../src/transferpacks/state.js";
import type { PostRecord } from "../src/transferpacks/types.js";
import { publishYoutubeShort, ytCredsFromEnv } from "../src/transferpacks/youtube.js";

const log = consoleLogger;
const LIMIT = /uploadLimitExceeded|quotaExceeded|dailyLimitExceeded/;

/** Posts to upload: the ids given, or "pending" = the last days' posts with no YouTube id (one per reel: a pack's cards share it), oldest first. */
export function pickPosts(posts: PostRecord[], input: string, now = new Date()): PostRecord[] {
  const ids = input.split(/[\s,]+/).filter(Boolean);
  if (ids.length === 1 && ids[0] === "pending") {
    const since = now.getTime() - MEDIA_KEEP_VIDEO_DAYS * 86_400_000;
    const out: PostRecord[] = [];
    for (const p of posts) {
      if (p.deleted || p.yt?.id || Date.parse(p.postedAt) < since || /-c\d+$/.test(p.id)) continue;
      if (p.mediaId && out.some((o) => o.mediaId === p.mediaId)) continue;
      out.push(p);
    }
    return out.sort((a, b) => Date.parse(a.postedAt) - Date.parse(b.postedAt));
  }
  for (const id of ids) if (!/^[0-9]{8}-tp[0-9a-f]{6}(-r\d+)?(-c\d+)?$/.test(id)) throw new Error(`not a post id: ${JSON.stringify(id.slice(0, 40))}`);
  return ids.map((id) => {
    const rec = posts.find((p) => p.id === id);
    if (!rec) throw new Error(`no post ${id} in state/${STATE_FILE}`);
    return rec;
  });
}

async function main(): Promise<number> {
  const input = (process.env.TP_YT_POST_IDS ?? "").trim();
  if (!input) throw new Error("TP_YT_POST_IDS is empty");
  if (held("youtube") && input === "pending") {
    log.info("youtube backfill: held by TP_HOLD, nothing uploaded");
    return 0;
  }
  const creds = ytCredsFromEnv();
  if (!creds) throw new Error("TP_YT_CLIENT_ID / TP_YT_CLIENT_SECRET / TP_YT_REFRESH_TOKEN not set");
  const store = new TpStore(resolve(REPO_ROOT, "state"));
  const todo = pickPosts(store.state.posts, input);
  log.info(`youtube backfill: ${todo.length} post(s)${todo.length ? `: ${todo.map((p) => p.id).join(" ")}` : ""}`);
  let failed = 0;
  let done = 0;
  for (const rec of todo) {
    if (rec.yt?.id) {
      log.info(`${rec.id}: already on YouTube (${rec.yt.id}), skipped`);
      continue;
    }
    const base = rec.id.replace(/-c\d+$/, "");
    log.info(`${rec.id}: ${rec.player} ${rec.fromClub} -> ${rec.toClub}, YouTube only`);
    const r = await publishYoutubeShort(rec.caption, { dryRun: false, log, creds, videoUrl: publicMediaUrl(`${base}/reel.mp4`), privacy: process.env.TP_YT_PRIVACY }).catch(
      (err: Error) => ({ id: undefined, permalink: undefined, error: err.message }),
    );
    if (!r.id) {
      if (LIMIT.test(r.error ?? "")) {
        log.warn(`${rec.id}: ${r.error}; stopping, the rest waits for the next run`);
        break;
      }
      failed++;
      log.warn(`${rec.id}: FAILED: ${r.error}`);
      continue;
    }
    // one pack reel = one YouTube video: every card record of the reel gets the id
    for (const p of store.state.posts) if (p.id === rec.id || (rec.mediaId && p.mediaId === rec.mediaId)) p.yt = { at: new Date().toISOString(), id: r.id, permalink: r.permalink };
    store.save();
    done++;
    log.info(`${rec.id}: YOUTUBE ${r.permalink ?? r.id}`);
  }
  if (done && !process.argv.includes("--no-commit")) commitState(REPO_ROOT, `transferpacks YouTube backfill ${todo.slice(0, done + failed).map((p) => p.id).join(" ")}`);
  return failed ? 1 : 0;
}

if (process.argv[1] && /tp-yt-post\.[tj]s$/.test(process.argv[1])) main().then((c) => process.exit(c), (err) => (console.error((err as Error).message), process.exit(1)));
