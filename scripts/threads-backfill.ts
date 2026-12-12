// One-off: cross-posts every published Instagram card that has no Threads post id yet, oldest first.
//   npx tsx scripts/threads-backfill.ts --dry-run [--max N]   # lists records, Threads texts and image URLs; posts and writes nothing
//   npx tsx scripts/threads-backfill.ts [--max N] [--commit]  # posts (needs THREADS_USER_ID / THREADS_ACCESS_TOKEN)
// Each outcome is stored on its record (field "threads", same as the live news run) right after the attempt.
// --commit pushes state/ at the end, also when the run stops early. Without it the state changes stay local.
// Rerunning is safe: a record with a Threads post id is never posted again.
// Images come from the public media repo, which keeps only the last few days (MEDIA_KEEP_DAYS): an old card whose URL
// is gone is skipped and logged. Exit codes: 0 ok, 1 error.

import { resolve } from "node:path";
import { REPO_ROOT, THREADS } from "../src/config.js";
import { consoleLogger, sleep } from "../src/publish/http.js";
import { createMediaHost, publicMediaUrl, verifyPublicUrls } from "../src/publish/mediaHost.js";
import { backfillPath, pendingBackfill, threadsTextFor } from "../src/publish/threadsBackfill.js";
import { crossPostToThreads, type ThreadsCreds } from "../src/publish/threads.js";
import { resolveThreadsToken } from "../src/publish/threadsToken.js";
import { commitState } from "../src/state/commit.js";
import { Store } from "../src/state/store.js";
import type { PublishedStory } from "../src/types.js";

const log = consoleLogger;
/** Gap between two posts. Threads rate limits and spam checks are not documented, so keep it human-paced. */
const GAP_MS = { min: 30_000, spread: 30_000 };

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const commit = args.includes("--commit");
const maxAt = args.indexOf("--max");
const max = maxAt < 0 ? Infinity : Number(args[maxAt + 1]);

/** The first URL that answers 200 with image/jpeg: the jsDelivr URL, then its raw alternate. Null when none does. */
async function reachableImage(rec: PublishedStory): Promise<{ url?: string; error?: string }> {
  const remotePath = backfillPath(rec);
  const candidates = [publicMediaUrl(remotePath), ...createMediaHost().alternates(remotePath)];
  let error = "";
  for (const url of candidates) {
    try {
      await verifyPublicUrls([{ url, contentType: "image/jpeg" }], { dryRun: false, log, attempts: 1 });
      return { url };
    } catch (err) {
      error = (err as Error).message;
    }
  }
  return { error };
}

async function main(): Promise<number> {
  if (maxAt >= 0 && (!Number.isInteger(max) || max < 1)) {
    console.error("--max needs a whole number >= 1");
    return 1;
  }
  const stateDir = resolve(REPO_ROOT, "state");
  const store = new Store(stateDir);
  const records = pendingBackfill(store.published());
  const threadsToken = resolveThreadsToken(THREADS.token, THREADS.tokenKey, stateDir);
  const creds: ThreadsCreds | null = THREADS.userId && threadsToken ? { userId: THREADS.userId, token: threadsToken } : null;
  if (!dryRun && !creds) {
    console.error("THREADS_USER_ID and THREADS_ACCESS_TOKEN must be set (or run with --dry-run)");
    return 1;
  }
  log.info(`${records.length} record(s) without a Threads post id, oldest first${Number.isFinite(max) ? `, max ${max}` : ""}${dryRun ? " [dry-run]" : ""}`);

  const changed: string[] = [];
  let done = 0; // posts made, or listed in a dry run
  try {
    for (const rec of records) {
      if (done >= max) break;
      const text = threadsTextFor(rec);
      if (!text) {
        log.warn(`skip ${rec.id}: caption does not have the expected layout, Threads text cannot be rebuilt`);
        continue;
      }
      const image = await reachableImage(rec);
      if (!image.url) {
        log.warn(`skip ${rec.id}: card image not reachable (${image.error}). Old cards are pruned from the media repo.`);
        continue;
      }
      if (dryRun) {
        log.info(`[dry-run] ${rec.id} (${rec.publishedAt}) image ${image.url}`);
        log.info(`[dry-run]   text (${text.length} chars): ${JSON.stringify(text)}`);
        done++;
        continue;
      }
      if (done > 0) await sleep(GAP_MS.min + Math.random() * GAP_MS.spread);
      const outcome = await crossPostToThreads({ dryRun: false, log, creds }, { text, imageUrl: image.url });
      if (!outcome) throw new Error("Threads is not configured");
      store.updatePublished(rec.id, { threads: outcome });
      changed.push(rec.id);
      done++;
      if (outcome.id) log.info(`threads backfill: ${rec.id} -> ${outcome.permalink ?? outcome.id}`);
      else log.warn(`threads backfill: ${rec.id} failed, will be retried on the next run: ${outcome.error}`);
    }
  } finally {
    if (!dryRun && commit && changed.length) commitState(REPO_ROOT, `threads backfill ${changed.join(", ")}`);
  }
  log.info(`${dryRun ? "[dry-run] would post" : "done:"} ${done} record(s)${dryRun ? "; nothing sent, nothing written" : ""}`);
  return 0;
}

main().then((c) => process.exit(c), (err) => {
  console.error((err as Error).message.slice(0, 300));
  process.exit(1);
});
