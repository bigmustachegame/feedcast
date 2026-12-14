// Publishers of @transferpacks. Instagram (Reel) and Threads (video) are implemented on top of the shared publishers in src/publish/ (the
// credentials come from TP_IG_* / TP_THREADS_* / TP_FB_* / TP_YT_*: env.ts maps the Instagram ones before config.ts loads). X is
// declared here as a stub with the same interface so the pipeline can list them; they have no implementation and are never run.
// YouTube Shorts (TP_YT_CLIENT_ID / TP_YT_CLIENT_SECRET / TP_YT_REFRESH_TOKEN, optional TP_YT_PRIVACY) is implemented in youtube.ts.
// TikTok (TP_TT_CLIENT_KEY / TP_TT_CLIENT_SECRET / TP_TT_REFRESH_TOKEN, optional TP_TT_PRIVACY and TP_SECRETS_TOKEN) is implemented in tiktok.ts.

import { IG } from "../config.js";
import type { Logger } from "../publish/http.js";
import { publishReel } from "../publish/instagram.js";
import { crossPostToThreads } from "../publish/threads.js";
import { fbCredsFromEnv, publishFacebookReel } from "./facebook.js";
import { publishTiktokVideo, ttCredsFromEnv } from "./tiktok.js";
import { publishYoutubeShort, ytCredsFromEnv } from "./youtube.js";

export interface PublishPayload {
  postId: string;
  caption: string;
  threadsText: string;
  /** Local reel.mp4 of the post (YouTube uploads the bytes itself; without it the reel is downloaded from the CDN URL). */
  videoPath?: string;
  /** Local cover (the closed pack, JPEG): YouTube sets it as the Short's thumbnail so the preview does not show the revealed card. */
  coverPath?: string;
}

/** Public URLs of the media after the CDN upload. */
export interface MediaUrls {
  video: string;
  /** 1080x1920 grid cover (JPEG). */
  cover: string;
}

export interface PublishContext {
  dryRun: boolean;
  log: Logger;
  /** Called right before the post can become live (Instagram: before media_publish), so the caller can persist a marker. */
  beforePublish?: () => void;
}

export interface PublishOutcome {
  mediaId?: string;
  permalink?: string;
  error?: string;
  /** TikTok: the publish id and the privacy level the post went out with. */
  publishId?: string;
  privacy?: string;
}

export interface SocialPublisher {
  readonly id: "instagram" | "threads" | "facebook" | "youtube" | "tiktok" | "x";
  /** False for the stubs. */
  readonly implemented: boolean;
  /** Credentials present (dry runs treat every implemented publisher as configured). */
  configured(): boolean;
  publish(post: PublishPayload, urls: MediaUrls, ctx: PublishContext): Promise<PublishOutcome>;
}

export const instagramPublisher: SocialPublisher = {
  id: "instagram",
  implemented: true,
  configured: () => !!IG.userId && !!IG.token,
  async publish(post, urls, ctx) {
    const r = await publishReel({ dryRun: ctx.dryRun, log: ctx.log }, { caption: post.caption, videoUrl: urls.video, coverUrl: urls.cover, beforePublish: ctx.beforePublish ?? (() => {}) });
    return { mediaId: r.mediaId, permalink: r.permalink };
  },
};

export const threadsPublisher: SocialPublisher = {
  id: "threads",
  implemented: true,
  configured: () => !!process.env.TP_THREADS_USER_ID && !!process.env.TP_THREADS_ACCESS_TOKEN,
  async publish(post, urls, ctx) {
    const creds = this.configured() ? { userId: process.env.TP_THREADS_USER_ID!, token: process.env.TP_THREADS_ACCESS_TOKEN! } : null;
    const r = await crossPostToThreads({ dryRun: ctx.dryRun, log: ctx.log, creds }, { text: post.threadsText, imageUrl: urls.cover, videoUrl: urls.video });
    if (!r) return {};
    return { mediaId: r.id, permalink: r.permalink, error: r.error };
  },
};

/** Facebook Page Reel (hosted-file upload of the same mp4 and caption). An error is returned, not thrown: it must never undo Instagram or Threads. */
export const facebookPublisher: SocialPublisher = {
  id: "facebook",
  implemented: true,
  configured: () => !!fbCredsFromEnv(),
  async publish(post, urls, ctx) {
    try {
      const r = await publishFacebookReel(urls.video, post.caption, { dryRun: ctx.dryRun, log: ctx.log, creds: fbCredsFromEnv() });
      return { mediaId: r.id, permalink: r.permalink };
    } catch (err) {
      ctx.log.warn(`facebook: failed (Instagram and Threads are unaffected): ${(err as Error).message}`);
      return { error: (err as Error).message };
    }
  },
};

/** YouTube Short (resumable upload of the same mp4; title, description and tags from the caption). An error is returned, not thrown: it must never undo Instagram, Threads or Facebook. */
export const youtubePublisher: SocialPublisher = {
  id: "youtube",
  implemented: true,
  configured: () => !!ytCredsFromEnv(),
  async publish(post, urls, ctx) {
    try {
      const r = await publishYoutubeShort(post.caption, { dryRun: ctx.dryRun, log: ctx.log, creds: ytCredsFromEnv(), videoPath: post.videoPath, videoUrl: urls.video, coverPath: post.coverPath, coverUrl: urls.cover, privacy: process.env.TP_YT_PRIVACY });
      return { mediaId: r.id, permalink: r.permalink };
    } catch (err) {
      ctx.log.warn(`youtube: failed (Instagram, Threads and Facebook are unaffected): ${(err as Error).message}`);
      return { error: (err as Error).message };
    }
  },
};

/** TikTok (Content Posting API, Direct Post of the same mp4 and caption). Without TP_TT_* it is skipped with an info line. An error is returned, not thrown: it must never undo another platform. */
export const tiktokPublisher: SocialPublisher = {
  id: "tiktok",
  implemented: true,
  configured: () => !!ttCredsFromEnv(),
  async publish(post, urls, ctx) {
    try {
      const r = await publishTiktokVideo(post.caption, { dryRun: ctx.dryRun, log: ctx.log, creds: ttCredsFromEnv(), videoPath: post.videoPath, videoUrl: urls.video, privacy: process.env.TP_TT_PRIVACY });
      return { mediaId: r.id, permalink: r.permalink, publishId: r.publishId, privacy: r.privacy };
    } catch (err) {
      ctx.log.warn(`tiktok: failed (the other platforms are unaffected): ${(err as Error).message}`);
      return { error: (err as Error).message };
    }
  },
};

class Stub implements SocialPublisher {
  readonly implemented = false;
  constructor(readonly id: "x") {}
  configured() {
    return false;
  }
  async publish(): Promise<PublishOutcome> {
    throw new Error(`${this.id} publishing is not implemented`);
  }
}

/** Not implemented yet: X. */
export const xPublisher = new Stub("x");

/** Every publisher the pipeline knows; only the implemented and configured ones run. Instagram is the primary: its record is the post. */
export const PUBLISHERS: SocialPublisher[] = [instagramPublisher, threadsPublisher, facebookPublisher, youtubePublisher, tiktokPublisher, xPublisher];
