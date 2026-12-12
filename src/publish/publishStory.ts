// One rendered card -> live Instagram post, with state bookkeeping and crash recovery.

import { CAPTION_MAX, GITHUB, IG } from "../config.js";
import type { PublishedStory } from "../types.js";
import type { Inflight, Store } from "../state/store.js";
import { consoleLogger, type Logger } from "./http.js";
import { checkPublishingQuota, listRecentMedia, publishImage, type RecentMedia } from "./instagram.js";
import { createMediaHost, verifyPublicUrls } from "./mediaHost.js";
import { crossPostToThreads, type ThreadsCreds } from "./threads.js";

export interface PublishOptions {
  dryRun: boolean;
  store: Store;
  log?: Logger;
  /** Threads credentials (already resolved, see threadsToken.ts). Absent = no Threads cross-post. */
  threads?: ThreadsCreds | null;
  /** Test hook: the Threads poster. */
  crossPost?: typeof crossPostToThreads;
}

export interface PublishInput {
  postId: string;
  /** Absolute path of the rendered JPEG. */
  cardPath: string;
  caption: string;
  /** Text for the Threads cross-post. Absent = none. */
  threadsText?: string;
  pending: Inflight["pending"];
}

const normalize = (s: string) => s.replace(/\s+/g, " ").trim();

/** Instagram timestamps look like 2026-12-10T16:45:00+0000. Date.parse wants a colon in the offset. */
const parseIgTime = (t: string) => Date.parse(t.replace(/([+-]\d{2})(\d{2})$/, "$1:$2"));

/** Clock skew allowance when comparing Instagram's timestamp with our local startedAt. */
const SKEW_MS = 60_000;

/**
 * Runs when state/inflight.json exists (a previous run stopped mid-publish). Looks for a live post
 * with the same caption start after the marker time. Found: record it. Not found: clear the marker.
 * If the list call fails, throw and keep the marker so the queue never double-posts.
 */
export async function reconcileInflight(inflight: Inflight, opts: PublishOptions): Promise<PublishedStory | null> {
  const log = opts.log ?? consoleLogger;
  log.info(`reconcile: stuck marker for ${inflight.postId} (stage ${inflight.stage}, started ${inflight.startedAt})`);
  let media: RecentMedia[];
  try {
    media = await listRecentMedia({ dryRun: opts.dryRun, log });
  } catch (err) {
    throw new Error(`reconcile: cannot list recent posts (${(err as Error).message}). Marker kept, will retry next run.`);
  }
  const known = new Set(opts.store.published().map((p) => p.mediaId));
  const hit = media.find(
    (m) =>
      !known.has(m.id) &&
      normalize(m.caption ?? "").startsWith(normalize(inflight.captionHead)) &&
      parseIgTime(m.timestamp) >= Date.parse(inflight.startedAt) - SKEW_MS,
  );
  if (hit) {
    const rec: PublishedStory = { ...inflight.pending, mediaId: hit.id, permalink: hit.permalink, publishedAt: hit.timestamp };
    if (!opts.dryRun) {
      opts.store.appendPublished(rec);
      opts.store.clearInflight();
    }
    log.info(`reconcile: ${inflight.postId} was already live as ${hit.id}, recorded`);
    return rec;
  }
  log.info(`reconcile: no live post for ${inflight.postId}, clearing marker`);
  if (!opts.dryRun) opts.store.clearInflight();
  return null;
}

/** Publishes one card. Returns the state record (in dry-run, the record that would be written). */
export async function publishStory(input: PublishInput, opts: PublishOptions): Promise<PublishedStory> {
  const log = opts.log ?? consoleLogger;
  const { dryRun, store } = opts;
  const { postId, caption } = input;
  if (caption.length > CAPTION_MAX) throw new Error(`caption is ${caption.length} chars, Instagram max is ${CAPTION_MAX}`);
  if (!dryRun && (!IG.userId || !IG.token)) throw new Error("IG_USER_ID and IG_ACCESS_TOKEN must be set");
  // Before the inflight marker and the media upload: a skipped run must leave no trace.
  await checkPublishingQuota({ dryRun, log });

  const marker = (stage: Inflight["stage"]): Inflight => ({
    postId,
    stage,
    startedAt: new Date().toISOString(),
    captionHead: caption.slice(0, 80),
    pending: input.pending,
  });
  let stage: Inflight["stage"] = "uploading";
  if (!dryRun) store.writeInflight(marker(stage));

  try {
    const host = createMediaHost();
    const remotePath = `${postId}/card.jpg`;
    const files = [{ localPath: input.cardPath, remotePath, contentType: "image/jpeg" as const }];
    log.info(`media host: ${host.name} (${GITHUB.mediaRepo || "MEDIA_REPO"})`);
    const urls = await host.upload(files, { dryRun, log });
    let imageUrl = urls.get(remotePath)!;
    try {
      await verifyPublicUrls([{ url: imageUrl, contentType: "image/jpeg" }], { dryRun, log, attempts: 8 });
    } catch (err) {
      const alt = host.alternates(remotePath, dryRun)[0];
      if (!alt) throw err;
      log.warn(`${(err as Error).message}; trying ${alt}`);
      await verifyPublicUrls([{ url: alt, contentType: "image/jpeg" }], { dryRun, log, attempts: 6 });
      imageUrl = alt;
    }

    const result = await publishImage(
      { dryRun, log },
      {
        caption,
        imageUrl,
        beforePublish: () => {
          stage = "publishing";
          if (!dryRun) store.writeInflight(marker(stage));
        },
      },
    );
    const record: PublishedStory = { ...input.pending, mediaId: result.mediaId, permalink: result.permalink, publishedAt: new Date().toISOString() };
    if (!dryRun) {
      store.appendPublished(record);
      store.clearInflight();
    }
    log.info(`${dryRun ? "[dry-run] " : ""}published ${postId} -> ${record.permalink} (media ${record.mediaId})`);

    // Threads right after Instagram, with the same image URL. crossPostToThreads never throws, and a failure here
    // must not touch the Instagram record, the inflight marker (already cleared) or the exit code.
    if (input.threadsText) {
      let th: Awaited<ReturnType<typeof crossPostToThreads>>;
      try {
        th = await (opts.crossPost ?? crossPostToThreads)({ dryRun, log, creds: opts.threads }, { text: input.threadsText, imageUrl });
      } catch (err) {
        log.warn(`threads: unexpected failure (Instagram is unaffected): ${(err as Error).message}`);
        th = { at: new Date().toISOString(), error: (err as Error).message.slice(0, 300) };
      }
      if (th) {
        record.threads = th;
        if (!dryRun) {
          try {
            store.updatePublished(record.id, { threads: th });
          } catch (err) {
            log.warn(`threads: could not record the result in published.json: ${(err as Error).message}`);
          }
        }
      }
    }
    return record;
  } catch (err) {
    // Before media_publish nothing is live, so clear the marker. After it, keep the marker so the next run reconciles.
    if (!dryRun && stage === "uploading") store.clearInflight();
    throw err;
  }
}
