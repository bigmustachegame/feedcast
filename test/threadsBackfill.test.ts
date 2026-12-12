import assert from "node:assert/strict";
import { test } from "node:test";
import { pendingBackfill, threadsPartsFromCaption, threadsTextFor } from "../src/publish/threadsBackfill.js";
import type { PublishedStory } from "../src/types.js";

const rec = (over: Partial<PublishedStory>): PublishedStory => ({
  id: "20261212-aaaaaa",
  storyKey: "k",
  headline: "Club sign striker",
  titleTokens: [],
  hashes: [],
  clubs: ["barcelona"],
  publishedAt: "2026-12-12T10:00:00.000Z",
  mediaId: "1",
  permalink: "https://www.instagram.com/p/x/",
  caption: "",
  ...over,
});

test("backfill picks records without a Threads post id, oldest first; a failed attempt is retried", () => {
  const picked = pendingBackfill([
    rec({ id: "c", publishedAt: "2026-12-12T12:00:00.000Z" }),
    rec({ id: "a", publishedAt: "2026-12-12T10:00:00.000Z", threads: { at: "t", id: "123", permalink: "p" } }),
    rec({ id: "b", publishedAt: "2026-12-12T11:00:00.000Z", threads: { at: "t", error: "boom" } }),
    rec({ id: "d", publishedAt: "2026-12-12T09:00:00.000Z" }),
  ]);
  assert.deepEqual(
    picked.map((r) => r.id),
    ["d", "b", "c"],
  );
});

const caption = (...paras: string[]) => paras.join("\n\n");

test("threads text from a current caption: headline, summary, question, hashtags, source and credit", () => {
  const r = rec({
    caption: caption(
      "Club sign striker",
      "Sources say the deal is close.",
      "Will the striker shine? Tell us in the comments and follow for every transfer update.",
      "#Barcelona #Striker #LaLiga",
      "Source: BBC Sport\nPhoto: Jane Doe (CC BY-SA 4.0)",
    ),
  });
  assert.equal(
    threadsTextFor(r),
    "Club sign striker\n\nSources say the deal is close.\n\nWill the striker shine?\n\n#Barcelona #Striker #LaLiga\n\nSource: BBC Sport\nPhoto: Jane Doe (CC BY-SA 4.0)",
  );
});

test("threads text from the older caption layout (source before the question, no hashtags)", () => {
  const r = rec({
    subjectClub: "Chelsea",
    caption: caption(
      "Club sign striker",
      "Sources say the deal is close.",
      "Source: Sports Illustrated\nPhoto: Bryan Berlin, CC BY-SA 4.0, Wikimedia Commons",
      "Will the striker shine? Tell us in the comments and follow for every transfer update.",
    ),
  });
  const parts = threadsPartsFromCaption(r);
  assert.ok(parts);
  assert.equal(parts.question, "Will the striker shine?");
  assert.equal(parts.source, "Source: Sports Illustrated");
  assert.equal(parts.credit, "Photo: Bryan Berlin, CC BY-SA 4.0, Wikimedia Commons");
  assert.match(threadsTextFor(r) ?? "", /^Club sign striker\n\nSources say the deal is close\.\n\nWill the striker shine\?\n\n#Chelsea\n\n/);
});

test("a caption without the expected shape gives no text (skipped, not guessed)", () => {
  assert.equal(threadsTextFor(rec({ caption: "Club sign striker\n\nJust some text" })), null);
  assert.equal(threadsTextFor(rec({ caption: "Other headline\n\nx\n\ny? Tell us in the comments and follow for every transfer update.\n\nSource: A" })), null);
});
