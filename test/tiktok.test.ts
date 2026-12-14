import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { tiktokPublisher } from "../src/transferpacks/publishers.js";
import {
  publishTiktokVideo,
  ttChoosePrivacy,
  ttChunkPlan,
  ttCredsFromEnv,
  ttErrorMessage,
  ttExchangeCode,
  ttRefreshToken,
  ttTitle,
  ttUserInfo,
  TT_CREATOR_URL,
  TT_INIT_URL,
  TT_MB,
  TT_STATUS_URL,
  TT_TITLE_MAX,
  TT_TOKEN_URL,
  TT_USER_URL,
} from "../src/transferpacks/tiktok.js";

const logs: string[] = [];
const log = { info: (m: string) => logs.push(m), warn: (m: string) => logs.push(`WARN ${m}`) };
const creds = { clientKey: "ck-123", clientSecret: "SECRET-VALUE", refreshToken: "REFRESH-OLD" };
const UPLOAD_URL = "https://open-upload.tiktokapis.com/video/?upload_id=UP123&upload_token=UPTOKEN-XYZ";
const ACCESS = "ACCESS-TOKEN-VALUE";
const NEW_REFRESH = "REFRESH-NEW";

const dir = mkdtempSync(join(tmpdir(), "tt-"));
const mp4 = join(dir, "reel.mp4");
writeFileSync(mp4, Buffer.alloc(1_500_000, 7));

interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: any;
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const ok = <T>(data: T) => ({ data, error: { code: "ok", message: "", log_id: "L" } });

/** Fake TikTok: every request is recorded; `statuses` is the sequence the status endpoint answers. */
function fakeTiktok(o: { statuses?: any[]; options?: string[]; tokenBody?: any; failInit?: any } = {}) {
  const calls: Call[] = [];
  const statuses = [...(o.statuses ?? [{ status: "PUBLISH_COMPLETE", publicaly_available_post_id: ["7400000000000000001"] }])];
  const f = (async (input: any, init: any = {}) => {
    const url = String(input);
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(init.headers ?? {})) headers[k.toLowerCase()] = String(v);
    const isBlob = init.body instanceof Blob;
    const body = isBlob ? init.body : typeof init.body === "string" ? init.body : init.body instanceof URLSearchParams ? Object.fromEntries(init.body) : init.body;
    calls.push({ url, method: init.method ?? "GET", headers, body });
    if (url === TT_TOKEN_URL) return json(o.tokenBody ?? { access_token: ACCESS, refresh_token: NEW_REFRESH, expires_in: 86400, refresh_expires_in: 31536000, open_id: "OID", scope: "user.info.basic,video.upload,video.publish", token_type: "Bearer" });
    if (url === TT_CREATOR_URL) return json(ok({ creator_username: "transferpack", privacy_level_options: o.options ?? ["SELF_ONLY"], max_video_post_duration_sec: 600 }));
    if (url === TT_INIT_URL) return o.failInit ?? json(ok({ publish_id: "v_pub_file~v2-1.PUB123", upload_url: UPLOAD_URL }));
    if (url === UPLOAD_URL) return new Response(null, { status: 201 });
    if (url === TT_STATUS_URL) return json(ok(statuses.length > 1 ? statuses.shift() : statuses[0]));
    throw new Error(`unexpected request ${url}`);
  }) as typeof fetch;
  return { f, calls };
}

const base = (extra: object = {}) => ({ dryRun: false, log, creds, videoPath: mp4, sleep: async () => {}, statusPollMs: 1, persistRefreshToken: async () => true, ...extra });

test("tiktok creds: all three env vars or null", () => {
  assert.deepEqual(ttCredsFromEnv({ TP_TT_CLIENT_KEY: " k ", TP_TT_CLIENT_SECRET: "s", TP_TT_REFRESH_TOKEN: "r" }), { clientKey: "k", clientSecret: "s", refreshToken: "r" });
  assert.equal(ttCredsFromEnv({ TP_TT_CLIENT_KEY: "k", TP_TT_CLIENT_SECRET: "s" }), null);
  assert.equal(ttCredsFromEnv({}), null);
});

test("tiktok title: 2200 characters at most, cut on a character boundary", () => {
  assert.equal(ttTitle("  hello  "), "hello");
  const long = ttTitle("é🙂".repeat(1500));
  assert.equal([...long].length, TT_TITLE_MAX);
  assert.ok(!long.includes("�"));
});

test("tiktok privacy: wanted level if offered, else SELF_ONLY, else the first option", () => {
  assert.equal(ttChoosePrivacy(["PUBLIC_TO_EVERYONE", "SELF_ONLY"], "public_to_everyone"), "PUBLIC_TO_EVERYONE");
  assert.equal(ttChoosePrivacy(["SELF_ONLY"], "PUBLIC_TO_EVERYONE"), "SELF_ONLY");
  assert.equal(ttChoosePrivacy(["FOLLOWER_OF_CREATOR", "SELF_ONLY"], undefined), "SELF_ONLY");
  assert.equal(ttChoosePrivacy(["MUTUAL_FOLLOW_FRIENDS", "FOLLOWER_OF_CREATOR"], "SELF_ONLY"), "MUTUAL_FOLLOW_FRIENDS");
  assert.equal(ttChoosePrivacy([], "SELF_ONLY"), undefined);
});

test("tiktok chunk plan: one chunk up to 64 MB, else 10 MB chunks, remainder in the last", () => {
  assert.deepEqual(ttChunkPlan(1_500_000), { chunkSize: 1_500_000, total: 1 });
  assert.deepEqual(ttChunkPlan(64 * TT_MB), { chunkSize: 64 * TT_MB, total: 1 });
  assert.deepEqual(ttChunkPlan(64 * TT_MB + 1), { chunkSize: 10 * TT_MB, total: 6 });
  assert.deepEqual(ttChunkPlan(105 * TT_MB), { chunkSize: 10 * TT_MB, total: 10 });
});

test("tiktok token refresh: form body, access and rotated refresh token", async () => {
  const { f, calls } = fakeTiktok();
  const t = await ttRefreshToken({ creds, fetch: f, log });
  assert.equal(t.accessToken, ACCESS);
  assert.equal(t.refreshToken, NEW_REFRESH);
  assert.equal(t.refreshExpiresIn, 31536000);
  assert.equal(calls[0].url, TT_TOKEN_URL);
  assert.equal(calls[0].method, "POST");
  assert.equal(calls[0].headers["content-type"], "application/x-www-form-urlencoded");
  assert.deepEqual(calls[0].body, { client_key: "ck-123", client_secret: "SECRET-VALUE", grant_type: "refresh_token", refresh_token: "REFRESH-OLD" });
});

test("tiktok token refresh: invalid_grant gives a clear message without the token", async () => {
  const f = (async () => json({ error: "invalid_grant", error_description: "Refresh token is invalid or expired.", log_id: "x" }, 400)) as typeof fetch;
  await assert.rejects(ttRefreshToken({ creds, fetch: f, log, sleep: async () => {} }), (e: Error) => /refresh token rejected \(invalid_grant/.test(e.message) && !e.message.includes("REFRESH-OLD"));
});

test("tiktok code exchange and user info (falls back when username needs a scope the app lacks)", async () => {
  const seen: string[] = [];
  const f = (async (url: any, init: any = {}) => {
    seen.push(String(url));
    if (String(url) === TT_TOKEN_URL) {
      assert.deepEqual(Object.fromEntries(init.body), { client_key: "ck", client_secret: "cs", code: "CODE", grant_type: "authorization_code", redirect_uri: "https://x/cb" });
      return json({ access_token: "A", refresh_token: "R", expires_in: 86400, refresh_expires_in: 31536000, open_id: "OID" });
    }
    if (String(url).includes("fields=open_id,display_name,username")) return json({ error: { code: "scope_not_authorized", message: "no scope", log_id: "L" } }, 401);
    assert.equal(init.headers.Authorization, "Bearer A");
    return json(ok({ user: { open_id: "OID", display_name: "Transfer Packs" } }));
  }) as typeof fetch;
  const t = await ttExchangeCode({ clientKey: "ck", clientSecret: "cs", code: "CODE", redirectUri: "https://x/cb", fetch: f, log });
  assert.equal(t.refreshToken, "R");
  const u = await ttUserInfo(t.accessToken, { fetch: f, log });
  assert.deepEqual(u, { openId: "OID", displayName: "Transfer Packs", username: undefined });
  assert.deepEqual(seen.slice(1), [`${TT_USER_URL}?fields=open_id,display_name,username`, `${TT_USER_URL}?fields=open_id,display_name`]);
});

test("tiktok publish: refresh, creator_info, init (FILE_UPLOAD), chunk PUT headers, status", async () => {
  logs.length = 0;
  const { f, calls } = fakeTiktok({ options: ["PUBLIC_TO_EVERYONE", "SELF_ONLY"] });
  const r = await publishTiktokVideo("Caption #transfers", base({ fetch: f, privacy: "PUBLIC_TO_EVERYONE" }));
  assert.deepEqual(calls.map((c) => c.url), [TT_TOKEN_URL, TT_CREATOR_URL, TT_INIT_URL, UPLOAD_URL, TT_STATUS_URL]);
  const [, creator, init, put, status] = calls;
  assert.equal(creator.headers.authorization, `Bearer ${ACCESS}`);
  assert.equal(creator.headers["content-type"], "application/json; charset=UTF-8");
  const body = JSON.parse(init.body);
  assert.deepEqual(body.source_info, { source: "FILE_UPLOAD", video_size: 1_500_000, chunk_size: 1_500_000, total_chunk_count: 1 });
  assert.equal(body.post_info.title, "Caption #transfers");
  assert.equal(body.post_info.privacy_level, "PUBLIC_TO_EVERYONE");
  assert.equal(body.post_info.disable_comment, false);
  assert.equal(body.post_info.disable_duet, false);
  assert.equal(body.post_info.disable_stitch, false);
  assert.equal(body.post_info.video_cover_timestamp_ms, 1000);
  assert.equal(put.method, "PUT");
  assert.equal(put.headers["content-type"], "video/mp4");
  assert.equal(put.headers["content-range"], "bytes 0-1499999/1500000");
  assert.equal(put.headers.authorization, undefined, "the upload URL is pre-signed, no bearer token");
  assert.equal((put.body as Blob).size, 1_500_000);
  assert.deepEqual(JSON.parse(status.body), { publish_id: "v_pub_file~v2-1.PUB123" });
  assert.deepEqual(r, { id: "7400000000000000001", publishId: "v_pub_file~v2-1.PUB123", permalink: "https://www.tiktok.com/@transferpack/video/7400000000000000001", privacy: "PUBLIC_TO_EVERYONE" });
  assert.ok(logs.some((l) => /^tiktok: published 7400000000000000001 https:\/\/www\.tiktok\.com\/@transferpack\/video\/7400000000000000001/.test(l)));
});

test("tiktok publish: unaudited account offers SELF_ONLY only, wanted PUBLIC is ignored, no public id", async () => {
  const { f, calls } = fakeTiktok({ statuses: [{ status: "PUBLISH_COMPLETE" }] });
  const r = await publishTiktokVideo("x", base({ fetch: f, privacy: "PUBLIC_TO_EVERYONE" }));
  assert.equal(JSON.parse(calls[2].body).post_info.privacy_level, "SELF_ONLY");
  assert.equal(r.privacy, "SELF_ONLY");
  assert.equal(r.id, undefined);
  assert.equal(r.publishId, "v_pub_file~v2-1.PUB123");
});

test("tiktok publish: a file over 64 MB goes in 10 MB chunks with Content-Range, remainder in the last", async () => {
  const big = join(dir, "big.mp4");
  const size = 64 * TT_MB + 5 * TT_MB + 123; // 69 MB + 123 B: 6 chunks, the last one 15 MB + 123 B
  writeFileSync(big, Buffer.alloc(size, 1));
  const { f, calls } = fakeTiktok();
  await publishTiktokVideo("x", base({ fetch: f, videoPath: big }));
  const init = JSON.parse(calls.find((c) => c.url === TT_INIT_URL)!.body);
  assert.deepEqual(init.source_info, { source: "FILE_UPLOAD", video_size: size, chunk_size: 10 * TT_MB, total_chunk_count: 6 });
  const puts = calls.filter((c) => c.url === UPLOAD_URL);
  assert.equal(puts.length, 6);
  assert.equal(puts[0].headers["content-range"], `bytes 0-${10 * TT_MB - 1}/${size}`);
  assert.equal(puts[5].headers["content-range"], `bytes ${50 * TT_MB}-${size - 1}/${size}`);
  assert.equal(puts.reduce((n, c) => n + (c.body as Blob).size, 0), size);
});

test("tiktok publish: polls the status until PUBLISH_COMPLETE", async () => {
  const { f, calls } = fakeTiktok({ statuses: [{ status: "PROCESSING_UPLOAD" }, { status: "PROCESSING_DOWNLOAD" }, { status: "PUBLISH_COMPLETE", publicaly_available_post_id: ["42"] }] });
  const r = await publishTiktokVideo("x", base({ fetch: f }));
  assert.equal(calls.filter((c) => c.url === TT_STATUS_URL).length, 3);
  assert.equal(r.id, "42");
});

test("tiktok publish: FAILED status throws with the fail reason", async () => {
  const { f } = fakeTiktok({ statuses: [{ status: "PROCESSING_UPLOAD" }, { status: "FAILED", fail_reason: "file_format_check_failed" }] });
  await assert.rejects(publishTiktokVideo("x", base({ fetch: f })), /FAILED \(file_format_check_failed\)/);
});

test("tiktok publish: gives up when the status never completes", async () => {
  const { f } = fakeTiktok({ statuses: [{ status: "PROCESSING_UPLOAD" }] });
  await assert.rejects(publishTiktokVideo("x", base({ fetch: f, statusWaitMs: 30, statusPollMs: 10, sleep: () => new Promise((r) => setTimeout(r, 10)) })), /still PROCESSING_UPLOAD/);
});

test("tiktok publish: init error (unaudited client, API error with HTTP 200) throws a clear message", async () => {
  const { f } = fakeTiktok({ failInit: json({ data: {}, error: { code: "unaudited_client_can_only_post_to_private_accounts", message: "x", log_id: "L" } }) });
  await assert.rejects(publishTiktokVideo("x", base({ fetch: f })), /not audited/);
  assert.match(ttErrorMessage("init", 429, JSON.stringify({ error: { code: "rate_limit_exceeded", message: "m" } })), /daily posting limit/);
});

test("tiktok publish: a 5xx on a chunk is retried, a 4xx is not", async () => {
  let puts = 0;
  const { f: inner } = fakeTiktok();
  const f = (async (url: any, init: any) => {
    if (String(url) === UPLOAD_URL && ++puts === 1) return new Response("oops", { status: 503 });
    return inner(url, init);
  }) as typeof fetch;
  await publishTiktokVideo("x", base({ fetch: f }));
  assert.equal(puts, 2);
  const f4 = (async (url: any, init: any) => (String(url) === UPLOAD_URL ? new Response(JSON.stringify({ error: { code: "invalid_file_upload", message: "bad" } }), { status: 400 }) : inner(url, init))) as typeof fetch;
  await assert.rejects(publishTiktokVideo("x", base({ fetch: f4 })), /invalid_file_upload/);
});

test("tiktok refresh token rotation: a different refresh token is persisted; the same one is not; a failing persist never fails the post", async () => {
  const saved: string[] = [];
  await publishTiktokVideo("x", base({ fetch: fakeTiktok().f, persistRefreshToken: async (t: string) => (saved.push(t), true) }));
  assert.deepEqual(saved, [NEW_REFRESH]);

  const same: string[] = [];
  await publishTiktokVideo("x", base({ fetch: fakeTiktok({ tokenBody: { access_token: ACCESS, refresh_token: "REFRESH-OLD" } }).f, persistRefreshToken: async (t: string) => (same.push(t), true) }));
  assert.deepEqual(same, []);

  logs.length = 0;
  const r = await publishTiktokVideo("x", base({ fetch: fakeTiktok().f, persistRefreshToken: async () => { throw new Error("gh exploded"); } }));
  assert.equal(r.publishId, "v_pub_file~v2-1.PUB123");
  assert.ok(logs.some((l) => l.startsWith("WARN tiktok: could not save the new refresh token")));
});

test("tiktok publisher: missing creds = not configured and skipped (not implemented stub no more)", async () => {
  const saved = { ...process.env };
  for (const k of ["TP_TT_CLIENT_KEY", "TP_TT_CLIENT_SECRET", "TP_TT_REFRESH_TOKEN"]) delete process.env[k];
  try {
    assert.equal(tiktokPublisher.implemented, true);
    assert.equal(tiktokPublisher.configured(), false);
    logs.length = 0;
    const r = await tiktokPublisher.publish({ postId: "p", caption: "c", threadsText: "t", videoPath: mp4 }, { video: "https://x/reel.mp4", cover: "https://x/c.jpg" }, { dryRun: false, log });
    assert.match(r.error ?? "", /not set/, "an error outcome, never a throw: the other platforms are unaffected");
    process.env.TP_TT_CLIENT_KEY = "k";
    process.env.TP_TT_CLIENT_SECRET = "s";
    process.env.TP_TT_REFRESH_TOKEN = "r";
    assert.equal(tiktokPublisher.configured(), true);
  } finally {
    for (const k of ["TP_TT_CLIENT_KEY", "TP_TT_CLIENT_SECRET", "TP_TT_REFRESH_TOKEN"]) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
});

test("tiktok dry run: no request, no secret in the log", async () => {
  logs.length = 0;
  const f = (async () => { throw new Error("no network in a dry run"); }) as typeof fetch;
  const r = await publishTiktokVideo("x", { dryRun: true, log, creds, fetch: f, videoPath: mp4 });
  assert.equal(r.id, "DRY_RUN");
  assert.ok(logs.length >= 4);
  assert.ok(logs.every((l) => !l.includes("SECRET-VALUE") && !l.includes("REFRESH-OLD")));
});

test("tiktok: no token, secret or upload URL ever reaches the log output", async () => {
  logs.length = 0;
  const { f } = fakeTiktok({ statuses: [{ status: "PROCESSING_UPLOAD" }, { status: "PUBLISH_COMPLETE", publicaly_available_post_id: ["9"] }] });
  let puts = 0;
  const flaky = (async (url: any, init: any) => (String(url) === UPLOAD_URL && ++puts === 1 ? new Response("x", { status: 502 }) : f(url, init))) as typeof fetch;
  await publishTiktokVideo("secret caption body", base({ fetch: flaky, persistRefreshToken: async () => true }));
  await assert.rejects(publishTiktokVideo("x", base({ fetch: fakeTiktok({ failInit: json({ error: { code: "access_token_invalid", message: "bad" } }, 401) }).f })));
  const all = logs.join("\n");
  assert.ok(logs.length > 3);
  for (const s of [ACCESS, NEW_REFRESH, "REFRESH-OLD", "SECRET-VALUE", "UPTOKEN-XYZ", "upload_id", UPLOAD_URL]) assert.ok(!all.includes(s), `log leaks ${s}`);
});
