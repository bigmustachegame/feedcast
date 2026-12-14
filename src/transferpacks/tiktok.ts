// TikTok for @transferpack (Content Posting API, Direct Post with FILE_UPLOAD; Login Kit OAuth, scopes user.info.basic + video.upload + video.publish).
// Plain fetch, no SDK:
//   1. POST open.tiktokapis.com/v2/oauth/token/                     grant_type=refresh_token -> access_token (+ a refresh_token, same or rotated)
//   2. POST /v2/post/publish/creator_info/query/                    -> privacy_level_options of the account
//   3. POST /v2/post/publish/video/init/                            source_info FILE_UPLOAD + post_info -> publish_id, upload_url
//   4. PUT  <upload_url>                                            the mp4 in chunks (Content-Range / video/mp4); 206 = more expected, 201 = last chunk stored
//   5. POST /v2/post/publish/status/fetch/                          until PUBLISH_COMPLETE or FAILED
// A client that has not passed the TikTok audit can only post with privacy SELF_ONLY: the level is always taken from creator_info (TP_TT_PRIVACY when the
// account offers it, else SELF_ONLY, else the first option). The refresh token lives 365 days; the refresh answer may carry a new one, which is then written
// to the GitHub secret TP_TT_REFRESH_TOKEN (needs TP_SECRETS_TOKEN, a PAT with secrets write; without it a warning says to rotate it by hand).
// Tokens, the client secret, the Authorization header, the upload URL and request bodies are never logged. The caller isolates failures: a TikTok error never
// affects Instagram, Threads, Facebook or YouTube.

import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import type { Logger } from "../publish/http.js";
import { uploadTimeoutMs } from "./youtube.js";

export const TT_TOKEN_URL = "https://open.tiktokapis.com/v2/oauth/token/";
export const TT_USER_URL = "https://open.tiktokapis.com/v2/user/info/";
export const TT_CREATOR_URL = "https://open.tiktokapis.com/v2/post/publish/creator_info/query/";
export const TT_INIT_URL = "https://open.tiktokapis.com/v2/post/publish/video/init/";
export const TT_STATUS_URL = "https://open.tiktokapis.com/v2/post/publish/status/fetch/";

export const TT_TITLE_MAX = 2200;
export const TT_MB = 1024 * 1024;
/** One request when the file is at most this big, else 10 MB chunks (the last one takes the remainder, TikTok accepts up to 128 MB for it). */
export const TT_SINGLE_MAX = 64 * TT_MB;
export const TT_CHUNK = 10 * TT_MB;
/** The closed pack is on screen at the start of the reel. */
export const TT_COVER_MS = 1000;
export const TT_SECRET_NAME = "TP_TT_REFRESH_TOKEN";
export const TT_DEFAULT_REPO = "bigmustachegame/feedcast";

export interface TtCreds {
  clientKey: string;
  clientSecret: string;
  refreshToken: string;
}

export interface TtTokens {
  accessToken: string;
  /** The refresh token the answer carries (the same one or a rotated one). */
  refreshToken: string;
  /** Seconds until the access token / the refresh token expire. */
  expiresIn?: number;
  refreshExpiresIn?: number;
  openId?: string;
  scope?: string;
}

export interface TtResult {
  /** Public post id; TikTok only reports it for a public post, so it is often absent (SELF_ONLY). */
  id?: string;
  publishId?: string;
  permalink?: string;
  privacy?: string;
  error?: string;
}

export interface TtOptions {
  dryRun: boolean;
  log: Logger;
  creds: TtCreds | null;
  /** The mp4 bytes (a local file, else downloaded from `videoUrl`). */
  videoPath?: string;
  videoUrl?: string;
  /** Wanted privacy level (TP_TT_PRIVACY); used only when creator_info offers it. */
  privacy?: string;
  coverTimestampMs?: number;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  /** Attempts per step on a network error or a 5xx/429 (default 3). */
  attempts?: number;
  /** How long to wait for PUBLISH_COMPLETE (default 5 minutes) and the poll interval (default 5 s). */
  statusWaitMs?: number;
  statusPollMs?: number;
  /** Writes a rotated refresh token away (default: the GitHub secret, with TP_SECRETS_TOKEN). Returns false when it cannot. */
  persistRefreshToken?: (token: string) => Promise<boolean>;
}

export const TT_TIMEOUT = { api: 30_000, download: 120_000 };
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const clip = (s: string, n = 300) => (s.length > n ? `${s.slice(0, n)}...` : s);

export function ttCredsFromEnv(env: NodeJS.ProcessEnv = process.env): TtCreds | null {
  const clientKey = (env.TP_TT_CLIENT_KEY ?? "").trim();
  const clientSecret = (env.TP_TT_CLIENT_SECRET ?? "").trim();
  const refreshToken = (env.TP_TT_REFRESH_TOKEN ?? "").trim();
  return clientKey && clientSecret && refreshToken ? { clientKey, clientSecret, refreshToken } : null;
}

/** The post title (TikTok shows it as the caption): at most 2200 characters, cut on a character boundary. */
export function ttTitle(caption: string): string {
  const t = caption.trim();
  const chars = [...t];
  return chars.length <= TT_TITLE_MAX ? t : chars.slice(0, TT_TITLE_MAX).join("").trimEnd();
}

/** TP_TT_PRIVACY if the account offers it, else SELF_ONLY if offered, else the first option. Undefined when there is no option at all. */
export function ttChoosePrivacy(options: string[], wanted?: string): string | undefined {
  const w = (wanted ?? "").trim().toUpperCase();
  if (w && options.includes(w)) return w;
  if (options.includes("SELF_ONLY")) return "SELF_ONLY";
  return options[0];
}

/** Chunk layout of the upload: one chunk up to 64 MB, else 10 MB chunks with the remainder merged into the last one. */
export function ttChunkPlan(size: number): { chunkSize: number; total: number } {
  if (size <= TT_SINGLE_MAX) return { chunkSize: size, total: 1 };
  return { chunkSize: TT_CHUNK, total: Math.floor(size / TT_CHUNK) };
}

/** A clear message for the errors that need a human. TikTok answers `{error:{code,message,log_id}}` (code "ok" = fine) and, for OAuth, `{error:"invalid_grant",error_description}`. */
export function ttErrorMessage(what: string, status: number, text: string): string {
  let body: any = {};
  try {
    body = text ? JSON.parse(text) : {};
  } catch {
    /* not JSON */
  }
  const oauth = typeof body?.error === "string" ? body.error : "";
  const code = String(typeof body?.error === "object" && body.error ? (body.error.code ?? "") : oauth);
  const message = String(body?.error?.message ?? body?.error_description ?? "");
  if (oauth === "invalid_grant") return `tiktok ${what}: refresh token rejected (invalid_grant: revoked, expired or already rotated). Re-run scripts/tp-tiktok-auth.ts and update TP_TT_REFRESH_TOKEN`;
  if (oauth === "invalid_client" || oauth === "unauthorized_client") return `tiktok ${what}: client rejected (${oauth}). Check TP_TT_CLIENT_KEY / TP_TT_CLIENT_SECRET (sandbox and production keys differ)`;
  if (code === "access_token_invalid") return `tiktok ${what}: access token invalid (access_token_invalid). Re-run scripts/tp-tiktok-auth.ts`;
  if (code === "scope_not_authorized") return `tiktok ${what}: scope not authorized (scope_not_authorized). The user did not grant video.upload / video.publish, re-run scripts/tp-tiktok-auth.ts`;
  if (code === "unaudited_client_can_only_post_to_private_accounts") return `tiktok ${what}: the app is not audited, so it can only post to a private account (unaudited_client_can_only_post_to_private_accounts)`;
  if (code === "rate_limit_exceeded" || code === "spam_risk_too_many_posts") return `tiktok ${what}: ${code}. The account reached its daily posting limit, try again later`;
  if (code === "spam_risk_user_banned_from_posting") return `tiktok ${what}: spam_risk_user_banned_from_posting. The account is banned from posting`;
  return `tiktok ${what}: HTTP ${status}${code && code !== "ok" ? ` ${code}` : ""}${message ? `: ${clip(message, 200)}` : text && !code ? ` ${clip(text, 200)}` : ""}`;
}

class TtHttpError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

/** Retry (`step`) and error (`fail`) helpers shared by every request: a step is retried on a network error and on 5xx / 429, never on a 4xx that needs a human. */
function ttHttp(o: Pick<TtOptions, "log" | "sleep" | "attempts">) {
  const pause = o.sleep ?? wait;
  const attempts = o.attempts ?? 3;
  const step = async <T>(what: string, run: () => Promise<T>): Promise<T> => {
    for (let i = 1; ; i++) {
      try {
        return await run();
      } catch (err) {
        const retryable = !(err instanceof TtHttpError) || err.status >= 500 || err.status === 429;
        if (!retryable || i >= attempts) throw err;
        o.log.warn(`tiktok ${what}: ${(err as Error).message}; retry ${i}/${attempts - 1}`);
        await pause(1000 * 2 ** (i - 1));
      }
    }
  };
  const fail = async (what: string, res: Response): Promise<never> => {
    const text = await res.text().catch(() => "");
    throw new TtHttpError(ttErrorMessage(what, res.status, text), res.status);
  };
  /** POST/GET that returns the parsed JSON; HTTP errors and `error.code` other than "ok" (TikTok sends those with HTTP 200 too) fail. */
  const json = async (what: string, f: typeof fetch, url: string, init: RequestInit): Promise<any> => {
    const res = await f(url, { ...init, signal: AbortSignal.timeout(TT_TIMEOUT.api) });
    const text = await res.text().catch(() => "");
    let body: any = {};
    try {
      body = text ? JSON.parse(text) : {};
    } catch {
      /* not JSON */
    }
    const code = typeof body?.error === "object" && body.error ? String(body.error.code ?? "ok") : typeof body?.error === "string" ? body.error : "ok";
    if (!res.ok || code !== "ok") throw new TtHttpError(ttErrorMessage(what, res.status, text), res.status);
    return body;
  };
  return { step, fail, json };
}

function tokenInit(p: Record<string, string>): RequestInit {
  return { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", "Cache-Control": "no-cache" }, body: new URLSearchParams(p) };
}

function parseTokens(body: any, what: string): TtTokens {
  const accessToken = String(body?.access_token ?? "");
  if (!accessToken) throw new Error(`tiktok ${what}: no access_token in the answer`);
  return {
    accessToken,
    refreshToken: String(body?.refresh_token ?? ""),
    expiresIn: typeof body?.expires_in === "number" ? body.expires_in : undefined,
    refreshExpiresIn: typeof body?.refresh_expires_in === "number" ? body.refresh_expires_in : undefined,
    openId: body?.open_id ? String(body.open_id) : undefined,
    scope: body?.scope ? String(body.scope) : undefined,
  };
}

/** Refresh token -> access token (the answer may also hold a new refresh token). */
export async function ttRefreshToken(o: Pick<TtOptions, "creds" | "fetch" | "log" | "sleep" | "attempts">): Promise<TtTokens> {
  if (!o.creds) throw new Error("tiktok: TP_TT_CLIENT_KEY / TP_TT_CLIENT_SECRET / TP_TT_REFRESH_TOKEN not set");
  const c = o.creds;
  const { step, json } = ttHttp(o);
  return step("token", async () => parseTokens(await json("token", o.fetch ?? fetch, TT_TOKEN_URL, tokenInit({ client_key: c.clientKey, client_secret: c.clientSecret, grant_type: "refresh_token", refresh_token: c.refreshToken })), "token"));
}

/** Authorization code -> tokens (the one-time login; used by scripts/tp-tiktok-auth.ts). */
export async function ttExchangeCode(o: { clientKey: string; clientSecret: string; code: string; redirectUri: string; fetch?: typeof fetch; log: Logger }): Promise<TtTokens> {
  const { json } = ttHttp({ log: o.log });
  const body = await json("code exchange", o.fetch ?? fetch, TT_TOKEN_URL, tokenInit({ client_key: o.clientKey, client_secret: o.clientSecret, code: o.code, grant_type: "authorization_code", redirect_uri: o.redirectUri }));
  return parseTokens(body, "code exchange");
}

export interface TtUser {
  openId?: string;
  displayName?: string;
  username?: string;
}

/** The connected account. `username` needs the user.info.profile scope, which the app does not request: when TikTok refuses it the call is repeated without it. */
export async function ttUserInfo(accessToken: string, o: { fetch?: typeof fetch; log: Logger }): Promise<TtUser> {
  const { json } = ttHttp({ log: o.log });
  const f = o.fetch ?? fetch;
  const get = (fields: string) => json("user info", f, `${TT_USER_URL}?fields=${fields}`, { headers: { Authorization: `Bearer ${accessToken}` } });
  let body: any;
  try {
    body = await get("open_id,display_name,username");
  } catch (err) {
    if (!/scope_not_authorized/.test((err as Error).message)) throw err;
    body = await get("open_id,display_name");
  }
  const u = body?.data?.user ?? {};
  return { openId: u.open_id, displayName: u.display_name, username: u.username };
}

/** Writes a GitHub Actions secret with `gh secret set` (the value goes through stdin, never the command line or a log). `token` becomes GH_TOKEN; without it the environment's is used. */
export function setGithubSecret(name: string, value: string, o: { repo?: string; token?: string } = {}): Promise<boolean> {
  const repo = o.repo || process.env.GITHUB_REPOSITORY || TT_DEFAULT_REPO;
  return new Promise((resolve) => {
    const env = { ...process.env, ...(o.token ? { GH_TOKEN: o.token } : {}) };
    const child = spawn("gh", ["secret", "set", name, "-R", repo], { env, stdio: ["pipe", "ignore", "ignore"] });
    child.on("error", () => resolve(false));
    child.on("close", (code) => resolve(code === 0));
    child.stdin.on("error", () => resolve(false));
    child.stdin.end(value);
  });
}

/** Default way to keep a rotated refresh token: the GitHub secret, using TP_SECRETS_TOKEN. */
export function defaultPersistRefreshToken(log: Logger, env: NodeJS.ProcessEnv = process.env): (token: string) => Promise<boolean> {
  return async (token) => {
    const secretsToken = (env.TP_SECRETS_TOKEN ?? "").trim();
    if (!secretsToken) {
      log.warn(`tiktok: TikTok issued a NEW refresh token but TP_SECRETS_TOKEN is not set, so the secret ${TT_SECRET_NAME} was not updated. Rotate it manually (re-run scripts/tp-tiktok-auth.ts) before the old one expires (refresh tokens live 365 days)`);
      return false;
    }
    const ok = await setGithubSecret(TT_SECRET_NAME, token, { token: secretsToken, repo: env.GITHUB_REPOSITORY });
    if (ok) log.info(`tiktok: refresh token rotated, secret ${TT_SECRET_NAME} updated`);
    else log.warn(`tiktok: could not update the secret ${TT_SECRET_NAME} with the new refresh token (gh failed; check TP_SECRETS_TOKEN has secrets write). Rotate it manually (re-run scripts/tp-tiktok-auth.ts)`);
    return ok;
  };
}

async function videoBytes(o: Pick<TtOptions, "videoPath" | "videoUrl" | "fetch">): Promise<Uint8Array> {
  if (o.videoPath) return readFile(o.videoPath);
  if (!o.videoUrl) throw new Error("tiktok: no video file or URL given");
  const res = await (o.fetch ?? fetch)(o.videoUrl, { signal: AbortSignal.timeout(TT_TIMEOUT.download) });
  if (!res.ok) throw new Error(`tiktok: could not download the reel (HTTP ${res.status})`);
  return new Uint8Array(await res.arrayBuffer());
}

/** Publishes one video. Resolves with the publish id (and the post id when TikTok reports it); throws on any failed step. */
export async function publishTiktokVideo(caption: string, o: TtOptions): Promise<TtResult> {
  const f = o.fetch ?? fetch;
  const pause = o.sleep ?? wait;
  const { log } = o;
  const title = ttTitle(caption);
  const coverMs = o.coverTimestampMs ?? TT_COVER_MS;
  if (o.dryRun) {
    log.info(`[dry-run] POST ${TT_TOKEN_URL} grant_type=refresh_token client_secret=*** refresh_token=***`);
    log.info(`[dry-run] POST ${TT_CREATOR_URL} Authorization: Bearer ***`);
    log.info(`[dry-run] POST ${TT_INIT_URL} Authorization: Bearer *** source=FILE_UPLOAD title=${JSON.stringify(title.slice(0, 60))} privacy=${o.privacy || "SELF_ONLY"} cover=${coverMs}ms`);
    log.info(`[dry-run] PUT <upload_url> video/mp4 ${o.videoPath ?? o.videoUrl ?? "reel.mp4"}`);
    log.info(`[dry-run] POST ${TT_STATUS_URL} until PUBLISH_COMPLETE`);
    return { id: "DRY_RUN", publishId: "DRY_RUN", privacy: o.privacy || "SELF_ONLY" };
  }
  if (!o.creds) throw new Error("tiktok: TP_TT_CLIENT_KEY / TP_TT_CLIENT_SECRET / TP_TT_REFRESH_TOKEN not set");
  const { step, fail, json } = ttHttp(o);

  // 1. access token; a rotated refresh token is saved before anything else (the old one may stop working)
  const tokens = await ttRefreshToken(o);
  if (tokens.refreshToken && tokens.refreshToken !== o.creds.refreshToken) {
    try {
      await (o.persistRefreshToken ?? defaultPersistRefreshToken(log))(tokens.refreshToken);
    } catch (err) {
      log.warn(`tiktok: could not save the new refresh token: ${(err as Error).message}. Rotate ${TT_SECRET_NAME} manually`);
    }
  }
  const auth = { Authorization: `Bearer ${tokens.accessToken}`, "Content-Type": "application/json; charset=UTF-8" };

  // 2. what the account may do
  const creator = await step("creator info", () => json("creator info", f, TT_CREATOR_URL, { method: "POST", headers: auth, body: "{}" }));
  const options: string[] = Array.isArray(creator?.data?.privacy_level_options) ? creator.data.privacy_level_options.map(String) : [];
  const privacy = ttChoosePrivacy(options, o.privacy);
  if (!privacy) throw new Error("tiktok creator info: the account offers no privacy_level_options");
  const username = creator?.data?.creator_username ? String(creator.data.creator_username) : "";
  log.info(`tiktok: account ${username ? `@${username}` : "(unnamed)"}, privacy ${privacy} (offered: ${options.join(",")})`);

  // the bytes and the chunk layout
  const bytes = await videoBytes(o);
  const size = bytes.length;
  const { chunkSize, total } = ttChunkPlan(size);

  // 3. init the direct post
  const init = await step("init", () =>
    json("init", f, TT_INIT_URL, {
      method: "POST",
      headers: auth,
      body: JSON.stringify({
        post_info: {
          title,
          privacy_level: privacy,
          disable_comment: false,
          disable_duet: false,
          disable_stitch: false,
          video_cover_timestamp_ms: coverMs,
          // stylized illustrations, not realistic AI media: no AI-generated label unless TP_TT_AIGC=on
          is_aigc: /^(1|on|true|yes)$/i.test(process.env.TP_TT_AIGC ?? ""),
        },
        source_info: { source: "FILE_UPLOAD", video_size: size, chunk_size: chunkSize, total_chunk_count: total },
      }),
    }),
  );
  const publishId = String(init?.data?.publish_id ?? "");
  const uploadUrl = String(init?.data?.upload_url ?? "");
  if (!publishId || !uploadUrl) throw new Error("tiktok init: no publish_id / upload_url in the answer");
  log.info(`tiktok: upload started, publish_id ${publishId} (${(size / TT_MB).toFixed(1)} MB in ${total} chunk${total > 1 ? "s" : ""})`);

  // 4. the chunks, in order; the last one answers 201
  for (let i = 0; i < total; i++) {
    const start = i * chunkSize;
    const end = i === total - 1 ? size - 1 : start + chunkSize - 1;
    const part = bytes.subarray(start, end + 1);
    await step(`upload chunk ${i + 1}/${total}`, async () => {
      const res = await f(uploadUrl, {
        method: "PUT",
        headers: { "Content-Type": "video/mp4", "Content-Range": `bytes ${start}-${end}/${size}` },
        body: new Blob([part as BlobPart], { type: "video/mp4" }),
        signal: AbortSignal.timeout(uploadTimeoutMs(part.length)),
      });
      if (!res.ok) return fail(`upload chunk ${i + 1}/${total}`, res);
    });
  }

  // 5. wait for TikTok to publish it
  const pollMs = o.statusPollMs ?? 5000;
  const deadline = Date.now() + (o.statusWaitMs ?? 300_000);
  let last = "";
  for (;;) {
    const st = await step("status", () => json("status", f, TT_STATUS_URL, { method: "POST", headers: auth, body: JSON.stringify({ publish_id: publishId }) }));
    const status = String(st?.data?.status ?? "");
    if (status !== last) log.info(`tiktok: ${publishId} status ${status || "?"}`);
    last = status;
    if (status === "PUBLISH_COMPLETE") {
      // (sic) TikTok spells the field "publicaly_available_post_id"
      const ids = st?.data?.publicaly_available_post_id ?? st?.data?.publicly_available_post_id;
      const id = Array.isArray(ids) && ids.length ? String(ids[0]) : undefined;
      const permalink = id && username ? `https://www.tiktok.com/@${username}/video/${id}` : undefined;
      log.info(`tiktok: published ${id ?? publishId} ${permalink ?? "(no public URL, the post is not public)"} (privacy ${privacy})`);
      return { id, publishId, permalink, privacy };
    }
    if (status === "FAILED") throw new Error(`tiktok: publish ${publishId} FAILED${st?.data?.fail_reason ? ` (${String(st.data.fail_reason)})` : ""}`);
    if (Date.now() + pollMs > deadline) throw new Error(`tiktok: publish ${publishId} still ${status || "pending"} after ${Math.round((o.statusWaitMs ?? 300_000) / 1000)} s; check the TikTok app`);
    await pause(pollMs);
  }
}
