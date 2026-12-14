import assert from "node:assert/strict";
import { test } from "node:test";
import { pickPosts } from "../scripts/tp-yt-post.js";
import type { PostRecord } from "../src/transferpacks/types.js";

const rec = (id: string, postedAt: string, extra: Partial<PostRecord> = {}) => ({ id, postedAt, player: "P", ...extra }) as PostRecord;

test("yt backfill: pending = recent posts without a YouTube id, one per pack reel, oldest first", () => {
  const now = new Date("2026-12-14T16:00:00Z");
  const posts = [
    rec("20261214-tp000002", "2026-12-14T15:00:00Z", { yt: { at: "x", error: "upload limit exceeded (uploadLimitExceeded)" } }),
    rec("20261214-tp000001", "2026-12-14T12:00:00Z", { mediaId: "m1" }),
    rec("20261214-tp000001-c2", "2026-12-14T12:00:00Z", { mediaId: "m1" }),
    rec("20261214-tp000003", "2026-12-14T13:00:00Z", { yt: { at: "x", id: "abc" } }),
    rec("20261214-tp000004", "2026-12-14T14:00:00Z", { deleted: { at: "x" } } as never),
    rec("20261210-tp000005", "2026-12-10T10:00:00Z"),
  ];
  assert.deepEqual(pickPosts(posts, "pending", now).map((p) => p.id), ["20261214-tp000001", "20261214-tp000002"]);
  assert.deepEqual(pickPosts(posts, "20261214-tp000002", now).map((p) => p.id), ["20261214-tp000002"]);
  assert.throws(() => pickPosts(posts, "rm -rf", now), /not a post id/);
});
