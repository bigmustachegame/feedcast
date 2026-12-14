import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { deletePost } from "../src/transferpacks/delete.js";
import { TpStore } from "../src/transferpacks/state.js";
import type { PostRecord } from "../src/transferpacks/types.js";

const logs: string[] = [];
const log = { info: (m: string) => logs.push(m), warn: (m: string) => logs.push(`WARN ${m}`) };
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const rec = { mediaId: "IG1", threads: { at: "t", id: "TH1" }, fb: { at: "t", id: "FB1" }, yt: { at: "t", id: "YT1" } };
const creds = {
  ig: { base: "https://graph.instagram.com/v27.0", token: "IGTOKEN" },
  threads: { base: "https://graph.threads.net/v1.0", token: "THTOKEN" },
  fb: { pageId: "p", token: "FBTOKEN" },
  yt: { clientId: "c", clientSecret: "SECRET", refreshToken: "REFRESH" },
};

test("deletePost: each platform is tried and verified on its own, one failure does not stop the rest", async () => {
  const gone = new Set<string>();
  const f = (async (url: string, init?: RequestInit) => {
    const u = new URL(url);
    const method = init?.method ?? "GET";
    if (u.hostname === "oauth2.googleapis.com") return json(200, { access_token: "YTACCESS" });
    if (u.hostname === "www.googleapis.com") {
      // YouTube: the delete is refused (scope), the video stays listed
      if (method === "DELETE") return json(403, { error: { code: 403, message: "Insufficient Permission", errors: [{ reason: "insufficientPermissions" }] } });
      return json(200, { items: [{ id: "YT1" }] });
    }
    const id = u.pathname.split("/").pop()!;
    if (u.hostname === "graph.instagram.com") {
      // Instagram: no media delete in the API
      if (method === "DELETE") return json(400, { error: { code: 100, error_subcode: 2207050, message: "Unsupported delete request" } });
      return json(200, { id });
    }
    if (method === "DELETE") {
      gone.add(id);
      return json(200, { success: true });
    }
    return gone.has(id) ? json(400, { error: { code: 100, error_subcode: 33, message: "Unsupported get request. Object does not exist" } }) : json(200, { id });
  }) as typeof fetch;
  logs.length = 0;
  const res = await deletePost(rec, creds, { log, fetch: f });
  const by = Object.fromEntries(res.map((r) => [r.platform, r]));
  assert.equal(by.threads.status, "deleted");
  assert.equal(by.facebook.status, "deleted");
  assert.equal(by.instagram.status, "failed");
  assert.match(by.instagram.detail, /Unsupported delete request/);
  assert.equal(by.youtube.status, "failed");
  assert.match(by.youtube.detail, /insufficientPermissions/);
  assert.ok(!logs.join("\n").match(/IGTOKEN|THTOKEN|FBTOKEN|SECRET|REFRESH|YTACCESS/), "no secret in the log");
});

test("deletePost: a platform the post never reached is skipped, an already gone one counts as deleted", async () => {
  const f = (async () => json(404, { error: { code: 100, message: "gone" } })) as typeof fetch;
  const res = await deletePost({ mediaId: "IG1", threads: { at: "t", error: "boom" }, fb: undefined, yt: undefined }, { ig: creds.ig }, { log, fetch: f });
  assert.deepEqual(res.map((r) => [r.platform, r.status]), [["instagram", "deleted"], ["threads", "skipped"], ["facebook", "skipped"], ["youtube", "skipped"]]);
});

const base = { fromClub: "A", toClub: "B", evidence: "q", caption: "c", mediaId: "1", permalink: "p", photo: { author: "a", license: "l", pageUrl: "u" } } satisfies Partial<PostRecord>;

test("state: a deleted post no longer blocks the deal, the daily count or its own id", () => {
  const store = new TpStore(mkdtempSync(join(tmpdir(), "tp-del-")));
  store.appendPost({ ...base, id: "20261214-tpaaaaaa", key: "k1", player: "A", stage: "warm", postedAt: "2026-12-14T07:00:00.000Z" });
  assert.equal(store.lastPost("k1")?.stage, "warm");
  assert.equal(store.postsOn("2026-12-14"), 1);
  assert.equal(store.freePostId("20261214-tpaaaaaa"), "20261214-tpaaaaaa-r2", "the id is taken");

  store.markDeleted("20261214-tpaaaaaa", { at: "2026-12-14T08:00:00.000Z", results: [] });
  assert.equal(store.lastPost("k1"), undefined, "the deal can be posted again");
  assert.equal(store.postsOn("2026-12-14"), 0);
  assert.equal(store.freePostId("20261214-tpaaaaaa"), "20261214-tpaaaaaa-r2", "a re-post gets fresh media paths (the CDN caches the old reel under the old id)");
  store.appendPost({ ...base, mediaId: "2", id: "20261214-tpaaaaaa-r2", key: "k1", player: "A", stage: "warm", postedAt: "2026-12-14T09:00:00.000Z" });
  assert.equal(store.lastPost("k1")?.id, "20261214-tpaaaaaa-r2");
  assert.equal(store.freePostId("20261214-tpaaaaaa"), "20261214-tpaaaaaa-r3");
  assert.equal(store.freePostId("20261214-tpbbbbbb"), "20261214-tpbbbbbb");
  assert.throws(() => store.markDeleted("nope", { at: "x", results: [] }));
});
