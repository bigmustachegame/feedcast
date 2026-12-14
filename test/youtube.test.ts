import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { youtubePublisher } from "../src/transferpacks/publishers.js";
import { buildYoutubeMetadata, publishYoutubeShort, ytErrorMessage, ytPrivacy, ytTags, ytTitle, YT_TOKEN_URL, YT_UPLOAD_URL } from "../src/transferpacks/youtube.js";

const caption = [
  "Arsenal interested in Juventus winger Rafael Leão",
  "Stage: WARM (talks reported)\nRafael Leão (25, Portugal) has 210 club games and 60 goals.",
  "#transfers #transfernews #RafaelLeao #Arsenal #Juventus",
  "Follow @transferpacks",
  "Photo: Someone / CC BY-SA 4.0",
].join("\n\n");

const logs: string[] = [];
const log = { info: (m: string) => logs.push(m), warn: (m: string) => logs.push(`WARN ${m}`) };
const creds = { clientId: "cid", clientSecret: "SECRET-VALUE", refreshToken: "REFRESH-VALUE" };

test("youtube title: first caption line plus #Shorts, at most 100 chars, no angle brackets", () => {
  assert.equal(ytTitle(caption), "Arsenal interested in Juventus winger Rafael Leão #Shorts");
  assert.equal(ytTitle("<b>Chelsea</b> in talks for <Player>"), "bChelsea/b in talks for Player #Shorts");
  const exact = "x".repeat(92); // 92 + " #Shorts" (8) = 100: fits
  assert.equal(ytTitle(exact).length, 100);
  assert.ok(ytTitle(exact).endsWith(" #Shorts"));
  assert.equal(ytTitle("z".repeat(95)), "z".repeat(95), "95 chars: the suffix does not fit, the title stands as it is");
  const tooLong = ytTitle("y".repeat(150));
  assert.equal([...tooLong].length, 100);
  assert.ok(tooLong.endsWith("…") && !tooLong.includes("#Shorts"));
});

test("youtube tags: hashtags without #, unique, total at most 500 chars", () => {
  assert.deepEqual(ytTags(caption), ["transfers", "transfernews", "RafaelLeao", "Arsenal", "Juventus"]);
  assert.deepEqual(ytTags("#Arsenal #arsenal #Arsenal2"), ["Arsenal", "Arsenal2"]);
  const many = Array.from({ length: 80 }, (_, i) => `#tag${String(i).padStart(3, "0")}xyz`).join(" ");
  const tags = ytTags(many);
  assert.ok(tags.length > 40 && tags.length < 80);
  assert.ok(tags.join(",").length <= 500, String(tags.join(",").length));
  assert.ok(tags.every((t) => !t.includes("#") && /^tag\d{3}xyz$/.test(t)), "whole tags only, never cut");
});

test("youtube metadata: description without < >, 5000 bytes at most, Sports, synthetic, not for kids", () => {
  const m = buildYoutubeMetadata(`Head <script>\n\n${"é".repeat(4000)}`);
  assert.ok(!/[<>]/.test(m.snippet.title + m.snippet.description));
  assert.ok(Buffer.byteLength(m.snippet.description) <= 5000);
  assert.ok(!m.snippet.description.includes("�"), "cut on a character boundary");
  assert.equal(m.snippet.categoryId, "17");
  assert.equal(m.status.selfDeclaredMadeForKids, false);
  assert.equal(m.status.containsSyntheticMedia, true);
  const plain = buildYoutubeMetadata(caption);
  assert.equal(plain.snippet.description, caption.trim());
  assert.equal(plain.status.privacyStatus, "private");
});

test("youtube privacy: TP_YT_PRIVACY public | unlisted, anything else private", () => {
  assert.equal(ytPrivacy(undefined), "private");
  assert.equal(ytPrivacy(""), "private");
  assert.equal(ytPrivacy("Public"), "public");
  assert.equal(ytPrivacy(" unlisted "), "unlisted");
  assert.equal(ytPrivacy("everyone"), "private");
  assert.equal(buildYoutubeMetadata(caption, "unlisted").status.privacyStatus, "unlisted");
});

test("youtube errors: clear messages for the API errors that need a human", () => {
  const api = (reason: string, status = 403) => ytErrorMessage("upload", status, JSON.stringify({ error: { code: status, message: "boom", errors: [{ reason }] } }));
  assert.match(api("quotaExceeded"), /quotaExceeded/);
  assert.match(api("uploadLimitExceeded"), /uploadLimitExceeded/);
  assert.match(api("forbidden"), /forbidden/);
  assert.match(ytErrorMessage("token", 400, JSON.stringify({ error: "invalid_grant", error_description: "Token has been expired or revoked." })), /invalid_grant.*Re-run the YouTube auth/);
  assert.match(ytErrorMessage("token", 401, JSON.stringify({ error: "invalid_client" })), /invalid_client/);
  assert.match(ytErrorMessage("upload", 500, "oops"), /HTTP 500 oops/);
});

test("youtube publisher: any TP_YT_* missing means not configured (the pipeline skips it)", () => {
  const keys = ["TP_YT_CLIENT_ID", "TP_YT_CLIENT_SECRET", "TP_YT_REFRESH_TOKEN"] as const;
  const saved = keys.map((k) => process.env[k]);
  try {
    for (const k of keys) delete process.env[k];
    assert.equal(youtubePublisher.implemented, true);
    assert.equal(youtubePublisher.configured(), false);
    for (const missing of keys) {
      for (const k of keys) process.env[k] = k === missing ? "" : "x";
      assert.equal(youtubePublisher.configured(), false, `${missing} missing`);
    }
    for (const k of keys) process.env[k] = "x";
    assert.equal(youtubePublisher.configured(), true);
  } finally {
    keys.forEach((k, i) => (saved[i] === undefined ? delete process.env[k] : (process.env[k] = saved[i])));
  }
});

test("youtube: dry run sends nothing and returns a placeholder", async () => {
  logs.length = 0;
  const r = await publishYoutubeShort(caption, {
    dryRun: true,
    log,
    creds: null,
    fetch: (async () => {
      throw new Error("no network in a dry run");
    }) as typeof fetch,
  });
  assert.equal(r.id, "DRY_RUN");
  assert.ok(logs.some((l) => l.startsWith("[dry-run]")));
  assert.ok(!logs.join("\n").includes("SECRET"));
});

test("youtube: token refresh, resumable init (Location), PUT the bytes, returns the id and the shorts URL", async () => {
  logs.length = 0;
  const dir = mkdtempSync(join(tmpdir(), "yt-"));
  const file = join(dir, "reel.mp4");
  const mp4 = Buffer.from("fake-mp4-bytes");
  writeFileSync(file, mp4);
  const SESSION = "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&upload_id=SESSION-ID";
  const calls: { url: string; init: RequestInit }[] = [];
  const fakeFetch = (async (url: string, init: RequestInit = {}) => {
    calls.push({ url, init });
    if (url === YT_TOKEN_URL) return Response.json({ access_token: "ACCESS-VALUE", expires_in: 3599, token_type: "Bearer" });
    if (url === YT_UPLOAD_URL) return new Response(null, { status: 200, headers: { Location: SESSION } });
    if (url === SESSION) return Response.json({ id: "abc123XYZ_-", status: { privacyStatus: "private" } });
    throw new Error(`unexpected ${url}`);
  }) as unknown as typeof fetch;

  const r = await publishYoutubeShort(caption, { dryRun: false, log, creds, videoPath: file, privacy: "private", fetch: fakeFetch, sleep: async () => {} });
  assert.deepEqual(r, { id: "abc123XYZ_-", permalink: "https://youtube.com/shorts/abc123XYZ_-" });
  assert.deepEqual(calls.map((c) => c.url), [YT_TOKEN_URL, YT_UPLOAD_URL, SESSION]);

  const token = new URLSearchParams(String(calls[0].init.body));
  assert.equal(token.get("grant_type"), "refresh_token");
  assert.equal(token.get("refresh_token"), "REFRESH-VALUE");
  assert.equal(token.get("client_id"), "cid");

  const init = calls[1].init;
  assert.equal((init.headers as Record<string, string>).Authorization, "Bearer ACCESS-VALUE");
  assert.equal((init.headers as Record<string, string>)["X-Upload-Content-Length"], String(mp4.length));
  const body = JSON.parse(String(init.body));
  assert.equal(body.snippet.title, "Arsenal interested in Juventus winger Rafael Leão #Shorts");
  assert.equal(body.snippet.categoryId, "17");
  assert.equal(body.status.privacyStatus, "private");
  assert.equal(body.status.selfDeclaredMadeForKids, false);
  assert.equal(body.status.containsSyntheticMedia, true);

  assert.equal(calls[2].init.method, "PUT");
  assert.deepEqual(Buffer.from(await (calls[2].init.body as Blob).arrayBuffer()), mp4);

  const out = logs.join("\n");
  for (const secret of ["SECRET-VALUE", "REFRESH-VALUE", "ACCESS-VALUE", "SESSION-ID"]) assert.ok(!out.includes(secret), `${secret} must not be logged`);
});

test("youtube: invalid_grant on the token refresh names the fix and is not retried", async () => {
  let n = 0;
  const fakeFetch = (async () => {
    n++;
    return Response.json({ error: "invalid_grant", error_description: "Token has been expired or revoked." }, { status: 400 });
  }) as unknown as typeof fetch;
  await assert.rejects(publishYoutubeShort(caption, { dryRun: false, log, creds, videoUrl: "https://cdn/x.mp4", fetch: fakeFetch, sleep: async () => {} }), /invalid_grant.*Re-run the YouTube auth/);
  assert.equal(n, 1);
});

test("youtube publisher: a failure is returned as an error, never thrown", async () => {
  const keys = ["TP_YT_CLIENT_ID", "TP_YT_CLIENT_SECRET", "TP_YT_REFRESH_TOKEN"] as const;
  const saved = keys.map((k) => process.env[k]);
  const realFetch = globalThis.fetch;
  try {
    for (const k of keys) process.env[k] = "x";
    globalThis.fetch = (async () => Response.json({ error: "invalid_grant" }, { status: 400 })) as unknown as typeof fetch;
    const out = await youtubePublisher.publish({ postId: "p", caption, threadsText: "" }, { video: "https://cdn/x.mp4", cover: "https://cdn/x.jpg" }, { dryRun: false, log });
    assert.match(out.error ?? "", /invalid_grant/);
    assert.equal(out.mediaId, undefined);
  } finally {
    globalThis.fetch = realFetch;
    keys.forEach((k, i) => (saved[i] === undefined ? delete process.env[k] : (process.env[k] = saved[i])));
  }
});
