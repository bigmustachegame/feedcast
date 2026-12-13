// One rendered card -> live Instagram post (image, or a Reel when requested), with state bookkeeping and crash recovery.

import { CAPTION_MAX, GITHUB, IG } from "../config.js";
import { dirname } from "node:path";
import type { PublishedStory } from "../types.js";
import type { Inflight, Store } from "../state/store.js";
import { consoleLogger, type Logger } from "./http.js";
import { renderReel, type ReelInput } from "../render/reel.js";
import { checkPublishingQuota, listRecentMedia, publishImage, publishReel, type PublishResult, type RecentMedia } from "./instagram.js";
import { createMediaHost, verifyPublicUrls, type MediaFile } from "./mediaHost.js";
import { crossPostToThreads, type ThreadsCreds } from "./threads.js";

export interface PublishOptions {
  dryRun: boolean;
  store: Store;
  log?: Logger;
  /** Threads credentials (already resolved, see threadsToken.ts). Absent = no Threads cross-post. */
  threads?: ThreadsCreds | null;
  /** Test hook: the Threads poster. */
  crossPost?: typeof crossPostToThreads;
  /** Test hook: the Reel renderer. */
  renderReel?: typeof renderReel;
  /** Test hook: the Reel publisher. */
  publishReel?: typeof publishReel;
}

export interface PublishInput {
  postId: string;
  /** Absolute path of the rendered JPEG. */
  cardPath: string;
  caption: string;
  /** Text for the Threads cross-post. Absent = none. */
  threadsText?: string;
  pending: Inflight["pending"];
  /** Present = publish this story as a Reel. Any failure before media_publish falls back to the normal image post. */
  reel?: ReelInput;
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

  let format: "image" | "reel" = "image";
  const marker = (stage: Inflight["stage"]): Inflight => ({
    postId,
    stage,
    startedAt: new Date().toISOString(),
    captionHead: caption.slice(0, 80),
    pending: { ...input.pending, format },
  });
  let stage: Inflight["stage"] = "uploading";
  const isPublishing = () => stage === "publishing";
  if (!dryRun) store.writeInflight(marker(stage));

  try {
    // 1. Render the Reel first (when asked). A render problem is not an error: the image post goes out instead.
    let reel: Awaited<ReturnType<typeof renderReel>> | undefined;
    if (input.reel) {
      try {
        reel = await (opts.renderReel ?? renderReel)(input.reel, dirname(input.cardPath), log, postId);
        log.info(`reel: rendered ${reel.durationSec.toFixed(1)} s, ${(reel.bytes / 1024).toFixed(0)} KB, ${(reel.renderMs / 1000).toFixed(1)} s${reel.voiced ? ", with voiceover" : ""}`);
      } catch (err) {
        log.warn(`reel: render failed (${(err as Error).message}); publishing the image post instead`);
      }
    }

    // 2. Upload the card (needed for the image post and as fallback) together with the Reel files in one push.
    const host = createMediaHost();
    const remote = { card: `${postId}/card.jpg`, video: `${postId}/reel.mp4`, cover: `${postId}/cover.jpg` };
    const files: MediaFile[] = [{ localPath: input.cardPath, remotePath: remote.card, contentType: "image/jpeg" }];
    if (reel) {
      files.push({ localPath: reel.path, remotePath: remote.video, contentType: "video/mp4" }, { localPath: reel.coverPath, remotePath: remote.cover, contentType: "image/jpeg" });
    }
    log.info(`media host: ${host.name} (${GITHUB.mediaRepo || "MEDIA_REPO"})`);
    const urls = await host.upload(files, { dryRun, log });
    /** Primary URL when it is reachable with the right content type, else the alternate host. */
    const reachable = async (remotePath: string, contentType: MediaFile["contentType"], attempts: number): Promise<string> => {
      const url = urls.get(remotePath)!;
      try {
        await verifyPublicUrls([{ url, contentType }], { dryRun, log, attempts });
        return url;
      } catch (err) {
        const alt = host.alternates(remotePath, dryRun)[0];
        if (!alt) throw err;
        log.warn(`${(err as Error).message}; trying ${alt}`);
        await verifyPublicUrls([{ url: alt, contentType }], { dryRun, log, attempts: Math.max(2, attempts - 2) });
        return alt;
      }
    };
    const imageUrl = await reachable(remote.card, "image/jpeg", 8);
    const beforePublish = () => {
      stage = "publishing";
      if (!dryRun) store.writeInflight(marker(stage));
    };

    // 3. Reel path. Fall back to the image only while nothing can be live: once beforePublish ran (media_publish is
    //    being called) an error is rethrown, the marker stays and the next run reconciles. Never double-publish.
    let result: PublishResult | undefined;
    let videoUrl: string | undefined;
    if (reel) {
      format = "reel";
      try {
        const video = await reachable(remote.video, "video/mp4", 8);
        const cover = await reachable(remote.cover, "image/jpeg", 6);
        result = await (opts.publishReel ?? publishReel)({ dryRun, log }, { caption, videoUrl: video, coverUrl: cover, beforePublish });
        videoUrl = video;
      } catch (err) {
        if (isPublishing()) throw err;
        log.warn(`reel: failed before publishing (${(err as Error).message}); publishing the image post instead`);
        format = "image";
      }
    }
    if (!result) result = await publishImage({ dryRun, log }, { caption, imageUrl, beforePublish });

    const record: PublishedStory = { ...input.pending, format, mediaId: result.mediaId, permalink: result.permalink, publishedAt: new Date().toISOString() };
    if (!dryRun) {
      store.appendPublished(record);
      store.clearInflight();
    }
    log.info(`${dryRun ? "[dry-run] " : ""}published ${postId} as ${format} -> ${record.permalink} (media ${record.mediaId})`);

    // Threads right after Instagram, with the same media (the Reel video for a Reel). crossPostToThreads never throws, and a failure here
    // must not touch the Instagram record, the inflight marker (already cleared) or the exit code.
    if (input.threadsText) {
      let th: Awaited<ReturnType<typeof crossPostToThreads>>;
      try {
        th = await (opts.crossPost ?? crossPostToThreads)({ dryRun, log, creds: opts.threads }, { text: input.threadsText, imageUrl, videoUrl });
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
    if (!dryRun && !isPublishing()) store.clearInflight();
    throw err;
  }
}
