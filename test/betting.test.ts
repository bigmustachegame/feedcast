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
  lang: "tr",
  publishedAt: new Date().toISOString(),
  trust: 5,
  kind: "rss",
  ...over,
});

test("containsBetting flags Turkish and English betting/promo content", () => {
  const bad = [
    "Galatasaray maçı için canlı bahis oranları",
    "Fenerbahçe - Beşiktaş iddaa tahminleri",
    "Best betting sites for the Premier League",
    "Arsenal v Chelsea odds and predictions",
    "Casino bonus: Man Utd fans offered free bet",
    "Sponsor tanıtımı: yeni forma",
    "Use promo code GOAL10 to sign up",
    "Online KUMAR yasağı genişliyor",
    "Bet365 shirt deal",
    "BAHİS şirketi reklamı",
    "Sky Bet Super 6 jackpot",
    "bookmakers slash Haaland price",
  ];
  for (const t of bad) assert.equal(containsBetting(t), true, t);
});

test("containsBetting does not flag normal football news", () => {
  const ok = [
    "Galatasaray Icardi ile yeni sözleşme imzaladı",
    "Arsenal make bid for Brazilian winger",
    "Better results expected under Alonso",
    "Beth Mead returns for Arsenal Women",
    "Fabrizio Romano: Here we go for the Bethlehem-born striker",
    "Süper Lig'de iddia edilen transfer",
    "Hatayspor'da promosyon yok, takım küme düştü".replace("promosyon yok, ", ""),
  ];
  for (const t of ok) assert.equal(containsBetting(t), false, t);
});

test("filterItems drops betting items, including via snippet or source name", () => {
  const now = new Date();
  const items = [
    item("Icardi Galatasaray'da kaldı"),
    item("Haaland yeni sözleşme imzaladı", { summary: "Check the latest odds on his next goal" }),
    item("Messi transferi için son durum", { source: "Betano Blog" }),
    item("Transfer gündemi", { summary: "Casino partner announced" }),
  ];
  const { kept, stats } = filterItems(items, { now, maxAgeHours: 12, mixedFeeds: new Set() });
  assert.deepEqual(kept.map((i) => i.title), ["Icardi Galatasaray'da kaldı"]);
  assert.equal(stats.betting, 3);
});

test("generated cards with betting content are rejected", () => {
  const story = {
    key: "k",
    lead: item("Galatasaray Icardi sözleşme imzaladı"),
    items: [item("Galatasaray Icardi sözleşme imzaladı")],
    score: 80,
    reasons: [],
    clubs: ["galatasaray"],
    tagHint: "official",
  } as Story;
  const raw = {
    headline: "Icardi sözleşme imzaladı",
    summary: "Galatasaray Icardi ile sözleşme imzaladı, bahis siteleri oranları değiştirdi.",
    caption: "Galatasaray Icardi ile sözleşme imzaladı. Sizce doğru karar mı?",
    hashtags: ["#icardi", "#galatasaray", "#transfer"],
    tag: "official",
  };
  const v = validateCard(raw, story);
  assert.ok(v.issues.some((i) => /betting/.test(i)), v.issues.join("|"));
  assert.equal(v.card, undefined);
});
