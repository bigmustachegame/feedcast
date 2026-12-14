import assert from "node:assert/strict";
import { test } from "node:test";
import { pickTgPosts, reelFileName } from "../scripts/tp-tg-post.js";
import type { PostRecord } from "../src/transferpacks/types.js";

const rec = (id: string, postedAt: string, extra: Record<string, unknown> = {}) => ({ id, postedAt, player: "P", key: id, ...extra }) as PostRecord;

test("telegram: pending = recent unsent reels, one per deal and per pack, oldest first", () => {
  const now = new Date("2026-12-14T16:00:00Z");
  const posts = [
    rec("20261214-tp000001", "2026-12-14T11:00:00Z", { key: "osimhen>manutd", mediaId: "m1" }),
    rec("20261214-tp000001-c2", "2026-12-14T11:00:00Z", { key: "jashari>manutd", mediaId: "m1" }),
    rec("20261214-tp000002", "2026-12-14T13:00:00Z", { key: "v|osimhen>manutd", mediaId: "m2" }),
    rec("20261214-tp000003", "2026-12-14T14:00:00Z", { key: "k|jae>fenerbahce", mediaId: "m3", tg: { at: "x", messageId: 5 } }),
    rec("20261214-tp000004", "2026-12-14T15:00:00Z", { key: "leao>psg", mediaId: "m4" }),
    rec("20261210-tp000005", "2026-12-10T15:00:00Z", { key: "old>x", mediaId: "m5" }),
  ];
  assert.deepEqual(pickTgPosts(posts, "pending", now).map((p) => p.id), ["20261214-tp000001", "20261214-tp000004"]);
  assert.deepEqual(pickTgPosts(posts, "20261214-tp000003", now).map((p) => p.id), ["20261214-tp000003"]);
});

test("telegram: file name is players and buying club", () => {
  const posts = [
    rec("20261214-tp000001", "x", { player: "Victor Osimhen", toClub: "Manchester United" }),
    rec("20261214-tp000001-c2", "x", { player: "Ardon Jashari", toClub: "Manchester United" }),
  ];
  assert.equal(reelFileName(posts[0], posts), "victor-osimhen-ardon-jashari-manchester-united.mp4");
  assert.equal(reelFileName(rec("a", "x", { player: "Kim Min-jae", toClub: "Fenerbahçe" }), []), "kim-min-jae-fenerbahce.mp4");
});

test("TP_HOLD: all or listed networks are held", async () => {
  const { held } = await import("../src/transferpacks/pipeline.js");
  assert.equal(held("instagram", { TP_HOLD: "all" }), true);
  assert.equal(held("threads", { TP_HOLD: "instagram, youtube" }), false);
  assert.equal(held("youtube", { TP_HOLD: "instagram, youtube" }), true);
  assert.equal(held("instagram", {}), false);
});
