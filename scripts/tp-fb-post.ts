// Publishes already posted @transferpacks reels to the Facebook Page ONLY and records the Facebook id / permalink in state/transferpacks.json (the tp-fb-post.yml dispatch runs this).
// For posts whose Facebook upload failed at the time; Instagram, Threads and YouTube are never touched, and a post that already has a Facebook id is refused.
//
//   TP_FB_POST_IDS="20261214-tp721132 20261214-tp745634" TP_FB_PAGE_ID=... TP_FB_PAGE_TOKEN=... MEDIA_REPO=owner/repo npx tsx scripts/tp-fb-post.ts [--no-commit]
//
// Exit code 1 when any post failed (the others are still recorded and committed).
import "../src/transferpacks/env.js";

import { resolve } from "node:path";
import { REPO_ROOT } from "../src/config.js";
import { consoleLogger } from "../src/publish/http.js";
import { publicMediaUrl } from "../src/publish/mediaHost.js";
import { commitState } from "../src/state/commit.js";
import { fbCredsFromEnv } from "../src/transferpacks/facebook.js";
import { repostToFacebook } from "../src/transferpacks/fbRepost.js";
import { STATE_FILE, TpStore } from "../src/transferpacks/state.js";

const log = consoleLogger;

async function main(): Promise<number> {
  const ids = (process.env.TP_FB_POST_IDS ?? "").split(/[\s,]+/).filter(Boolean);
  if (!ids.length) throw new Error("TP_FB_POST_IDS is empty");
  for (const id of ids) if (!/^[0-9]{8}-tp[0-9a-f]{6}(-r\d+)?(-c\d+)?$/.test(id)) throw new Error(`not a post id: ${JSON.stringify(id.slice(0, 40))}`);
  const creds = fbCredsFromEnv();
  if (!creds) throw new Error("TP_FB_PAGE_ID / TP_FB_PAGE_TOKEN not set");
  const store = new TpStore(resolve(REPO_ROOT, "state"));
  let failed = 0;
  for (const id of ids) {
    try {
      const rec = store.state.posts.find((p) => p.id === id);
      if (!rec) throw new Error(`no post ${id} in state/${STATE_FILE}`);
      log.info(`${id}: ${rec.player} ${rec.fromClub} -> ${rec.toClub}, Facebook only`);
      const r = await repostToFacebook(rec, { log, creds, urlOf: (p) => publicMediaUrl(p) });
      log.info(`${id}: caption\n${r.caption}`);
      // one pack reel = one Facebook video: every card record of the reel gets the id
      for (const p of store.state.posts) if (p.id === id || (rec.mediaId && p.mediaId === rec.mediaId)) p.fb = { at: new Date().toISOString(), id: r.id, permalink: r.permalink };
      store.save();
      log.info(`${id}: FACEBOOK ${r.permalink ?? r.id}`);
    } catch (err) {
      failed++;
      log.warn(`${id}: FAILED: ${(err as Error).message}`);
    }
  }
  if (!process.argv.includes("--no-commit")) commitState(REPO_ROOT, `transferpacks Facebook posts ${ids.join(" ")}`);
  return failed ? 1 : 0;
}

if (process.argv[1] && /tp-fb-post\.[tj]s$/.test(process.argv[1])) main().then((c) => process.exit(c), (err) => (console.error((err as Error).message), process.exit(1)));
