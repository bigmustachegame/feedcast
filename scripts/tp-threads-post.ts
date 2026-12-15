// Publishes already posted @transferpacks reels to Threads ONLY and records the Threads id / permalink in state/transferpacks.json (the tp-threads-post.yml dispatch runs this).
// For posts whose Threads upload failed or was never made; Instagram, Facebook and YouTube are never touched, and a post that already has a Threads id is refused.
// A pack reel is one post: give its lead id; a -cN card id is skipped (the lead's result is recorded on the lead and its cards).
//
//   TP_THREADS_POST_IDS="20261214-tp721132 20261214-tp745634" TP_THREADS_USER_ID=... TP_THREADS_ACCESS_TOKEN=... MEDIA_REPO=owner/repo npx tsx scripts/tp-threads-post.ts [--no-commit]
//
// Exit code 1 when any post failed (the others are still recorded and committed).
import "../src/transferpacks/env.js";

import { resolve } from "node:path";
import { REPO_ROOT } from "../src/config.js";
import { consoleLogger } from "../src/publish/http.js";
import { publicMediaUrl } from "../src/publish/mediaHost.js";
import { commitState } from "../src/state/commit.js";
import { maskToken, repostToThreads } from "../src/transferpacks/threadsRepost.js";
import { STATE_FILE, TpStore } from "../src/transferpacks/state.js";
import type { PostRecord } from "../src/transferpacks/types.js";

const log = consoleLogger;

/** The posts to publish, in the order given: the lead of each id (a -cN card id is skipped, its reel goes with the lead). Throws on a malformed or unknown id. */
export function pickThreadsPosts(posts: PostRecord[], input: string): { todo: PostRecord[]; skipped: string[] } {
  const ids = input.split(/[\s,]+/).filter(Boolean);
  const todo: PostRecord[] = [];
  const skipped: string[] = [];
  for (const id of ids) {
    if (!/^[0-9]{8}-tp[0-9a-f]{6}(-r\d+)?(-c\d+)?$/.test(id)) throw new Error(`not a post id: ${JSON.stringify(id.slice(0, 40))}`);
    if (/-c\d+$/.test(id)) {
      skipped.push(id);
      continue;
    }
    const rec = posts.find((p) => p.id === id);
    if (!rec) throw new Error(`no post ${id} in state/${STATE_FILE}`);
    todo.push(rec);
  }
  return { todo, skipped };
}

async function main(): Promise<number> {
  const input = (process.env.TP_THREADS_POST_IDS ?? "").trim();
  if (!input) throw new Error("TP_THREADS_POST_IDS is empty");
  const userId = process.env.TP_THREADS_USER_ID ?? "";
  const token = process.env.TP_THREADS_ACCESS_TOKEN ?? "";
  if (!userId || !token) throw new Error("TP_THREADS_USER_ID / TP_THREADS_ACCESS_TOKEN not set");
  const store = new TpStore(resolve(REPO_ROOT, "state"));
  const { todo, skipped } = pickThreadsPosts(store.state.posts, input);
  for (const id of skipped) log.info(`${id}: a pack card, its reel is posted with the lead id, skipped`);
  let failed = 0;
  let done = 0;
  for (const rec of todo) {
    try {
      log.info(`${rec.id}: ${rec.player} ${rec.fromClub} -> ${rec.toClub}, Threads only`);
      const r = await repostToThreads(rec, { log, creds: { userId, token }, urlOf: (p) => publicMediaUrl(p) });
      log.info(`${rec.id}: threads text\n${r.text}`);
      // one pack reel = one Threads post: every card record of the reel gets the id
      for (const p of store.state.posts) if (p.id === rec.id || (rec.mediaId && p.mediaId === rec.mediaId)) p.threads = { at: new Date().toISOString(), id: r.id, permalink: r.permalink };
      store.save();
      done++;
      log.info(`${rec.id}: THREADS ${r.permalink ?? r.id}`);
    } catch (err) {
      failed++;
      log.warn(`${rec.id}: FAILED: ${maskToken((err as Error).message, token)}`);
    }
  }
  if (done && !process.argv.includes("--no-commit")) commitState(REPO_ROOT, `transferpacks Threads posts ${todo.map((p) => p.id).join(" ")}`);
  return failed ? 1 : 0;
}

if (process.argv[1] && /tp-threads-post\.[tj]s$/.test(process.argv[1])) main().then((c) => process.exit(c), (err) => (console.error((err as Error).message), process.exit(1)));
