// Instagram content publishing for single-image posts and Reels. Host is graph.facebook.com (system-user token) or
// graph.instagram.com (Instagram Login token), picked in config.ts.
//   image: container (image_url, caption) -> poll status_code -> media_publish
//   reel:  container (media_type=REELS, video_url, cover_url, caption, share_to_feed) -> poll status_code (video processing) -> media_publish
// Docs: https://developers.facebook.com/docs/instagram-platform/content-publishing
// Every call goes through graphRequest, so --dry-run prints the exact request and sends nothing.

import { IG } from "../config.js";
import { GraphError, graphRequest, sleep, type Logger } from "./http.js";

export interface IgContext {
  dryRun: boolean;
  log: Logger;
  /** Poll interval for status_code. */
  pollMs?: number;
  /** Max time to wait for one container to reach FINISHED. */
  pollTimeoutMs?: number;
}

export interface PublishResult {
  containerId: string;
  mediaId: string;
  permalink: string;
}

const RATE_LIMIT_CODES = new Set([4, 17, 32, 613]);

/** media_publish is not idempotent. Only retry when Graph says the call was rejected before processing. */
function publishShouldRetry(err: unknown): boolean {
  return err instanceof GraphError && (err.status === 429 || (err.code !== undefined && RATE_LIMIT_CODES.has(err.code)));
}

const base = () => `${IG.host}/${IG.apiVersion}`;
/** Placeholder in dry-run so printed URLs stay readable without credentials. */
const userId = () => IG.userId || "IG_USER_ID";

export function requireCreds(ctx: Pick<IgContext, "dryRun">): void {
  if (ctx.dryRun) return;
  if (!IG.userId || !IG.token) throw new Error("IG_USER_ID and IG_ACCESS_TOKEN must be set");
}

/** Synthetic responses so a dry run can walk the whole flow without network. */
let dryCounter = 0;
function dryReply(label: string): unknown {
  dryCounter++;
  switch (label) {
    case "publish-limit":
      return { data: [{ quota_usage: 0, config: { quota_total: 50, quota_duration: 86400 } }] };
    case "poll-status":
      return { status_code: "FINISHED" };
    case "media-publish":
      return { id: `DRY_MEDIA_${dryCounter}` };
    case "permalink":
      return { permalink: "https://www.instagram.com/p/DRY_RUN/" };
    default:
      return { id: `DRY_CONTAINER_${dryCounter}` };
  }
}

/** Posts kept in reserve: publishing stops when fewer than this many API posts remain in the 24 h window. */
export const QUOTA_HEADROOM = 2;

/** Not a failure: the quota guard skips publishing for this run. Callers log it and exit 0. */
export class PublishSkipped extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PublishSkipped";
  }
}

/**
 * Reads content_publishing_limit and throws PublishSkipped when quota_usage >= quota_total - QUOTA_HEADROOM.
 * Call before any upload so a skipped run leaves no inflight marker and no media behind.
 */
export async function checkPublishingQuota(ctx: IgContext): Promise<void> {
  requireCreds(ctx);
  const url = `${base()}/${userId()}/content_publishing_limit?fields=config,quota_usage`;
  const res = await graphRequest<{ data: { quota_usage: number; config: { quota_total: number; quota_duration: number } }[] }>(
    { method: "GET", url, token: IG.token, label: "publish-limit" },
    { dryRun: ctx.dryRun, dryReply, log: ctx.log },
  );
  const q = res.data?.[0];
  if (!q) throw new Error("content_publishing_limit returned no data");
  ctx.log.info(`publishing quota: ${q.quota_usage}/${q.config.quota_total} in last ${q.config.quota_duration}s`);
  if (q.quota_usage >= q.config.quota_total - QUOTA_HEADROOM) {
    throw new PublishSkipped(
      `publishing quota ${q.quota_usage}/${q.config.quota_total} leaves fewer than ${QUOTA_HEADROOM} posts; skipping publish this run, the story stays queued`,
    );
  }
}

export interface RecentMedia {
  id: string;
  caption?: string;
  timestamp: string;
  permalink: string;
}

/** Last 10 posts of the account. Used to find out whether a stuck publish actually went live. */
export async function listRecentMedia(ctx: IgContext & { mockMedia?: RecentMedia[] }): Promise<RecentMedia[]> {
  requireCreds(ctx);
  const res = await graphRequest<{ data: RecentMedia[] }>(
    {
      method: "GET",
      url: `${base()}/${userId()}/media?fields=id,caption,timestamp,permalink&limit=10`,
      token: IG.token,
      label: "list-media",
    },
    {
      dryRun: ctx.dryRun,
      dryReply: (label) => (label === "list-media" ? { data: ctx.mockMedia ?? [] } : dryReply(label)),
      log: ctx.log,
    },
  );
  return res.data ?? [];
}

async function createContainer(ctx: IgContext, form: Record<string, string>, label: string): Promise<string> {
  const res = await graphRequest<{ id: string }>(
    { method: "POST", url: `${base()}/${userId()}/media`, form: { ...form }, token: IG.token, label },
    { dryRun: ctx.dryRun, dryReply, log: ctx.log },
  );
  return res.id;
}

/** Polls status_code until FINISHED. Throws on ERROR, EXPIRED, or PUBLISHED. */
async function waitUntilFinished(ctx: IgContext, containerId: string): Promise<void> {
  if (ctx.dryRun) {
    await graphRequest(
      { method: "GET", url: `${base()}/${containerId}?fields=status_code`, token: IG.token, label: "poll-status" },
      { dryRun: true, dryReply, log: ctx.log },
    );
    return;
  }
  const interval = ctx.pollMs ?? 5_000;
  const deadline = Date.now() + (ctx.pollTimeoutMs ?? 300_000);
  for (;;) {
    const res = await graphRequest<{ status_code: string; status?: string }>(
      { method: "GET", url: `${base()}/${containerId}?fields=status_code,status`, token: IG.token, label: "poll-status" },
      { dryRun: false, dryReply, log: ctx.log },
    );
    if (res.status_code === "FINISHED") return;
    if (res.status_code === "PUBLISHED") throw new Error(`container ${containerId} is already PUBLISHED`);
    if (res.status_code === "ERROR" || res.status_code === "EXPIRED") {
      throw new Error(`container ${containerId} status ${res.status_code}: ${res.status ?? "no detail"}`);
    }
    if (Date.now() > deadline) throw new Error(`container ${containerId} still ${res.status_code} after timeout`);
    await sleep(interval);
  }
}

/** Non-fatal: the post is already live once media_publish succeeds, so a lookup failure must not lose the record. */
async function fetchPermalink(ctx: IgContext, mediaId: string): Promise<string> {
  try {
    const res = await graphRequest<{ permalink: string }>(
      { method: "GET", url: `${base()}/${mediaId}?fields=permalink`, token: IG.token, label: "permalink" },
      { dryRun: ctx.dryRun, dryReply, log: ctx.log },
    );
    return res.permalink;
  } catch (err) {
    ctx.log.warn(`permalink lookup failed for ${mediaId} (post is live): ${(err as Error).message}`);
    return "unknown";
  }
}

export interface ImageInput {
  caption: string;
  /** Public JPEG URL (1080x1350 for 4:5). */
  imageUrl: string;
  /** Called right before media_publish, so the caller can persist a "may be live" marker. */
  beforePublish: () => void;
}

async function publishContainer(ctx: IgContext, container: string, beforePublish: () => void): Promise<PublishResult> {
  beforePublish();
  const res = await graphRequest<{ id: string }>(
    {
      method: "POST",
      url: `${base()}/${userId()}/media_publish`,
      form: { creation_id: container },
      token: IG.token,
      label: "media-publish",
      shouldRetry: publishShouldRetry,
    },
    { dryRun: ctx.dryRun, dryReply, log: ctx.log },
  );
  const permalink = await fetchPermalink(ctx, res.id);
  return { containerId: container, mediaId: res.id, permalink };
}

export async function publishImage(ctx: IgContext, input: ImageInput): Promise<PublishResult> {
  requireCreds(ctx);
  const container = await createContainer(ctx, { image_url: input.imageUrl, caption: input.caption }, "create-image-container");
  await waitUntilFinished(ctx, container);
  return publishContainer(ctx, container, input.beforePublish);
}

/** Video processing takes 30-120 s. Gives up after this long; the caller then falls back to the image post. */
export const REEL_POLL_TIMEOUT_MS = 240_000;

export interface ReelInput {
  caption: string;
  /** Public MP4 URL (H.264/AAC, 9:16, 3-90 s). */
  videoUrl: string;
  /** Public JPEG used as the Reel cover. */
  coverUrl?: string;
  /** Called right before media_publish. Once it ran, the post may be live and the caller must not fall back to an image. */
  beforePublish: () => void;
}

export async function publishReel(ctx: IgContext, input: ReelInput): Promise<PublishResult> {
  requireCreds(ctx);
  const form: Record<string, string> = { media_type: "REELS", video_url: input.videoUrl, caption: input.caption, share_to_feed: "true" };
  if (input.coverUrl) form.cover_url = input.coverUrl;
  const container = await createContainer(ctx, form, "create-reel-container");
  await waitUntilFinished({ ...ctx, pollTimeoutMs: ctx.pollTimeoutMs ?? REEL_POLL_TIMEOUT_MS }, container);
  return publishContainer(ctx, container, input.beforePublish);
}
