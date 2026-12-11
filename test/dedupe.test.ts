import assert from "node:assert/strict";
import { test } from "node:test";
import { clusterItems, sameStoryTokens } from "../src/ingest/cluster.js";
import { canPick, selectStories } from "../src/ingest/select.js";
import { scoreStory } from "../src/ingest/score.js";
import type { PublishedStory, RawItem } from "../src/types.js";
import { sigTokens, sha, fold } from "../src/util/text.js";
import { Store } from "../src/state/store.js";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const NOW = new Date("2026-12-11T12:00:00Z");
const item = (title: string, source = "A", over: Partial<RawItem> = {}): RawItem => ({
  id: sha(fold(title).replace(/[^a-z0-9]+/g, " ").trim()),
  feedId: "t",
  title,
  summary: "",
  link: "",
  source,
  lang: "en",
  publishedAt: new Date(NOW.getTime() - 30 * 60_000).toISOString(),
  trust: 6,
  kind: "rss",
  ...over,
});

test("same story from different outlets clusters, unrelated stories do not", () => {
  const groups = clusterItems([
    item("Arsenal make €12m bid for Brazilian winger Endrick", "Sky"),
    item("Arsenal bid €12m for Endrick, Fabrizio Romano confirms", "BBC"),
    item("Galatasaray sign Mauro Icardi to new contract", "AA"),
    item("Icardi signs new Galatasaray contract, club announce", "Guardian"),
    item("Chelsea face Manchester City in Premier League clash", "BBC"),
  ]);
  assert.equal(groups.length, 3);
  assert.deepEqual(groups.map((g) => g.length).sort(), [1, 2, 2]);
});

test("a shared club name alone does not merge stories", () => {
  assert.equal(sameStoryTokens(sigTokens("Galatasaray sign Victor Osimhen"), sigTokens("Galatasaray appoint new coach Okan Buruk")), false);
});

test("seen items and already published stories are not selected again", () => {
  const a = item("Galatasaray Icardi imzayı attı", "AA", { lang: "tr" });
  const b = item("Fenerbahçe Greenwood için 35 milyon euro teklif etti", "A Spor", { lang: "tr" });
  const base = { now: NOW, minScore: 20, maxPerRun: 5, secondMinScore: 20, maxPerDay: 8 };

  const first = selectStories([a, b], { ...base, seen: new Set(), published: [] });
  assert.equal(first.eligible.length, 2);

  // 1. hash already seen
  const seen = selectStories([a, b], { ...base, seen: new Set([a.id]), published: [] });
  assert.deepEqual(seen.eligible.map((s) => s.lead.id), [b.id]);

  // 2. same story re-reported with different wording an hour later
  const pub: PublishedStory = {
    id: "x", storyKey: "k", headline: "h", titleTokens: [sigTokens(a.title)], hashes: [a.id], clubs: ["galatasaray"],
    publishedAt: new Date(NOW.getTime() - 3_600_000).toISOString(), mediaId: "m", permalink: "p", caption: "c",
  };
  const rewording = item("Galatasaray'da Icardi imzayı attı! Yeni sözleşme resmen açıklandı", "Sporx", { lang: "tr" });
  const dup = selectStories([rewording, b], { ...base, seen: new Set(), published: [pub] });
  assert.deepEqual(dup.eligible.map((s) => s.lead.id), [b.id]);
  assert.ok(dup.dropped.some((d) => d.why.startsWith("same story")));
});

test("daily cap and per-run limit", () => {
  const items = [item("Galatasaray Icardi imzayı attı"), item("Fenerbahçe Greenwood teklif etti")];
  const published: PublishedStory[] = Array.from({ length: 7 }, (_, i) => ({
    id: `p${i}`, storyKey: `k${i}`, headline: "h", titleTokens: [[`zz${i}`]], hashes: [`h${i}`], clubs: [], publishedAt: NOW.toISOString(), mediaId: "m", permalink: "p", caption: "c",
  }));
  const sel = selectStories(items, { now: NOW, seen: new Set(), published, minScore: 0, maxPerRun: 2, secondMinScore: 0, maxPerDay: 8 });
  assert.equal(sel.remainingToday, 1);
  assert.equal(sel.limit, 1);
  const full = selectStories(items, { now: NOW, seen: new Set(), published: [...published, { ...published[0], id: "p8" }], minScore: 0, maxPerRun: 2, secondMinScore: 0, maxPerDay: 8 });
  assert.equal(full.limit, 0);
});

test("canPick: second story needs a higher score and a different club", () => {
  const hi = scoreStory([item("Galatasaray here we go Icardi official signing", "AA")], { now: NOW });
  const same = scoreStory([item("Galatasaray bid for Osimhen agreed", "AA")], { now: NOW });
  assert.equal(canPick(same, [hi], { minScore: 1, secondMinScore: 1 }).ok, false);
  const low = { ...scoreStory([item("Arsenal interest in winger")], { now: NOW }), score: 60 };
  assert.equal(canPick(low, [hi], { minScore: 55, secondMinScore: 75 }).ok, false);
  assert.equal(canPick({ ...low, score: 80 }, [hi], { minScore: 55, secondMinScore: 75 }).ok, true);
});

test("scoring: here we go / Turkish club outrank generic news", () => {
  const hwg = scoreStory([item("Fabrizio Romano: Here we go! Galatasaray agree deal for Osimhen, medical tomorrow")], { now: NOW });
  const meh = scoreStory([item("Wolves discuss midfield options")], { now: NOW });
  assert.ok(hwg.score > meh.score + 50, `${hwg.score} vs ${meh.score}`);
  assert.equal(hwg.tagHint, "hereWeGo");
  assert.equal(hwg.reporter, "Fabrizio Romano");
});

test("Store: seen is pruned after 7 days, published appends once", () => {
  const store = new Store(mkdtempSync(join(tmpdir(), "ftb-test-")));
  store.markSeen(["old"], new Date(NOW.getTime() - 8 * 86_400_000));
  store.markSeen(["new"], NOW);
  assert.deepEqual(Object.keys(store.seen()), ["new"]);
  const rec: PublishedStory = { id: "a", storyKey: "k", headline: "h", titleTokens: [], hashes: [], clubs: [], publishedAt: NOW.toISOString(), mediaId: "m", permalink: "p", caption: "c" };
  store.appendPublished(rec);
  assert.throws(() => store.appendPublished(rec));
});
