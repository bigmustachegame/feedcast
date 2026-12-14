// YouTube Shorts for @transferpacks (YouTube Data API v3, OAuth refresh token of an installed/Desktop client; scopes youtube.upload + youtube.readonly).
// The 9-15 s 1080x1920 reel is a Short by its shape, no extra flag. Resumable upload, plain fetch, no SDK:
//   1. POST oauth2.googleapis.com/token   grant_type=refresh_token                        -> access_token
//   2. POST upload/youtube/v3/videos?uploadType=resumable&part=snippet,status  (JSON metadata) -> Location header = session URL
//   3. PUT  <session URL>                 the mp4 bytes (an interrupted PUT is resumed from the offset the session reports) -> video resource {id}
// No custom thumbnail: Shorts ignore it and it needs another scope. Tokens, the client secret, the Authorization header, the session URL and
// request bodies are never logged. The caller isolates failures: a YouTube error never affects Instagram, Threads or Facebook.
// Note: videos uploaded through the API by a project that has not passed the YouTube API audit are forced private, whatever TP_YT_PRIVACY says.

import { readFile } from "node:fs/promises";
import type { Logger } from "../publish/http.js";

export const YT_TOKEN_URL = "https://oauth2.googleapis.com/token";
export const YT_UPLOAD_URL = "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status";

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
}

/** Every request has a deadline: a hung connection must not hold the whole run (and with it the state push) until the job timeout. */
export const YT_TIMEOUT = { api: 30_000, download: 120_000, uploadMin: 120_000, uploadMax: 900_000 };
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
    // The cards are AI-illustrated: declared as synthetic media.
    status: { privacyStatus: ytPrivacy(privacy), selfDeclaredMadeForKids: false, containsSyntheticMedia: true },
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
  if (reason === "forbidden" || reason === "insufficientPermissions" || status === 403) return `youtube ${what}: forbidden (HTTP 403${reason ? ` ${reason}` : ""}). The token lacks the youtube.upload scope or the account may not upload to this channel${message ? `: ${clip(message, 150)}` : ""}`;
  if (status === 401) return `youtube ${what}: unauthorized (HTTP 401). The access token was refused, re-run the YouTube auth`;
  return `youtube ${what}: HTTP ${status}${reason ? ` ${reason}` : oauth ? ` ${oauth}` : ""}${message ? `: ${clip(message, 200)}` : text && !body?.error ? ` ${clip(text, 200)}` : ""}`;
}

class YtHttpError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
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
    return { id: "DRY_RUN", permalink: "https://youtube.com/shorts/DRY_RUN" };
  }
  if (!o.creds) throw new Error("youtube: TP_YT_CLIENT_ID / TP_YT_CLIENT_SECRET / TP_YT_REFRESH_TOKEN not set");

  /** A step is retried on a network error and on 5xx / 429, never on a 4xx that needs a human. */
  const step = async <T>(what: string, run: () => Promise<T>): Promise<T> => {
    for (let i = 1; ; i++) {
      try {
        return await run();
      } catch (err) {
        const retryable = !(err instanceof YtHttpError) || err.status >= 500 || err.status === 429;
        if (!retryable || i >= attempts) throw err;
        log.warn(`youtube ${what}: ${(err as Error).message}; retry ${i}/${attempts - 1}`);
        await pause(1000 * 2 ** (i - 1));
      }
    }
  };
  const fail = async (what: string, res: Response): Promise<never> => {
    const text = await res.text().catch(() => "");
    throw new YtHttpError(ytErrorMessage(what, res.status, text), res.status);
  };

  // 1. access token
  const accessToken = await step("token", async () => {
    const res = await f(YT_TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: o.creds!.clientId, client_secret: o.creds!.clientSecret, refresh_token: o.creds!.refreshToken, grant_type: "refresh_token" }),
      signal: AbortSignal.timeout(YT_TIMEOUT.api),
    });
    if (!res.ok) return fail("token", res);
    const t = String(((await res.json().catch(() => ({}))) as any)?.access_token ?? "");
    if (!t) throw new Error("youtube token: no access_token in the answer");
    return t;
  });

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
  return { id, permalink };
}
