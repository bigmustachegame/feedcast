// YouTube Shorts for @transferpacks (YouTube Data API v3, OAuth refresh token of an installed/Desktop client; scopes youtube.upload + youtube.readonly).
// The 9-15 s 1080x1920 reel is a Short by its shape, no extra flag. Resumable upload, plain fetch, no SDK:
//   1. POST oauth2.googleapis.com/token   grant_type=refresh_token                        -> access_token
//   2. POST upload/youtube/v3/videos?uploadType=resumable&part=snippet,status  (JSON metadata) -> Location header = session URL
//   3. PUT  <session URL>                 the mp4 bytes (an interrupted PUT is resumed from the offset the session reports) -> video resource {id}
//   4. GET  youtube/v3/videos?part=status,processingDetails   until the video is processed (thumbnails.set on a Short only counts once processing has finished)
//   5. POST upload/youtube/v3/thumbnails/set?videoId=...  the closed-pack cover (image/jpeg): without it the Short's preview is a frame of the reel, which is the revealed card
// Custom Shorts thumbnails: Studio since 2026-07-24, Data API since 2026-11-03 (before that thumbnails.set was silently ignored for Shorts). thumbnails.set accepts the
// youtube.upload scope. A thumbnail failure (403: channel not verified for custom thumbnails, ...) is logged and never fails the post.
// Tokens, the client secret, the Authorization header, the session URL and request bodies are never logged. The caller isolates failures: a YouTube error never affects Instagram, Threads or Facebook.
// Note: videos uploaded through the API by a project that has not passed the YouTube API audit are forced private, whatever TP_YT_PRIVACY says.

import { readFile } from "node:fs/promises";
import type { Logger } from "../publish/http.js";

export const YT_TOKEN_URL = "https://oauth2.googleapis.com/token";
export const YT_UPLOAD_URL = "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status";
export const YT_THUMB_URL = "https://www.googleapis.com/upload/youtube/v3/thumbnails/set";
export const YT_VIDEOS_URL = "https://www.googleapis.com/youtube/v3/videos";

export const YT_TITLE_MAX = 100;
export const YT_DESCRIPTION_MAX_BYTES = 5000;
export const YT_TAGS_MAX_CHARS = 500;
const SHORTS_SUFFIX = " #Shorts";

export interface YtCreds {
  clientId: string;
  clientSecret: string;
  refreshToken: string;
}

export interface YtMetadata {
  snippet: { title: string; description: string; tags: string[]; categoryId: string };
  status: { privacyStatus: YtPrivacy; selfDeclaredMadeForKids: boolean; containsSyntheticMedia: boolean };
}

export type YtPrivacy = "private" | "unlisted" | "public";

export interface YtResult {
  id?: string;
  permalink?: string;
  error?: string;
  /** The pack thumbnail was applied (only reported when a cover was given). */
  thumbnailSet?: boolean;
  /** Why the thumbnail was not applied; the post itself is fine. */
  thumbnailError?: string;
}

export interface YtOptions {
  dryRun: boolean;
  log: Logger;
  creds: YtCreds | null;
  /** The mp4 bytes (a local file, else downloaded from `videoUrl`). */
  videoPath?: string;
  videoUrl?: string;
  privacy?: string;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  /** Attempts per step on a network error or a 5xx/429 (default 3). */
  attempts?: number;
  /** The closed-pack cover (JPEG) set as the video's thumbnail: a local file, else downloaded from `coverUrl`. Neither = no thumbnail call. */
  coverPath?: string;
  coverUrl?: string;
  /** How long to wait for the video to finish processing before thumbnails.set (default 3 minutes), and the poll interval (default 5 s). */
  processingWaitMs?: number;
  processingPollMs?: number;
}

/** Every request has a deadline: a hung connection must not hold the whole run (and with it the state push) until the job timeout. */
export const YT_TIMEOUT = { api: 30_000, thumb: 60_000, download: 120_000, uploadMin: 120_000, uploadMax: 900_000 };
/** Upload deadline by size: at least 2 minutes, 1 second per 200 KB beyond that, at most 15 minutes. */
export const uploadTimeoutMs = (bytes: number): number => Math.min(YT_TIMEOUT.uploadMax, Math.max(YT_TIMEOUT.uploadMin, Math.ceil(bytes / (200 * 1024)) * 1000));
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const clip = (s: string, n = 300) => (s.length > n ? `${s.slice(0, n)}...` : s);

export function ytCredsFromEnv(env: NodeJS.ProcessEnv = process.env): YtCreds | null {
  const clientId = (env.TP_YT_CLIENT_ID ?? "").trim();
  const clientSecret = (env.TP_YT_CLIENT_SECRET ?? "").trim();
  const refreshToken = (env.TP_YT_REFRESH_TOKEN ?? "").trim();
  return clientId && clientSecret && refreshToken ? { clientId, clientSecret, refreshToken } : null;
}

/** TP_YT_PRIVACY: private (default) | unlisted | public. Anything else is private. */
export function ytPrivacy(value: string | undefined): YtPrivacy {
  const v = (value ?? "").trim().toLowerCase();
  return v === "public" || v === "unlisted" ? v : "private";
}

/** The API rejects `<` and `>` in titles, descriptions and tags. */
const stripAngles = (s: string) => s.replace(/[<>]/g, "");

/** Cuts to `max` UTF-8 bytes on a character boundary. */
export function truncateBytes(s: string, max: number): string {
  if (Buffer.byteLength(s) <= max) return s;
  let out = "";
  for (const ch of s) {
    if (Buffer.byteLength(out + ch) > max) break;
    out += ch;
  }
  return out.trimEnd();
}

/** Title: the caption's first line (the plain news headline: player and move), at most 100 chars, " #Shorts" appended when it fits, else cut with an ellipsis. */
export function ytTitle(caption: string): string {
  const first = caption.split(/\r?\n/).find((l) => l.trim()) ?? "";
  const head = stripAngles(first).replace(/\s+/g, " ").trim() || "Transfer news";
  if ([...head + SHORTS_SUFFIX].length <= YT_TITLE_MAX) return head + SHORTS_SUFFIX;
  const chars = [...head];
  if (chars.length <= YT_TITLE_MAX) return head;
  return chars.slice(0, YT_TITLE_MAX - 1).join("").trimEnd() + "…";
}

/** Hashtags of the caption without '#', unique, whole tags only, the comma-joined total at most 500 chars. */
export function ytTags(caption: string): string[] {
  const out: string[] = [];
  let total = 0;
  for (const m of caption.matchAll(/#([\p{L}\p{N}_]+)/gu)) {
    const t = m[1];
    if (out.some((o) => o.toLowerCase() === t.toLowerCase())) continue;
    const cost = [...t].length + (out.length ? 1 : 0);
    if (total + cost > YT_TAGS_MAX_CHARS) break;
    out.push(t);
    total += cost;
  }
  return out;
}

export function buildYoutubeMetadata(caption: string, privacy?: string): YtMetadata {
  return {
    snippet: {
      title: ytTitle(caption),
      description: truncateBytes(stripAngles(caption).trim(), YT_DESCRIPTION_MAX_BYTES),
      tags: ytTags(caption),
      categoryId: "17", // Sports
    },
    // Stylized illustrations, not realistic altered media: no synthetic-media disclosure (owner decision).
    status: { privacyStatus: ytPrivacy(privacy), selfDeclaredMadeForKids: false, containsSyntheticMedia: false },
  };
}

/** A clear message for the API errors that need a human: Google API errors (`error.errors[].reason`) and OAuth errors (`error`, `error_description`). */
export function ytErrorMessage(what: string, status: number, text: string): string {
  let body: any = {};
  try {
    body = text ? JSON.parse(text) : {};
  } catch {
    /* not JSON */
  }
  const oauth = typeof body?.error === "string" ? body.error : "";
  const reason = String(body?.error?.errors?.[0]?.reason ?? body?.error?.status ?? "");
  const message = String(body?.error?.message ?? body?.error_description ?? "");
  if (oauth === "invalid_grant") return `youtube ${what}: refresh token rejected (invalid_grant: revoked or expired). Re-run the YouTube auth and update TP_YT_REFRESH_TOKEN`;
  if (oauth === "invalid_client" || oauth === "unauthorized_client") return `youtube ${what}: OAuth client rejected (${oauth}). Check TP_YT_CLIENT_ID / TP_YT_CLIENT_SECRET`;
  if (reason === "quotaExceeded" || reason === "dailyLimitExceeded") return `youtube ${what}: API quota exceeded (quotaExceeded). Uploads cost 1600 units of the 10000 daily quota; it resets at midnight Pacific time`;
  if (reason === "uploadLimitExceeded") return `youtube ${what}: upload limit exceeded (uploadLimitExceeded). The channel has reached its daily upload limit, try again later`;
  // thumbnails.set answers "forbidden" (The authenticated user doesn't have permissions to upload and set custom video thumbnails) for a channel without phone verification; a missing scope is insufficientPermissions
  if (what === "thumbnail" && status === 403 && reason !== "insufficientPermissions") return `youtube thumbnail: forbidden (HTTP 403 ${reason || "forbidden"}). The channel cannot set custom thumbnails yet: phone-verify it at https://www.youtube.com/verify (can take up to 24 h to apply), then run the tp-yt-thumb workflow for the videos${message ? `: ${clip(message, 150)}` : ""}`;
  if (reason === "forbidden" || reason === "insufficientPermissions" || status === 403) return `youtube ${what}: forbidden (HTTP 403${reason ? ` ${reason}` : ""}). The token lacks the youtube.upload scope or the account may not upload to this channel${message ? `: ${clip(message, 150)}` : ""}`;
  if (status === 401) return `youtube ${what}: unauthorized (HTTP 401). The access token was refused, re-run the YouTube auth`;
  return `youtube ${what}: HTTP ${status}${reason ? ` ${reason}` : oauth ? ` ${oauth}` : ""}${message ? `: ${clip(message, 200)}` : text && !body?.error ? ` ${clip(text, 200)}` : ""}`;
}

class YtHttpError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

/** Retry (`step`) and error (`fail`) helpers shared by every request: a step is retried on a network error and on 5xx / 429, never on a 4xx that needs a human. */
function ytHttp(o: Pick<YtOptions, "log" | "sleep" | "attempts">) {
  const pause = o.sleep ?? wait;
  const attempts = o.attempts ?? 3;
  const step = async <T>(what: string, run: () => Promise<T>): Promise<T> => {
    for (let i = 1; ; i++) {
      try {
        return await run();
      } catch (err) {
        const retryable = !(err instanceof YtHttpError) || err.status >= 500 || err.status === 429;
        if (!retryable || i >= attempts) throw err;
        o.log.warn(`youtube ${what}: ${(err as Error).message}; retry ${i}/${attempts - 1}`);
        await pause(1000 * 2 ** (i - 1));
      }
    }
  };
  const fail = async (what: string, res: Response): Promise<never> => {
    const text = await res.text().catch(() => "");
    throw new YtHttpError(ytErrorMessage(what, res.status, text), res.status);
  };
  return { step, fail };
}

/** Refresh token -> access token. */
export async function ytAccessToken(o: Pick<YtOptions, "creds" | "fetch" | "log" | "sleep" | "attempts">): Promise<string> {
  if (!o.creds) throw new Error("youtube: TP_YT_CLIENT_ID / TP_YT_CLIENT_SECRET / TP_YT_REFRESH_TOKEN not set");
  const creds = o.creds;
  const f = o.fetch ?? fetch;
  const { step, fail } = ytHttp(o);
  return step("token", async () => {
    const res = await f(YT_TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: creds.clientId, client_secret: creds.clientSecret, refresh_token: creds.refreshToken, grant_type: "refresh_token" }),
      signal: AbortSignal.timeout(YT_TIMEOUT.api),
    });
    if (!res.ok) return fail("token", res);
    const t = String(((await res.json().catch(() => ({}))) as any)?.access_token ?? "");
    if (!t) throw new Error("youtube token: no access_token in the answer");
    return t;
  });
}

/** True once the video is fully processed (`status.uploadStatus` processed, or `processingDetails.processingStatus` succeeded); false when it failed or is still processing at the deadline. */
export async function ytWaitProcessed(videoId: string, accessToken: string, o: Pick<YtOptions, "log" | "fetch" | "sleep" | "attempts" | "processingWaitMs" | "processingPollMs">): Promise<boolean> {
  const f = o.fetch ?? fetch;
  const pause = o.sleep ?? wait;
  const { step, fail } = ytHttp(o);
  const poll = o.processingPollMs ?? 5000;
  const deadline = Date.now() + (o.processingWaitMs ?? 180_000);
  for (;;) {
    let state: "done" | "failed" | "processing";
    try {
      state = await step("processing check", async () => {
        const res = await f(`${YT_VIDEOS_URL}?part=status,processingDetails&id=${encodeURIComponent(videoId)}`, { headers: { Authorization: `Bearer ${accessToken}` }, signal: AbortSignal.timeout(YT_TIMEOUT.api) });
        if (!res.ok) return fail("processing check", res);
        const item = ((await res.json().catch(() => ({}))) as any)?.items?.[0];
        if (!item) throw new YtHttpError(`youtube processing check: video ${videoId} not found (wrong id, or not on the authorised channel)`, 404);
        if (item.status?.uploadStatus === "processed" || item.processingDetails?.processingStatus === "succeeded") return "done" as const;
        if (item.status?.uploadStatus === "failed" || item.status?.uploadStatus === "rejected" || item.processingDetails?.processingStatus === "failed") return "failed" as const;
        return "processing" as const;
      });
    } catch (err) {
      // cannot tell: go on to thumbnails.set, which reports its own error
      o.log.warn(`youtube: processing check failed (${(err as Error).message}); trying the thumbnail anyway`);
      return true;
    }
    if (state === "done") return true;
    if (state === "failed") return false;
    if (Date.now() + poll > deadline) return false;
    await pause(poll);
  }
}

/** The pack cover bytes: a local file, else downloaded. */
async function ytCoverBytes(o: Pick<YtOptions, "coverPath" | "coverUrl" | "fetch">): Promise<Uint8Array> {
  if (o.coverPath) return readFile(o.coverPath);
  if (!o.coverUrl) throw new Error("youtube thumbnail: no cover file or URL given");
  const f = o.fetch ?? fetch;
  const res = await f(o.coverUrl, { signal: AbortSignal.timeout(YT_TIMEOUT.download) });
  if (!res.ok) throw new Error(`youtube thumbnail: could not download the cover (HTTP ${res.status})`);
  return new Uint8Array(await res.arrayBuffer());
}

/**
 * Sets the closed-pack cover as the custom thumbnail of `videoId` (thumbnails.set, image/jpeg) once the video is processed. Throws when it fails;
 * `publishYoutubeShort` catches that: a thumbnail problem never fails the post.
 */
export async function setYoutubeThumbnail(videoId: string, accessToken: string, o: Pick<YtOptions, "log" | "fetch" | "sleep" | "attempts" | "coverPath" | "coverUrl" | "processingWaitMs" | "processingPollMs">): Promise<void> {
  const f = o.fetch ?? fetch;
  const { step, fail } = ytHttp(o);
  const image = await ytCoverBytes(o);
  if (!(await ytWaitProcessed(videoId, accessToken, o))) o.log.warn(`youtube: ${videoId} is not processed yet; sending the thumbnail anyway (it may not be applied)`);
  await step("thumbnail", async () => {
    const res = await f(`${YT_THUMB_URL}?uploadType=media&videoId=${encodeURIComponent(videoId)}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "image/jpeg" },
      body: new Blob([image as BlobPart], { type: "image/jpeg" }),
      signal: AbortSignal.timeout(YT_TIMEOUT.thumb),
    });
    if (!res.ok) return fail("thumbnail", res);
  });
  o.log.info(`youtube: pack thumbnail set on ${videoId} (${(image.length / 1024).toFixed(0)} KB)`);
}

/** Publishes one Short. Resolves with the video id and the shorts URL; throws on any failed step. */
export async function publishYoutubeShort(caption: string, o: YtOptions): Promise<YtResult> {
  const f = o.fetch ?? fetch;
  const pause = o.sleep ?? wait;
  const attempts = o.attempts ?? 3;
  const { log } = o;
  const meta = buildYoutubeMetadata(caption, o.privacy);
  if (o.dryRun) {
    log.info(`[dry-run] POST ${YT_TOKEN_URL} grant_type=refresh_token client_secret=*** refresh_token=***`);
    log.info(`[dry-run] POST ${YT_UPLOAD_URL} Authorization: Bearer *** title=${JSON.stringify(meta.snippet.title)} privacy=${meta.status.privacyStatus} tags=${meta.snippet.tags.length}`);
    log.info(`[dry-run] PUT <session URL> video/mp4 ${o.videoPath ?? o.videoUrl ?? "reel.mp4"}`);
    if (o.coverPath || o.coverUrl) log.info(`[dry-run] POST ${YT_THUMB_URL}?videoId=DRY_RUN Authorization: Bearer *** image/jpeg ${o.coverPath ?? o.coverUrl}`);
    return { id: "DRY_RUN", permalink: "https://youtube.com/shorts/DRY_RUN" };
  }
  if (!o.creds) throw new Error("youtube: TP_YT_CLIENT_ID / TP_YT_CLIENT_SECRET / TP_YT_REFRESH_TOKEN not set");

  const { step, fail } = ytHttp(o);

  // 1. access token
  const accessToken = await ytAccessToken(o);

  // the bytes
  let bytes: Uint8Array;
  if (o.videoPath) bytes = await readFile(o.videoPath);
  else if (o.videoUrl) {
    const res = await f(o.videoUrl, { signal: AbortSignal.timeout(YT_TIMEOUT.download) });
    if (!res.ok) throw new Error(`youtube: could not download the reel (HTTP ${res.status})`);
    bytes = new Uint8Array(await res.arrayBuffer());
  } else throw new Error("youtube: no video file or URL given");
  const total = bytes.length;
  const file = new Blob([bytes as BlobPart], { type: "video/mp4" });
  const auth = { Authorization: `Bearer ${accessToken}` };

  // 2. start the resumable session
  const session = await step("upload start", async () => {
    const res = await f(YT_UPLOAD_URL, {
      method: "POST",
      headers: { ...auth, "Content-Type": "application/json; charset=UTF-8", "X-Upload-Content-Length": String(total), "X-Upload-Content-Type": "video/mp4" },
      body: JSON.stringify(meta),
      signal: AbortSignal.timeout(YT_TIMEOUT.api),
    });
    if (!res.ok) return fail("upload start", res);
    const loc = res.headers.get("location");
    if (!loc) throw new Error("youtube upload start: no Location header in the answer");
    return loc;
  });
  log.info(`youtube: upload session started (${(total / 1048576).toFixed(1)} MB, privacy ${meta.status.privacyStatus})`);

  // 3. send the bytes; after a failure ask the session how much arrived and send the rest
  let offset = 0;
  let video: any;
  for (let i = 1; ; i++) {
    try {
      if (i > 1) {
        const q = await f(session, { method: "PUT", headers: { ...auth, "Content-Length": "0", "Content-Range": `bytes */${total}` }, signal: AbortSignal.timeout(YT_TIMEOUT.api) });
        if (q.status === 200 || q.status === 201) {
          video = await q.json().catch(() => ({}));
          break;
        }
        if (q.status !== 308) return await fail("upload resume", q);
        const m = /bytes=0-(\d+)/.exec(q.headers.get("range") ?? "");
        offset = m ? Number(m[1]) + 1 : 0;
      }
      const res = await f(session, {
        method: "PUT",
        headers: { ...auth, "Content-Type": "video/mp4", ...(offset > 0 ? { "Content-Range": `bytes ${offset}-${total - 1}/${total}` } : {}) },
        body: offset > 0 ? file.slice(offset) : file,
        signal: AbortSignal.timeout(uploadTimeoutMs(total - offset)),
      });
      if (!res.ok) return await fail("upload", res);
      video = await res.json().catch(() => ({}));
      break;
    } catch (err) {
      const retryable = !(err instanceof YtHttpError) || err.status >= 500 || err.status === 429;
      if (!retryable || i >= attempts) throw err;
      log.warn(`youtube upload: ${(err as Error).message}; retry ${i}/${attempts - 1}`);
      await pause(1000 * 2 ** (i - 1));
    }
  }
  const id = String(video?.id ?? "");
  if (!id) throw new Error("youtube upload: no video id in the answer");
  const permalink = `https://youtube.com/shorts/${id}`;
  log.info(`youtube: published ${id} ${permalink} (privacy ${video?.status?.privacyStatus ?? meta.status.privacyStatus})`);
  if (!o.coverPath && !o.coverUrl) return { id, permalink };
  // 4-5. the closed pack as the preview thumbnail; never fatal
  try {
    await setYoutubeThumbnail(id, accessToken, o);
    return { id, permalink, thumbnailSet: true };
  } catch (err) {
    const thumbnailError = (err as Error).message;
    log.warn(`youtube: pack thumbnail NOT set on ${id} (the Short is published, its preview may show the revealed card): ${thumbnailError}`);
    return { id, permalink, thumbnailSet: false, thumbnailError };
  }
}
