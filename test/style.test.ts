import assert from "node:assert/strict";
import { test } from "node:test";
import type { RawItem, Story } from "../src/types.js";
import { headlineIssues, looksEnglish, questionIssues, toneIssues } from "../src/write/style.js";

// The corpus is what the writer was shown (see sourceBlock in prompt.ts).
const CORPUS = [
  "- [Sky Sports, 2026-12-11T10:00:00Z] Real Madrid interested in Haaland, Arsenal agree €60m fee for Zubimendi",
  "- [BBC, 2026-12-11T10:05:00Z] Barcelona open talks with Olmo over new contract, Mbappé ruled out for three weeks",
  "- [Guardian, 2026-12-11T10:10:00Z] Man City star gets Spanish hook after Haaland shock, bombshell for Arsenal",
].join("\n");

test("good news-app headlines pass", () => {
  for (const h of [
    "Real Madrid interested in Haaland",
    "Arsenal agree €60m fee for Zubimendi",
    "Barcelona open talks with Olmo over new contract",
    "Mbappé ruled out for three weeks",
  ]) {
    assert.deepEqual(headlineIssues(h, CORPUS), [], h);
  }
});

test("clickbait headlines are rejected", () => {
  const bad: [string, RegExp][] = [
    ["Man City star gets Spanish hook!", /exclamation|hype/],
    ["Bombshell!", /hype|exclamation/],
    ["You won't believe what Haaland did", /hype|teaser/],
    ["Shock move", /hype/],
    ["Arsenal agree fee for Zubimendi — and it is huge", /dash|hype/],
    ["Is Haaland leaving Manchester City?", /question/],
    ["Here's why Arsenal want Zubimendi", /hype|teaser/],
    ["Club agrees deal for player", /name a player|source/],
  ];
  for (const [h, why] of bad) {
    const issues = headlineIssues(h, CORPUS);
    assert.ok(issues.length > 0, `should reject: ${h}`);
    assert.ok(issues.some((i) => why.test(i)), `${h}: ${issues.join(" | ")}`);
  }
});

test("headline names must come from the source", () => {
  assert.ok(headlineIssues("Chelsea agree fee for Zubimendi", CORPUS).some((i) => /Chelsea/.test(i)));
  assert.ok(headlineIssues("Arsenal agree €80m fee for Zubimendi", CORPUS).some((i) => /"80"/.test(i)));
});

test("summary and question: tone rules and question format", () => {
  assert.deepEqual(toneIssues("summary", "Real Madrid have made contact over Haaland, Sky Sports reports."), []);
  assert.ok(toneIssues("summary", "A stunning move that could reshape the landscape!").length >= 2);
  assert.ok(toneIssues("summary", "Arsenal have agreed a fee, which is a game-changer").length >= 1);
  assert.deepEqual(questionIssues("Would this be a good signing for Arsenal?"), []);
  assert.ok(questionIssues("What a deal!").length >= 1);
  assert.ok(questionIssues("Would this be a good signing for Arsenal? Or not?").length >= 1);
});

test("looksEnglish", () => {
  assert.equal(looksEnglish("Arsenal have agreed a fee with the club for the player."), true);
  assert.equal(looksEnglish("Galatasaray yönetimi teknik direktörle yeni sözleşme için anlaştı."), false);
});

test("a post without a photo cannot be rendered (typographic is preview-only)", async () => {
  const { renderCard, loadBrand } = await import("../src/render/card.js");
  const base = { tag: "report" as const, headline: "Real Madrid interested in Haaland", summary: "Real Madrid have made contact, Sky Sports reports.", sourceLine: "Source: Sky Sports", brand: loadBrand() };
  await assert.rejects(renderCard(base), /needs a photo/);
  assert.ok((await renderCard({ ...base, allowTypographic: true })).length > 10_000);
});
