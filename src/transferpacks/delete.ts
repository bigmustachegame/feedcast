// Removes a published @transferpacks post from every platform (the tp-delete.yml dispatch runs scripts/tp-delete.ts). One platform failing never stops the others.
// Each platform is asked to delete, then asked for the object again: "deleted" is only reported when the object is really gone.
//   Instagram  DELETE {host}/{version}/{media-id}   NOT supported by the Instagram API (media cannot be deleted through it): expected to fail, delete it in the app.
//   Threads    DELETE graph.threads.net/v1.0/{threads-media-id}   needs the threads_delete scope of the token
//   Facebook   DELETE graph.facebook.com/v27.0/{video-id}         Page token
//   YouTube    DELETE youtube/v3/videos?id=   needs the `youtube` or `youtube.force-ssl` scope (ours has youtube.upload + youtube.readonly: expected 403)
// Tokens are never logged: only the error message of the platform is.

import type { Logger } from "../publish/http.js";
import { FB_GRAPH, type FbCreds } from "./facebook.js";
import type { PostRecord } from "./types.js";
import { YT_TIMEOUT, YT_VIDEOS_URL, ytAccessToken, type YtCreds } from "./youtube.js";

export type DeletePlatform = "instagram" | "threads" | "facebook" | "youtube";
/** deleted = verified gone; failed = still there or the call failed; skipped = nothing was published there. */
export type DeleteStatus = "deleted" | "failed" | "skipped";

export interface DeleteResult {
  platform: DeletePlatform;
  id?: string;
  status: DeleteStatus;
  detail: string;
}

export interface DeleteCreds {
  /** Graph host incl. version, e.g. https://graph.instagram.com/v27.0 */
  ig?: { base: string; token: string };
  threads?: { base: string; token: string };
  fb?: FbCreds;
  yt?: YtCreds;
}

export interface DeleteOptions {
  log: Logger;
  fetch?: typeof fetch;
}

const clip = (s: string, n = 240) => (s.length > n ? `${s.slice(0, n)}...` : s);
const TIMEOUT = YT_TIMEOUT.api;

interface Reply {
  status: number;
  body: any;
  text: string;
}

async function call(f: typeof fetch, method: "GET" | "DELETE", url: string, headers: Record<string, string> = {}): Promise<Reply> {
  const res = await f(url, { method, headers, signal: AbortSignal.timeout(TIMEOUT) });
  const text = await res.text();
  let body: any = {};
  try {
    body = text ? JSON.parse(text) : {};
  } catch {
    /* not JSON */
  }
  return { status: res.status, body, text };
}

/** A short, secret-free description of a failed reply. */
function describe(r: Reply): string {
  const e = r.body?.error;
  if (e && typeof e === "object") return clip(`HTTP ${r.status} code ${e.code ?? e.status ?? "?"}${e.error_subcode ? "/" + e.error_subcode : ""}${e.errors?.[0]?.reason ? " " + e.errors[0].reason : ""}: ${String(e.message ?? "")}`);
  return clip(`HTTP ${r.status} ${r.text}`);
}

/** A Graph GET of a deleted object: 404, or code 100 ("Object does not exist" / "Unsupported get request", subcode 33). */
const graphGone = (r: Reply): boolean => r.status === 404 || (r.status === 400 && r.body?.error?.code === 100) || r.body?.error?.code === 803;

async function graphDelete(platform: DeletePlatform, id: string, base: string, token: string, o: Required<DeleteOptions>): Promise<DeleteResult> {
  const q = `access_token=${encodeURIComponent(token)}`;
  let del: Reply | undefined;
  try {
    del = await call(o.fetch, "DELETE", `${base}/${encodeURIComponent(id)}?${q}`);
  } catch (err) {
    o.log.warn(`${platform}: DELETE request failed: ${(err as Error).message}`);
  }
  const delNote = del ? (del.status < 300 && !del.body?.error ? `DELETE HTTP ${del.status} ${clip(del.text, 80)}` : `DELETE ${describe(del)}`) : "DELETE request failed";
  try {
    const chk = await call(o.fetch, "GET", `${base}/${encodeURIComponent(id)}?fields=id&${q}`);
    if (graphGone(chk)) return { platform, id, status: "deleted", detail: `${delNote}; GET now ${describe(chk)}` };
    return { platform, id, status: "failed", detail: `${delNote}; object still readable (GET HTTP ${chk.status})` };
  } catch (err) {
    return { platform, id, status: "failed", detail: `${delNote}; verify failed: ${(err as Error).message}` };
  }
}

async function youtubeDelete(id: string, creds: YtCreds, o: Required<DeleteOptions>): Promise<DeleteResult> {
  let token: string;
  try {
    token = await ytAccessToken({ creds, log: o.log, fetch: o.fetch });
  } catch (err) {
    return { platform: "youtube", id, status: "failed", detail: `token: ${(err as Error).message}` };
  }
  const auth = { Authorization: `Bearer ${token}` };
  let delNote = "DELETE request failed";
  try {
    const del = await call(o.fetch, "DELETE", `${YT_VIDEOS_URL}?id=${encodeURIComponent(id)}`, auth);
    delNote = del.status < 300 ? `DELETE HTTP ${del.status}` : `DELETE ${describe(del)}`;
  } catch (err) {
    o.log.warn(`youtube: DELETE request failed: ${(err as Error).message}`);
  }
  try {
    const chk = await call(o.fetch, "GET", `${YT_VIDEOS_URL}?part=id&id=${encodeURIComponent(id)}`, auth);
    if (chk.status === 200 && Array.isArray(chk.body?.items) && chk.body.items.length === 0) return { platform: "youtube", id, status: "deleted", detail: `${delNote}; videos.list is empty` };
    return { platform: "youtube", id, status: "failed", detail: `${delNote}; video still listed (HTTP ${chk.status})` };
  } catch (err) {
    return { platform: "youtube", id, status: "failed", detail: `${delNote}; verify failed: ${(err as Error).message}` };
  }
}

/** Deletes the post's media on every platform it was published to. Never throws; one result per platform. */
export async function deletePost(rec: Pick<PostRecord, "mediaId" | "threads" | "fb" | "yt">, creds: DeleteCreds, opts: DeleteOptions): Promise<DeleteResult[]> {
  const o = { log: opts.log, fetch: opts.fetch ?? fetch };
  const skip = (platform: DeletePlatform, detail: string): DeleteResult => ({ platform, status: "skipped", detail });
  const out: DeleteResult[] = [];

  if (!rec.mediaId) out.push(skip("instagram", "no media id in the record"));
  else if (!creds.ig) out.push(skip("instagram", "no credentials"));
  else out.push(await graphDelete("instagram", rec.mediaId, creds.ig.base, creds.ig.token, o));

  if (!rec.threads?.id) out.push(skip("threads", rec.threads?.error ? "never published (error recorded)" : "no Threads id in the record"));
  else if (!creds.threads) out.push(skip("threads", "no credentials"));
  else out.push(await graphDelete("threads", rec.threads.id, creds.threads.base, creds.threads.token, o));

  if (!rec.fb?.id) out.push(skip("facebook", rec.fb?.error ? "never published (error recorded)" : "no Facebook id in the record"));
  else if (!creds.fb) out.push(skip("facebook", "no credentials"));
  else out.push(await graphDelete("facebook", rec.fb.id, FB_GRAPH, creds.fb.token, o));

  if (!rec.yt?.id) out.push(skip("youtube", rec.yt?.error ? "never published (error recorded)" : "no YouTube id in the record"));
  else if (!creds.yt) out.push(skip("youtube", "no credentials"));
  else out.push(await youtubeDelete(rec.yt.id, creds.yt, o));

  for (const r of out) o.log[r.status === "failed" ? "warn" : "info"](`${r.platform}${r.id ? " " + r.id : ""}: ${r.status.toUpperCase()} (${r.detail})`);
  return out;
}
