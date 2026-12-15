// Publishes an ALREADY posted @transferpacks reel to Threads only (Instagram, Facebook and YouTube are not touched): the reel and cover are the ones in the media repo
// (<post id>/reel.mp4 and cover.jpg, kept for the last day), the text is the Threads text rebuilt from the state record. scripts/tp-threads-post.ts runs it.

import type { Logger } from "../publish/http.js";
import { crossPostToThreads, type ThreadsCreds } from "../publish/threads.js";
import { buildThreadsText } from "./caption.js";
import { captionInputFromRecord } from "./fbRepost.js";
import type { PostRecord } from "./types.js";

/** The Threads text of a stored record: the template layout (same input as the Instagram caption rebuild), fitted to the Threads length rules. */
export const threadsTextFromRecord = (rec: PostRecord): string => buildThreadsText(captionInputFromRecord(rec));

export interface ThreadsRepostOptions {
  log: Logger;
  creds: ThreadsCreds;
  /** Public URL of a file in the media repo. */
  urlOf: (remotePath: string) => string;
  fetch?: typeof fetch;
}

/** Replaces every occurrence of the Threads token in a message (Graph errors can echo request data). */
export const maskToken = (msg: string, token: string): string => (token ? msg.split(token).join("***") : msg);

/** Checks the reel and cover are still served, then publishes the reel to Threads. Refuses a post that already has a Threads id or was deleted. Returns the Threads result; throws when it cannot publish. */
export async function repostToThreads(rec: PostRecord, o: ThreadsRepostOptions): Promise<{ id: string; permalink?: string; text: string; videoUrl: string }> {
  if (rec.threads?.id) throw new Error(`${rec.id} is already on Threads (${rec.threads.id})`);
  if (rec.deleted) throw new Error(`${rec.id} was deleted`);
  const base = rec.id.replace(/-c\d+$/, "");
  const videoUrl = o.urlOf(`${base}/reel.mp4`);
  const coverUrl = o.urlOf(`${base}/cover.jpg`);
  const f = o.fetch ?? fetch;
  for (const [url, type] of [
    [videoUrl, "video/mp4"],
    [coverUrl, "image/jpeg"],
  ] as const) {
    const res = await f(url, { method: "HEAD", redirect: "follow", signal: AbortSignal.timeout(20_000) });
    const got = (res.headers.get("content-type") ?? "").split(";")[0].trim();
    if (res.status !== 200 || got !== type) throw new Error(`not served: ${url} answered HTTP ${res.status} ${got}`);
  }
  o.log.info(`${rec.id}: reel and cover served (HTTP 200)`);
  const text = threadsTextFromRecord(rec);
  const r = await crossPostToThreads({ dryRun: false, log: o.log, creds: o.creds }, { text, imageUrl: coverUrl, videoUrl });
  if (!r) throw new Error("Threads is not configured");
  if (!r.id) throw new Error(maskToken(r.error ?? "no Threads id returned", o.creds.token));
  return { id: r.id, permalink: r.permalink, text, videoUrl };
}
