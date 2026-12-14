// Posts a @transferpacks reel to TikTok only (manual posting / demo; the tp-tiktok-post.yml dispatch runs it too).
//
//   npx tsx scripts/tp-tiktok-post.ts <postId | path-to-mp4> [caption file] [--dry-run] [--no-commit]
//   TP_TT_POST_IDS="20261214-tp721132 20261214-tp745634" npx tsx scripts/tp-tiktok-post.ts     (what the workflow does)
//
// Needs TP_TT_CLIENT_KEY / TP_TT_CLIENT_SECRET / TP_TT_REFRESH_TOKEN (optional TP_TT_PRIVACY, TP_SECRETS_TOKEN).
// A post id: the reel is the one in the media repo (<post id>/reel.mp4, needs MEDIA_REPO), the caption is the current layout rebuilt from the state record, and the result
// is recorded as `tiktok` in state/transferpacks.json (a post that already has a TikTok id / publish id is refused). A path to an mp4: no state is touched; the caption
// comes from the caption file (default: a short test text). Instagram, Threads, Facebook and YouTube are never touched. Exit code 1 when any post failed.
import "../src/transferpacks/env.js";

import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { REPO_ROOT } from "../src/config.js";
import { consoleLogger } from "../src/publish/http.js";
import { publicMediaUrl } from "../src/publish/mediaHost.js";
import { commitState } from "../src/state/commit.js";
import { captionFromRecord } from "../src/transferpacks/fbRepost.js";
import { STATE_FILE, TpStore } from "../src/transferpacks/state.js";
import { publishTiktokVideo, ttCredsFromEnv } from "../src/transferpacks/tiktok.js";

const log = consoleLogger;
const ID_RE = /^[0-9]{8}-tp[0-9a-f]{6}(-r\d+)?(-c\d+)?$/;

async function main(): Promise<number> {
  const args = process.argv.slice(2).filter((a) => !a.startsWith("--"));
  const dryRun = process.argv.includes("--dry-run");
  const creds = ttCredsFromEnv();
  if (!creds && !dryRun) throw new Error("TP_TT_CLIENT_KEY / TP_TT_CLIENT_SECRET / TP_TT_REFRESH_TOKEN not set");
  const common = { dryRun, log, creds, privacy: process.env.TP_TT_PRIVACY };

  // manual mode: a local mp4
  if (args[0] && /\.mp4$/i.test(args[0])) {
    const videoPath = resolve(args[0]);
    if (!existsSync(videoPath)) throw new Error(`no such file: ${videoPath}`);
    const caption = args[1] ? readFileSync(resolve(args[1]), "utf8") : "TransferPacks test post #transfers #transfernews";
    const r = await publishTiktokVideo(caption, { ...common, videoPath });
    log.info(`TIKTOK ${r.permalink ?? r.id ?? r.publishId} (privacy ${r.privacy})`);
    return 0;
  }

  const ids = (args.length ? args : (process.env.TP_TT_POST_IDS ?? "").split(/[\s,]+/)).filter(Boolean);
  if (!ids.length) throw new Error("give a post id or an mp4 path, or set TP_TT_POST_IDS");
  for (const id of ids) if (!ID_RE.test(id)) throw new Error(`not a post id: ${JSON.stringify(id.slice(0, 40))}`);
  const store = new TpStore(resolve(REPO_ROOT, "state"));
  let failed = 0;
  for (const id of ids) {
    try {
      const rec = store.state.posts.find((p) => p.id === id);
      if (!rec) throw new Error(`no post ${id} in state/${STATE_FILE}`);
      if (rec.deleted) throw new Error(`${id} was deleted`);
      if (rec.tiktok?.publishId && !rec.tiktok.error) throw new Error(`${id} is already on TikTok (${rec.tiktok.id ?? rec.tiktok.publishId})`);
      log.info(`${id}: ${rec.player} ${rec.fromClub} -> ${rec.toClub}, TikTok only`);
      const caption = captionFromRecord(rec);
      const videoUrl = publicMediaUrl(`${id.replace(/-c\d+$/, "")}/reel.mp4`);
      const r = await publishTiktokVideo(caption, { ...common, videoUrl });
      if (!dryRun) {
        // one pack reel = one TikTok video: every card record of the reel gets the result
        for (const p of store.state.posts) if (p.id === id || (rec.mediaId && p.mediaId === rec.mediaId)) p.tiktok = { at: new Date().toISOString(), id: r.id, publishId: r.publishId, privacy: r.privacy, permalink: r.permalink };
        store.save();
      }
      log.info(`${id}: TIKTOK ${r.permalink ?? r.id ?? r.publishId} (privacy ${r.privacy})`);
    } catch (err) {
      failed++;
      log.warn(`${id}: FAILED: ${(err as Error).message}`);
    }
  }
  if (!dryRun && !process.argv.includes("--no-commit")) commitState(REPO_ROOT, `transferpacks TikTok posts ${ids.join(" ")}`);
  return failed ? 1 : 0;
}

if (process.argv[1] && /tp-tiktok-post\.[tj]s$/.test(process.argv[1])) main().then((c) => process.exit(c), (err) => (console.error((err as Error).message), process.exit(1)));
