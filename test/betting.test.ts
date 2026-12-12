import assert from "node:assert/strict";
import { test } from "node:test";
import { containsBetting, filterItems } from "../src/ingest/filter.js";
import type { RawItem, Story } from "../src/types.js";
import { validateCard } from "../src/write/validate.js";

const item = (title: string, over: Partial<RawItem> = {}): RawItem => ({
  id: title,
  feedId: "t",
  title,
  summary: "",
  link: "",
  source: "Test",
  lang: "en",
  publishedAt: new Date().toISOString(),
  trust: 5,
  kind: "rss",
  ...over,
});

test("containsBetting flags betting, gambling and promo content", () => {
  const bad = [
    "Best betting sites for the Premier League",
    "Arsenal v Chelsea odds and predictions",
    "Casino bonus: Man Utd fans offered free bet",
    "Sponsored: new kit launch",
    "Use promo code GOAL10 to sign up",
    "Online gambling ban widens",
    "Bet365 shirt deal",
    "Sky Bet Super 6 jackpot",
    "bookmakers slash Haaland price",
    "Canli bahis oranlari",
    "Paddy Power offer for Saturday",
    "Tipsters pick the weekend accumulator",
  ];
  for (const t of bad) assert.equal(containsBetting(t), true, t);
});

test("containsBetting does not flag normal football news", () => {
  const ok = [
    "Arsenal make bid for Brazilian winger",
    "Better results expected under Alonso",
    "Beth Mead returns for Arsenal Women",
    "Fabrizio Romano reports Real Madrid interested in Haaland",
    "Bethlehem-born striker joins Brighton",
    "Barcelona open talks with Olmo over new contract",
    "Chelsea sign Endrick on five-year deal",
  ];
  for (const t of ok) assert.equal(containsBetting(t), false, t);
});

test("filterItems drops betting items, including via snippet or source name", () => {
  const now = new Date();
  const items = [
    item("Haaland stays at Manchester City"),
    item("Haaland signs new contract", { summary: "Check the latest odds on his next goal" }),
    item("Messi transfer latest", { source: "Betano Blog" }),
    item("Transfer news round-up", { summary: "Casino partner announced" }),
  ];
  const { kept, stats } = filterItems(items, { now, maxAgeHours: 12, mixedFeeds: new Set() });
  assert.deepEqual(kept.map((i) => i.title), ["Haaland stays at Manchester City"]);
  assert.equal(stats.betting, 3);
});

test("generated cards with betting content are rejected", () => {
  const lead = item("Arsenal agree fee for Zubimendi, Fabrizio Romano reports");
  const story = { key: "k", lead, items: [lead], score: 80, reasons: [], clubs: ["arsenal"], tagHint: "transfer" } as Story;
  const raw = {
    headline: "Arsenal agree fee for Zubimendi",
    summary: "Arsenal agree fee for Zubimendi, Fabrizio Romano reports, and bookmakers have cut the odds on the deal.",
    question: "Would this be a good deal for Arsenal?",
    tag: "transfer",
    subject_person: null,
    subject_club: "Arsenal",
  };
  const v = validateCard(raw, story);
  assert.ok(v.issues.some((i) => /betting/.test(i)), v.issues.join("|"));
  assert.equal(v.card, undefined);
});
