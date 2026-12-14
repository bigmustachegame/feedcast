// Facebook Page Reels for @transferpacks (Graph API v27.0, a Page access token that does not expire). Hosted-file upload: Facebook pulls the
// mp4 from the CDN URL itself (the `file_url` header), so no bytes are streamed from here. Four steps, then the permalink:
//   1. POST /{page}/video_reels   upload_phase=start                    -> video_id, upload_url
//   2. POST rupload.facebook.com/video-upload/v27.0/{video_id}          headers Authorization: OAuth <token>, file_url: <mp4 URL>
//   3. GET  /{video_id}?fields=status                                   until uploading_phase is complete (processing starts at finish)
//   4. POST /{page}/video_reels   upload_phase=finish, video_state=PUBLISHED, description=<caption>
//   5. GET  /{video_id}?fields=permalink_url
// Nothing here touches the swapsfootball code paths. The caller isolates failures: a Facebook error never affects Instagram or Threads.

import type { Logger } from "../publish/http.js";

export const FB_GRAPH = "https://graph.facebook.com/v27.0";
export const FB_RUPLOAD = "https://rupload.facebook.com/video-upload/v27.0";

export interface FbCreds {
  pageId: string;
  token: string;
}

export interface FbResult {
  id?: string;
  permalink?: string;
  error?: string;
}

export interface FbOptions {
  dryRun: boolean;
  log: Logger;
  creds: FbCreds | null;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  /** Poll interval and number of polls while Facebook fetches and processes the video (default 5 s x 120). */
  pollMs?: number;
  maxPolls?: number;
}

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const clip = (s: string, n = 300) => (s.length > n ? `${s.slice(0, n)}...` : s);

export function fbCredsFromEnv(env: NodeJS.ProcessEnv = process.env): FbCreds | null {
  const pageId = (env.TP_FB_PAGE_ID ?? "").trim();
  const token = (env.TP_FB_PAGE_TOKEN ?? "").trim();
  return pageId && token ? { pageId, token } : null;
}

async function json(res: Response, what: string): Promise<any> {
  const text = await res.text();
  let body: any = {};
  try {
    body = text ? JSON.parse(text) : {};
  } catch {
    /* not JSON */
  }
  if (!res.ok || body?.error) {
    const e = body?.error;
    throw new Error(`facebook ${what}: HTTP ${res.status}${e ? ` code ${e.code}${e.error_subcode ? "/" + e.error_subcode : ""}: ${clip(String(e.message ?? ""))}` : ` ${clip(text)}`}`);
  }
  return body;
}

/** Publishes one Reel to the Page. Resolves with the video id and permalink; throws on any failed step (the permalink alone is best effort). */
export async function publishFacebookReel(videoUrl: string, caption: string, o: FbOptions): Promise<FbResult> {
  const f = o.fetch ?? fetch;
  const pause = o.sleep ?? wait;
  const { log } = o;
  if (o.dryRun) {
    const page = o.creds?.pageId ?? "FB_PAGE_ID";
    log.info(`[dry-run] POST ${FB_GRAPH}/${page}/video_reels upload_phase=start`);
    log.info(`[dry-run] POST ${FB_RUPLOAD}/<video_id> Authorization: OAuth *** file_url: ${videoUrl}`);
    log.info(`[dry-run] GET  ${FB_GRAPH}/<video_id>?fields=status (until uploading_phase is complete)`);
    log.info(`[dry-run] POST ${FB_GRAPH}/${page}/video_reels upload_phase=finish video_state=PUBLISHED description=${JSON.stringify(clip(caption, 80))}`);
    log.info(`[dry-run] GET  ${FB_GRAPH}/<video_id>?fields=permalink_url`);
    return { id: "DRY_RUN", permalink: "https://www.facebook.com/reel/DRY_RUN" };
  }
  if (!o.creds) throw new Error("facebook: TP_FB_PAGE_ID / TP_FB_PAGE_TOKEN not set");
  const { pageId, token } = o.creds;
  const form = (params: Record<string, string>) => new URLSearchParams({ ...params, access_token: token });

  // 1. start
  const start = await json(await f(`${FB_GRAPH}/${pageId}/video_reels`, { method: "POST", body: form({ upload_phase: "start" }) }), "start");
  const videoId = String(start.video_id ?? "");
  if (!videoId) throw new Error("facebook start: no video_id in the answer");
  const uploadUrl = String(start.upload_url || `${FB_RUPLOAD}/${videoId}`);
  log.info(`facebook: reel ${videoId} started`);

  // 2. hosted-file upload: Facebook fetches file_url itself
  await json(await f(uploadUrl, { method: "POST", headers: { Authorization: `OAuth ${token}`, file_url: videoUrl } }), "upload");

  // 3. wait until Facebook has fetched the file (uploading_phase complete). Processing does NOT start before the finish call for Reels, so
  //    waiting for processing_phase here never ends (live run: 60 polls, then "not ready"). Meta: call finish once the upload is complete.
  const maxPolls = o.maxPolls ?? 120;
  const pollMs = o.pollMs ?? 5000;
  let uploaded = false;
  let last: unknown = null;
  for (let i = 0; i < maxPolls && !uploaded; i++) {
    const st = (await json(await f(`${FB_GRAPH}/${videoId}?${new URLSearchParams({ fields: "status", access_token: token })}`), "status")).status ?? {};
    last = st;
    const up = st.uploading_phase?.status;
    const pr = st.processing_phase?.status;
    if (up === "error" || pr === "error") throw new Error(`facebook ${up === "error" ? "upload" : "processing"} failed: ${clip(JSON.stringify(up === "error" ? st.uploading_phase : st.processing_phase))}`);
    uploaded = up === "complete";
    if (!uploaded) await pause(pollMs);
  }
  if (!uploaded) {
    const payload = clip(JSON.stringify(last), 600);
    log.warn(`facebook: last status payload for ${videoId}: ${payload}`);
    throw new Error(`facebook: video ${videoId} upload not complete after ${maxPolls} polls (last status: ${payload})`);
  }
  log.info(`facebook: reel ${videoId} upload complete, finishing`);

  // 4. publish
  await json(await f(`${FB_GRAPH}/${pageId}/video_reels`, { method: "POST", body: form({ upload_phase: "finish", video_id: videoId, video_state: "PUBLISHED", description: caption }) }), "finish");

  // 5. permalink (best effort: the reel is live either way)
  let permalink: string | undefined;
  try {
    const p = String((await json(await f(`${FB_GRAPH}/${videoId}?${new URLSearchParams({ fields: "permalink_url", access_token: token })}`), "permalink")).permalink_url ?? "");
    if (p) permalink = p.startsWith("/") ? `https://www.facebook.com${p}` : p;
  } catch (err) {
    log.warn(`facebook: reel is published, permalink not available: ${(err as Error).message}`);
  }
  log.info(`facebook: published ${videoId} ${permalink ?? ""}`);
  return { id: videoId, permalink };
}
