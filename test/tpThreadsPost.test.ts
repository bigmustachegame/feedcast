import assert from "node:assert/strict";
import { test } from "node:test";
import { pickThreadsPosts } from "../scripts/tp-threads-post.js";
import { maskToken, repostToThreads, threadsTextFromRecord } from "../src/transferpacks/threadsRepost.js";
import type { PostRecord } from "../src/transferpacks/types.js";

const rec = (over: Partial<PostRecord> = {}): PostRecord =>
  ({
    id: "20261214-tp721132",
    key: "v|osimhen>bayern",
    player: "Victor Osimhen",
    fromClub: "Galatasaray",
    toClub: "Bayern Munich",
    stage: "warm",
    evidence: "manual warm",
    caption: "Bayern Munich interested in Galatasaray forward Victor Osimhen\n\nStage: WARM (interest reported)\nReported fee: €105M.\nVictor Osimhen (27, Nigeria) has 233 club games and 139 goals.\n\n#transfers\n\nFollow @transferpacks",
    photo: { author: "", license: "", pageUrl: "" },
    postedAt: "2026-12-14T06:32:56.408Z",
    mediaId: "1",
    permalink: "p",
    ...over,
  }) as PostRecord;

test("threads backfill: picks the lead ids in order, skips -cN card ids, refuses unknown and malformed ids", () => {
  const posts = [rec({ id: "20261214-tp000001", mediaId: "m1" }), rec({ id: "20261214-tp000001-c2", mediaId: "m1" }), rec({ id: "20261215-tpaa64bb" })];
  const { todo, skipped } = pickThreadsPosts(posts, "20261215-tpaa64bb  20261214-tp000001-c2,20261214-tp000001");
  assert.deepEqual(
    todo.map((p) => p.id),
    ["20261215-tpaa64bb", "20261214-tp000001"],
  );
  assert.deepEqual(skipped, ["20261214-tp000001-c2"]);
  assert.throws(() => pickThreadsPosts(posts, "20261216-tp000009"), /no post 20261216-tp000009/);
  assert.throws(() => pickThreadsPosts(posts, "pending"), /not a post id/);
});

test("threads backfill: the text is the template layout rebuilt from the record, within the Threads length", () => {
  const text = threadsTextFromRecord(rec());
  assert.ok(text.length <= 500, `length ${text.length}`);
  assert.match(text, /Victor Osimhen/);
  assert.equal(threadsTextFromRecord(rec()), threadsTextFromRecord(rec()), "the same record always rebuilds the same text");
});

test("repostToThreads: refuses a post already on Threads or deleted; publishes only when reel and cover are served", async () => {
  const log = { info: () => {}, warn: () => {} };
  const creds = { userId: "u", token: "SECRET-TOKEN" };
  const ok = (async (url: string) => new Response(null, { status: 200, headers: { "content-type": url.endsWith(".mp4") ? "video/mp4" : "image/jpeg" } })) as typeof fetch;
  const gone = (async () => new Response(null, { status: 404 })) as typeof fetch;
  await assert.rejects(repostToThreads(rec({ threads: { at: "t", id: "T" } }), { log, creds, urlOf: (p) => p, fetch: ok }), /already on Threads/);
  await assert.rejects(repostToThreads(rec({ deleted: { at: "t", results: [] } }), { log, creds, urlOf: (p) => p, fetch: ok }), /was deleted/);
  await assert.rejects(repostToThreads(rec(), { log, creds, urlOf: (p) => `https://cdn/${p}`, fetch: gone }), /not served/);
  assert.equal(maskToken("bad SECRET-TOKEN in url", "SECRET-TOKEN"), "bad *** in url");
});
