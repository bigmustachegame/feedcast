// Cross-post of a published card to Threads (official API, graph.threads.net), single image:
//   POST /{user}/threads (media_type=IMAGE + image_url, or VIDEO + video_url for a Reel; text) -> poll status until FINISHED -> POST /{user}/threads_publish -> permalink.
// Never fatal: crossPostToThreads catches everything and returns what happened, so Instagram and the state commit are never affected.
// Docs: https://developers.facebook.com/docs/threads/posts

import { THREADS } from "../config.js";
import { GraphError, graphRequest, sleep, type Logger } from "./http.js";

export interface ThreadsCreds {
  userId: string;
  token: string;
}

export interface ThreadsContext {
  dryRun: boolean;
  log: Logger;
  /** Credentials, or null/undefined when Threads is not configured. */
  creds?: ThreadsCreds | null;
  /** Wait before the first status check (Meta recommends giving the container time) and between checks. */
  pollMs?: number;
  pollTimeoutMs?: number;
}

export interface ThreadsOutcome {
  at: string;
  id?: string;
  permalink?: string;
  error?: string;
  /** Set by hand to keep a record out of the Threads backfill. */
  skipped?: boolean;
}

const base = () => `${THREADS.host}/${THREADS.apiVersion}`;

let dryCounter = 0;
function dryReply(label: string): unknown {
  dryCounter++;
  switch (label) {
    case "threads-status":
      return { id: "DRY_THREADS_CONTAINER", status: "FINISHED" };
    case "threads-publish":
      return { id: `DRY_THREADS_POST_${dryCounter}` };
    case "threads-permalink":
      return { permalink: "https://www.threads.net/@swapsfootball/post/DRY_RUN" };
    default:
      return { id: `DRY_THREADS_CONTAINER_${dryCounter}` };
  }
}

/** threads_publish is not idempotent: retry only when Meta rejected the call before processing (rate limit). */
const publishShouldRetry = (err: unknown): boolean => err instanceof GraphError && (err.status === 429 || err.code === 4 || err.code === 17);

async function pollFinished(ctx: ThreadsContext, creds: ThreadsCreds, containerId: string, video = false): Promise<void> {
  const url = `${base()}/${containerId}?${new URLSearchParams({ fields: "status,error_message", access_token: creds.token })}`;
  const spec = { method: "GET" as const, url, token: creds.token, label: "threads-status" };
  if (ctx.dryRun) {
    await graphRequest(spec, { dryRun: true, dryReply, log: ctx.log });
    return;
  }
  const interval = ctx.pollMs ?? 5_000;
  const deadline = Date.now() + (ctx.pollTimeoutMs ?? (video ? 180_000 : 120_000));
  await sleep(interval); // a container is rarely ready instantly
  for (;;) {
    const res = await graphRequest<{ status: string; error_message?: string }>(spec, { dryRun: false, dryReply, log: ctx.log });
    if (res.status === "FINISHED") return;
    if (res.status === "PUBLISHED") throw new Error(`container ${containerId} is already PUBLISHED`);
    if (res.status === "ERROR" || res.status === "EXPIRED") throw new Error(`container ${containerId} ${res.status}: ${res.error_message ?? "no detail"}`);
    if (Date.now() > deadline) throw new Error(`container ${containerId} still ${res.status} after timeout`);
    await sleep(interval);
  }
}

/**
 * Posts `text` + the image to Threads. Returns the outcome (permalink or error); never throws.
 * Without credentials: one log line and undefined (dry runs still print the calls with placeholders).
 */
export async function crossPostToThreads(ctx: ThreadsContext, input: { text: string; imageUrl: string; /** Reel stories: post this video instead of the image. */ videoUrl?: string }): Promise<ThreadsOutcome | undefined> {
  const at = new Date().toISOString();
  const creds = ctx.creds ?? (ctx.dryRun ? { userId: "THREADS_USER_ID", token: "THREADS_ACCESS_TOKEN" } : null);
  if (!creds || !creds.userId || !creds.token) {
    ctx.log.info("threads: THREADS_USER_ID / THREADS_ACCESS_TOKEN not set, skipping Threads");
    return undefined;
  }
  try {
    const opts = { dryRun: ctx.dryRun, dryReply, log: ctx.log };
    const container = await graphRequest<{ id: string }>(
      {
        method: "POST",
        url: `${base()}/${creds.userId}/threads`,
        form: input.videoUrl
          ? { media_type: "VIDEO", video_url: input.videoUrl, text: input.text, access_token: creds.token }
          : { media_type: "IMAGE", image_url: input.imageUrl, text: input.text, access_token: creds.token },
        token: creds.token,
        label: "threads-create",
      },
      opts,
    );
    await pollFinished(ctx, creds, container.id, !!input.videoUrl);
    const pub = await graphRequest<{ id: string }>(
      {
        method: "POST",
        url: `${base()}/${creds.userId}/threads_publish`,
        form: { creation_id: container.id, access_token: creds.token },
        token: creds.token,
        label: "threads-publish",
        shouldRetry: publishShouldRetry,
      },
      opts,
    );
    let permalink: string | undefined;
    try {
      const r = await graphRequest<{ permalink?: string }>(
        { method: "GET", url: `${base()}/${pub.id}?${new URLSearchParams({ fields: "permalink", access_token: creds.token })}`, token: creds.token, label: "threads-permalink" },
        opts,
      );
      permalink = r.permalink;
    } catch (err) {
      ctx.log.warn(`threads: permalink lookup failed (post is live): ${(err as Error).message}`);
    }
    ctx.log.info(`${ctx.dryRun ? "[dry-run] " : ""}threads: published ${permalink ?? pub.id}`);
    return { at, id: pub.id, permalink };
  } catch (err) {
    const error = (err as Error).message.split(creds.token).join("***").slice(0, 300);
    ctx.log.warn(`threads: cross-post failed (Instagram is unaffected): ${error}`);
    return { at, error };
  }
}
