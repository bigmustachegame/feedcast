// Regression tests built from real live posts (story 20261212-32219d and neighbours).
import assert from "node:assert/strict";
import { test } from "node:test";
import { sameStory, sameStoryTitles } from "../src/ingest/cluster.js";
import { filterItems, isListingPage } from "../src/ingest/filter.js";
import { clubTopicRepeat, personRepeat, preRepeat } from "../src/ingest/repeat.js";
import { cleanSource, isDomain } from "../src/ingest/source.js";
import type { PublishedStory, RawItem, Story } from "../src/types.js";
import { attributionIssues } from "../src/write/attribution.js";
import { sourceLine } from "../src/write/caption.js";
import { headlineIssues, summaryNewInfoIssues, thinHeadlineIssues } from "../src/write/style.js";
import { validateCard } from "../src/write/validate.js";

const NOW = new Date("2026-12-12T18:00:00Z");
const item = (title: string, source = "Sky Sports", over: Partial<RawItem> = {}): RawItem => ({
  id: title, feedId: "f", title, summary: "", link: "", source, lang: "en", publishedAt: "2026-12-12T16:00:00Z", trust: 6, kind: "gnews", ...over,
});
const story = (title: string, source = "Sky Sports", over: Partial<Story> = {}): Story => ({
  key: "k", lead: item(title, source), items: [item(title, source)], score: 80, reasons: [], clubs: ["manutd"], tagHint: "report", ...over,
});
const post = (over: Partial<PublishedStory>): PublishedStory => ({
  id: "p", storyKey: "k", headline: "h", titleTokens: [], hashes: [], clubs: [], publishedAt: "2026-12-12T15:00:00Z", mediaId: "m", permalink: "p", caption: "c", ...over,
});

// 1. Junk cluster ---------------------------------------------------------------------------------------------------
test("listing pages and youth junk from story 32219d are filtered; the real item stays", () => {
  const junk: [string, string][] = [
    ["Premier League (KZ) - Confirmed Transfers", "www.footballtransfers.com"],
    ["U19 League confirmed transfers", "www.footballtransfers.com"],
    ["Drukarz Warszawa", "www.footballtransfers.com"],
    ["Koln U19", "www.footballtransfers.com"],
    ["Lunigiana", "www.footballtransfers.com"],
    ["Arsenal transfer list: all transfers in and out", "Sky Sports"],
    ["Koln U19 sign Brazilian striker", "Sky Sports"],
    ["Regional amateur side land free agent", "Sky Sports"],
  ];
  for (const [t, s] of junk) assert.equal(isListingPage({ title: t, source: s }), true, t);
  const real = item("Mauricio Pochettino sends message to Man Utd board", "Metro");
  assert.equal(isListingPage(real), false);
  // a major club keeps its youth stories
  assert.equal(isListingPage({ title: "Arsenal U21 striker signs new contract", source: "Sky Sports" }), false);
  const { kept, stats } = filterItems([real, ...junk.map(([t, s]) => item(t, s))], { now: NOW, maxAgeHours: 24, mixedFeeds: new Set() });
  assert.deepEqual(kept.map((i) => i.title), [real.title]);
  assert.equal(stats.junk, junk.length);
});

test("clustering needs the subject or two specific words: generic words never join items", () => {
  const lead = "Mauricio Pochettino sends message to Man Utd board";
  for (const other of [
    "Premier League (KZ) - Confirmed Transfers",
    "Man Utd confirmed transfers list",
    "Man Utd board confirms latest transfers",
    "Pochettino sacked by Chelsea",
    "Koln U19 confirmed transfers",
  ]) assert.equal(sameStory(item(lead), item(other)), false, other);
  // the same story from another outlet still clusters (two specific words: the first name and surname)
  assert.equal(sameStory(item(lead), item("Mauricio Pochettino message to Man Utd board revealed")), true);
  assert.equal(sameStoryTitles("Endrick joins Arsenal", "Arsenal sign Endrick from Palmeiras"), true);
});

// 2. Duplicate subject ------------------------------------------------------------------------------------------------
test("same person within 18 h is skipped, before and after the LLM; a step-up tag is allowed", () => {
  const earlier = post({ headline: "Pochettino meets Sir Jim Ratcliffe at Carrington", clubs: ["manutd"], publishedAt: "2026-12-12T14:00:00Z" }); // older record: no subject fields
  // before the LLM, from the names in the lead title
  assert.match(preRepeat(story("Mauricio Pochettino sends message to Man Utd board"), [earlier], NOW) ?? "", /pochettino/);
  const rash = post({ headline: "PSG assess Marcus Rashford January transfer decision", clubs: ["psg"], publishedAt: "2026-12-12T14:00:00Z" });
  assert.equal(preRepeat(story("Juventus could revive interest in Lukaku as striker looks to leave in January"), [rash], NOW), undefined, "months and first names are not subjects");
  assert.equal(preRepeat(story("Mbappe ruled out for three weeks", "Sky Sports", { clubs: ["realmadrid"] }), [earlier], NOW), undefined);
  assert.equal(preRepeat(story("Mauricio Pochettino sends message to Man Utd board"), [{ ...earlier, publishedAt: "2026-12-11T20:00:00Z" }], NOW), undefined, "19 h ago is fine");
  assert.equal(preRepeat(story("Pochettino sacked by Man Utd", "Sky Sports", { tagHint: "official" }), [earlier], NOW), undefined, "official step-up is allowed");
  // after the LLM, from subject_person and tag
  const card = (tag: any, person: string | null = "Mauricio Pochettino") => ({ subjectPerson: person, tag });
  assert.ok(personRepeat(card("news"), [earlier], NOW));
  assert.ok(personRepeat(card("report"), [earlier], NOW));
  assert.equal(personRepeat(card("official"), [earlier], NOW), undefined, "earlier tag unknown, official differs");
  assert.equal(personRepeat(card("news", null), [earlier], NOW), undefined);
  const recorded = post({ headline: "Pochettino to join Man Utd", subjectPerson: "Mauricio Pochettino", tag: "transfer", publishedAt: "2026-12-12T12:00:00Z" });
  assert.ok(personRepeat(card("transfer"), [recorded], NOW), "same tag is a repeat even for a step-up tag");
  assert.equal(personRepeat(card("injury"), [recorded], NOW), undefined, "injury differs from transfer");
  assert.ok(personRepeat(card("report"), [recorded], NOW), "a plain tag never passes");
  assert.equal(personRepeat(card("report"), [post({ subjectPerson: "Mauricio Pochettino", tag: "report", publishedAt: "2026-12-11T10:00:00Z" })], NOW), undefined, "more than 18 h ago");
  // a recorded subject is exact: a story that only mentions Ratcliffe is not about Pochettino
  assert.equal(personRepeat(card("news", "Jim Ratcliffe"), [recorded], NOW), undefined);
});

test("same club and topic within 6 h is skipped", () => {
  const earlier = post({ clubs: ["manutd"], tag: "report", subjectClub: "Manchester United", publishedAt: "2026-12-12T15:00:00Z" });
  const s = story("x");
  assert.ok(clubTopicRepeat({ subjectClub: "Man Utd", tag: "report" }, s, [earlier], NOW));
  assert.equal(clubTopicRepeat({ subjectClub: "Man Utd", tag: "injury" }, s, [earlier], NOW), undefined, "other topic");
  assert.equal(clubTopicRepeat({ subjectClub: "Arsenal", tag: "report" }, story("x", "Sky Sports", { clubs: ["arsenal"] }), [earlier], NOW), undefined, "other club");
  assert.equal(clubTopicRepeat({ subjectClub: "Man Utd", tag: "report" }, s, [{ ...earlier, publishedAt: "2026-12-12T10:00:00Z" }], NOW), undefined, "8 h ago");
});

// 3. Source mismatch --------------------------------------------------------------------------------------------------
test("source names: bare domains are mapped or stripped, real names are untouched", () => {
  assert.equal(cleanSource("www.footballtransfers.com"), "FootballTransfers");
  assert.equal(cleanSource("metro.co.uk"), "Metro");
  assert.equal(cleanSource("www.football.london"), "football.london");
  assert.equal(cleanSource("www.acmesport.co.uk"), "Acmesport");
  assert.equal(cleanSource("Sky Sports"), "Sky Sports");
  assert.equal(cleanSource("The Athletic"), "The Athletic");
  assert.equal(isDomain("www.footballtransfers.com"), true);
  assert.equal(isDomain("Sky Sports"), false);
  assert.equal(sourceLine(story("x", "www.footballtransfers.com")), "Source: FootballTransfers");
});

test("the summary may only credit the outlet printed in the source line (or the reporter)", () => {
  const s = story("Mauricio Pochettino sends message to Man Utd board", "www.footballtransfers.com");
  s.items.push(item("Pochettino message to Man Utd board", "Metro.co.uk"));
  const bad = attributionIssues("According to Metro.co.uk, Mauricio Pochettino told the board he wants two midfielders.", s);
  assert.equal(bad.length, 1);
  assert.match(bad[0], /Metro\.co\.uk.*FootballTransfers/);
  assert.deepEqual(attributionIssues("According to FootballTransfers, Pochettino wants two midfielders.", s), []);
  assert.deepEqual(attributionIssues("According to www.footballtransfers.com, Pochettino wants two midfielders.", s), []);
  assert.deepEqual(attributionIssues("Pochettino wants two midfielders, according to the club.", s), []);
  assert.deepEqual(attributionIssues("Pochettino said he wants two midfielders.", s), []);
  assert.equal(attributionIssues("A Sky Sports report says Pochettino wants two midfielders.", s).length, 1);
  assert.deepEqual(attributionIssues("Fabrizio Romano reports Pochettino wants two midfielders.", { ...s, reporter: "Fabrizio Romano" }), []);
  // validateCard enforces it
  const body = "Mauricio Pochettino told the board he wants two midfielders in January.";
  const st = story("Mauricio Pochettino sends message to Man Utd board", "www.footballtransfers.com", { reporter: undefined });
  st.lead.summary = st.items[0].summary = body;
  const card = { headline: "Pochettino sends message to Man Utd board", summary: "Pochettino told the board he wants two midfielders in January, according to Metro.co.uk.", question: "Does Man Utd need two midfielders?", tag: "report", subject_person: "Pochettino", subject_club: "Man Utd" };
  assert.ok(validateCard(card, st, { skipOriginality: true }).issues.some((i) => /credits "Metro\.co\.uk"/.test(i)));
  assert.deepEqual(validateCard({ ...card, summary: card.summary.replace("Metro.co.uk", "FootballTransfers") }, st, { skipOriginality: true }).issues, []);
});

// 4. Vague summary ------------------------------------------------------------------------------------------------------
test("a summary of vague words adds nothing", () => {
  const headline = "Pochettino sends message to Man Utd board";
  const vague = "Mauricio Pochettino has sent a message to the board regarding transfers.";
  assert.equal(summaryNewInfoIssues(headline, vague, ["FootballTransfers"]).length, 1);
  assert.equal(summaryNewInfoIssues(headline, "Pochettino has sent a message to the board about the situation and the future, with a decision on plans expected.", []).length, 1);
  // concrete: number / quote / time / a new name
  assert.deepEqual(summaryNewInfoIssues(headline, "Pochettino told the board he wants two midfielders in January, the Mirror reports.", ["Mirror"]), []);
  assert.deepEqual(summaryNewInfoIssues(headline, 'Pochettino said: "We need a striker before the window shuts", the Mirror reports.', ["Mirror"]), []);
  assert.deepEqual(summaryNewInfoIssues(headline, "Pochettino asked the board to sign Jude Bellingham and Declan Rice this summer, the Mirror reports.", ["Mirror"]), []);
  // an unchanged name from the headline, a first name, or the outlet is not a new fact
  assert.equal(summaryNewInfoIssues(headline, "Mauricio Pochettino has sent a message to the board regarding transfers, Mirror reports.", ["Mirror"]).length, 1);
});

// 5. Thin headline -----------------------------------------------------------------------------------------------------
test("a headline must name the person, not 'player'", () => {
  const h = "Arsenal in talks to sign player according to Fabrizio Romano";
  const attribution = ["Sky Sports", "Fabrizio Romano"];
  assert.equal(thinHeadlineIssues(h, attribution).length, 1);
  assert.ok(headlineIssues(h, "- [Sky Sports] Arsenal in talks to sign player, Fabrizio Romano says", attribution).some((i) => /instead of a name/.test(i)));
  for (const ok of ["Arsenal in talks to sign Endrick", "Chelsea midfielder Caicedo ruled out for a month", "Arsenal target Zubimendi agrees terms"]) assert.deepEqual(thinHeadlineIssues(ok, attribution), [], ok);
  for (const bad of ["Real Madrid chase midfielder", "Chelsea want striker, Fabrizio Romano reports", "Barcelona close in on defender"]) assert.equal(thinHeadlineIssues(bad, attribution).length, 1, bad);
});
