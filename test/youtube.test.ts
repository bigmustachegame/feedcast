import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { youtubePublisher } from "../src/transferpacks/publishers.js";
import { buildYoutubeMetadata, publishYoutubeShort, setYoutubeThumbnail, ytErrorMessage, ytPrivacy, ytTags, ytTitle, YT_THUMB_URL, YT_TOKEN_URL, YT_UPLOAD_URL, YT_VIDEOS_URL } from "../src/transferpacks/youtube.js";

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
  assert.equal(m.status.containsSyntheticMedia, false);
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
  assert.match(ytErrorMessage("thumbnail", 403, JSON.stringify({ error: { code: 403, message: "no thumbs", errors: [{ reason: "forbidden" }] } })), /cannot set custom thumbnails.*youtube\.com\/verify/);
  assert.match(ytErrorMessage("thumbnail", 403, JSON.stringify({ error: { code: 403, errors: [{ reason: "insufficientPermissions" }] } })), /lacks the youtube.upload scope/);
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
  assert.equal(body.status.containsSyntheticMedia, false);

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

/** Fake YouTube: token, resumable upload, videos.list (processing state script), thumbnails.set (status), cover CDN. */
function fakeYoutube(o: { processing?: string[]; thumbStatus?: number; thumbBody?: unknown; coverStatus?: number } = {}) {
  const calls: { url: string; init: RequestInit }[] = [];
  const states = [...(o.processing ?? ["processed"])];
  const SESSION = "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&upload_id=SESSION-ID";
  const fetchFn = (async (url: string, init: RequestInit = {}) => {
    calls.push({ url, init });
    if (url === YT_TOKEN_URL) return Response.json({ access_token: "ACCESS-VALUE" });
    if (url === YT_UPLOAD_URL) return new Response(null, { status: 200, headers: { Location: SESSION } });
    if (url === SESSION) return Response.json({ id: "vid123ABC_-", status: { privacyStatus: "private" } });
    if (url.startsWith(YT_VIDEOS_URL)) return Response.json({ items: [{ id: "vid123ABC_-", status: { uploadStatus: states.length > 1 ? states.shift() : states[0] } }] });
    if (url.startsWith(YT_THUMB_URL)) return Response.json(o.thumbBody ?? { items: [{ default: { url: "https://i.ytimg.com/x" } }] }, { status: o.thumbStatus ?? 200 });
    if (url === "https://cdn/cover.jpg") return new Response(o.coverStatus && o.coverStatus !== 200 ? "gone" : Buffer.from("cdn-cover-bytes"), { status: o.coverStatus ?? 200 });
    throw new Error(`unexpected ${url}`);
  }) as unknown as typeof fetch;
  return { calls, fetchFn };
}

function tmpFiles() {
  const dir = mkdtempSync(join(tmpdir(), "yt-"));
  const video = join(dir, "reel.mp4");
  const cover = join(dir, "cover-upload.jpg");
  writeFileSync(video, "fake-mp4-bytes");
  writeFileSync(cover, "fake-jpeg-pack-cover");
  return { video, cover };
}

test("youtube: after the upload it waits for processing, then thumbnails.set sends the pack cover as image/jpeg", async () => {
  logs.length = 0;
  const { video, cover } = tmpFiles();
  const { calls, fetchFn } = fakeYoutube({ processing: ["uploaded", "uploaded", "processed"] });
  const slept: number[] = [];
  const r = await publishYoutubeShort(caption, { dryRun: false, log, creds, videoPath: video, coverPath: cover, fetch: fetchFn, sleep: async (ms) => void slept.push(ms), processingPollMs: 1, processingWaitMs: 60_000 });
  assert.deepEqual(r, { id: "vid123ABC_-", permalink: "https://youtube.com/shorts/vid123ABC_-", thumbnailSet: true });
  const urls = calls.map((c) => c.url.split("?")[0]);
  assert.deepEqual(urls, [YT_TOKEN_URL, YT_UPLOAD_URL.split("?")[0], calls[2].url.split("?")[0], YT_VIDEOS_URL, YT_VIDEOS_URL, YT_VIDEOS_URL, YT_THUMB_URL]);
  assert.deepEqual(slept, [1, 1], "polls until processed");
  assert.match(calls[3].url, /part=status,processingDetails&id=vid123ABC_-$/);
  const t = calls[6];
  assert.equal(t.url, `${YT_THUMB_URL}?uploadType=media&videoId=vid123ABC_-`);
  assert.equal(t.init.method, "POST");
  const h = t.init.headers as Record<string, string>;
  assert.equal(h.Authorization, "Bearer ACCESS-VALUE");
  assert.equal(h["Content-Type"], "image/jpeg");
  assert.equal(Buffer.from(await (t.init.body as Blob).arrayBuffer()).toString(), "fake-jpeg-pack-cover");
  assert.ok(t.init.signal, "the thumbnail request has a timeout");
  assert.ok(logs.some((l) => /pack thumbnail set on vid123ABC_-/.test(l)));
  const out = logs.join("\n");
  for (const secret of ["SECRET-VALUE", "REFRESH-VALUE", "ACCESS-VALUE", "SESSION-ID"]) assert.ok(!out.includes(secret), `${secret} must not be logged`);
});

test("youtube: thumbnails.set 403 (channel not verified) is logged clearly and does not fail the post", async () => {
  logs.length = 0;
  const { video, cover } = tmpFiles();
  const { calls, fetchFn } = fakeYoutube({ thumbStatus: 403, thumbBody: { error: { code: 403, message: "The authenticated user cannot upload custom video thumbnails.", errors: [{ reason: "forbidden" }] } } });
  const r = await publishYoutubeShort(caption, { dryRun: false, log, creds, videoPath: video, coverPath: cover, fetch: fetchFn, sleep: async () => {} });
  assert.equal(r.id, "vid123ABC_-");
  assert.equal(r.permalink, "https://youtube.com/shorts/vid123ABC_-");
  assert.equal(r.thumbnailSet, false);
  assert.match(r.thumbnailError ?? "", /youtube thumbnail: forbidden \(HTTP 403 forbidden\)/);
  assert.equal(calls.filter((c) => c.url.startsWith(YT_THUMB_URL)).length, 1, "a 4xx is not retried");
  assert.ok(logs.some((l) => l.startsWith("WARN youtube: pack thumbnail NOT set on vid123ABC_-")));
});

test("youtube: a 5xx on thumbnails.set is retried, a still-processing video is not waited for forever", async () => {
  logs.length = 0;
  const { video, cover } = tmpFiles();
  let n = 0;
  const base = fakeYoutube({ processing: ["uploaded"] });
  const fetchFn = (async (url: string, init?: RequestInit) => {
    if (url.startsWith(YT_THUMB_URL) && ++n === 1) return Response.json({ error: { code: 503, message: "backend" } }, { status: 503 });
    return (base.fetchFn as any)(url, init);
  }) as unknown as typeof fetch;
  const r = await publishYoutubeShort(caption, { dryRun: false, log, creds, videoPath: video, coverPath: cover, fetch: fetchFn, sleep: async () => {}, processingWaitMs: 0 });
  assert.equal(r.thumbnailSet, true);
  assert.equal(n, 2);
  assert.ok(logs.some((l) => /not processed yet; sending the thumbnail anyway/.test(l)));
});

test("youtube: no cover given = no thumbnail requests; dry run lists the thumbnail call", async () => {
  const { video } = tmpFiles();
  const { calls, fetchFn } = fakeYoutube();
  const r = await publishYoutubeShort(caption, { dryRun: false, log, creds, videoPath: video, fetch: fetchFn, sleep: async () => {} });
  assert.equal(r.thumbnailSet, undefined);
  assert.ok(!calls.some((c) => c.url.startsWith(YT_THUMB_URL) || c.url.startsWith(YT_VIDEOS_URL)));
  logs.length = 0;
  await publishYoutubeShort(caption, { dryRun: true, log, creds: null, coverUrl: "https://cdn/cover.jpg" });
  assert.ok(logs.some((l) => l.startsWith("[dry-run] POST") && l.includes(YT_THUMB_URL) && l.includes("https://cdn/cover.jpg")));
});

test("youtube setYoutubeThumbnail: downloads the cover from its URL (manual path); a missing cover throws", async () => {
  const { calls, fetchFn } = fakeYoutube();
  await setYoutubeThumbnail("vid123ABC_-", "ACCESS-VALUE", { log, fetch: fetchFn, sleep: async () => {}, coverUrl: "https://cdn/cover.jpg" });
  assert.deepEqual(calls.map((c) => c.url.split("?")[0]), ["https://cdn/cover.jpg", YT_VIDEOS_URL, YT_THUMB_URL]);
  assert.equal(Buffer.from(await (calls[2].init.body as Blob).arrayBuffer()).toString(), "cdn-cover-bytes");
  await assert.rejects(setYoutubeThumbnail("vid123ABC_-", "T", { log, fetch: fakeYoutube({ coverStatus: 404 }).fetchFn, coverUrl: "https://cdn/cover.jpg" }), /could not download the cover \(HTTP 404\)/);
  await assert.rejects(setYoutubeThumbnail("vid123ABC_-", "T", { log, fetch: fetchFn }), /no cover file or URL/);
});

test("tp-yt-thumb script: video ids and id=coverUrl pairs are parsed, cover URLs come from state (pack records map to the reel id)", async () => {
  const { parseThumbJobs, coverUrlFromState } = await import("../scripts/tp-yt-thumb.js");
  assert.deepEqual(parseThumbJobs("SNnK5LJ7Xio, abcDEF_-123=https://cdn/x/cover.jpg\nZZZZZZZZZZZ"), [
    { id: "SNnK5LJ7Xio", coverUrl: undefined },
    { id: "abcDEF_-123", coverUrl: "https://cdn/x/cover.jpg" },
    { id: "ZZZZZZZZZZZ", coverUrl: undefined },
  ]);
  assert.throws(() => parseThumbJobs("bad id!"), /not a YouTube video id/);
  assert.throws(() => parseThumbJobs("SNnK5LJ7Xio=http://insecure/x.jpg"), /must be https/);
  const url = (remote: string) => `https://cdn/${remote}`;
  const posts = [{ id: "20261214-tp1", yt: { id: "AAAAAAAAAAA" } }, { id: "20261214-tp2-c2", yt: { id: "BBBBBBBBBBB" } }];
  assert.equal(coverUrlFromState(posts, "AAAAAAAAAAA", url), "https://cdn/20261214-tp1/cover.jpg");
  assert.equal(coverUrlFromState(posts, "BBBBBBBBBBB", url), "https://cdn/20261214-tp2/cover.jpg");
  assert.throws(() => coverUrlFromState(posts, "CCCCCCCCCCC", url), /no post with yt.id/);
});
