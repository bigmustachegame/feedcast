import assert from "node:assert/strict";
import { test } from "node:test";
import { ageOn, careerTotals, extractInfobox, infoboxParams, parseSeniorCareer, plainWikitext } from "../src/data/playerStats.js";

const WIKI = `{{Short description|Footballer}}
{{Infobox football biography
| name = Sample Player
| birth_date = {{birth date and age|1999|6|10|df=y}}<ref name="x">{{cite web |url=https://e.org |title=a|b}}</ref>
| years1 = 2017–2018 | clubs1 = [[Sporting CP B]] | caps1 = 12 | goals1 = 7
| years2 = 2018–2019 | clubs2 = [[Lille OSC|Lille]] | caps2 = 26 | goals2 = 8
| years3 = 2019–2024 | clubs3 = [[AC Milan]] | caps3 = 200<ref>x</ref> | goals3 = 60
| years4 = 2022–2023 | clubs4 = → [[FC Example]] (loan) | caps4 = 30 | goals4 = 4
| years5 = 2022–2023 | clubs5 = → [[FC Example]] (loan) | caps5 = 30 | goals5 = 4
| years6 = 2024– | clubs6 = [[Galatasaray S.K. (football)|Galatasaray]] | caps6 = 8 | goals6 = 2
| years7 = 2024– | clubs7 = [[Reserves]] | caps7 = ? | goals7 =
| national_years1 = 2021– | national_team1 = [[Portugal national football team|Portugal]] | national_caps1 = 51 | national_goals1 = 6
}}
'''Sample Player''' is a footballer.`;

test("infobox is brace-matched and params ignore pipes inside links and templates", () => {
  const box = extractInfobox(WIKI);
  assert.ok(box.startsWith("{{Infobox football biography") && box.endsWith("}}"));
  const p = infoboxParams(box);
  assert.equal(p.name, "Sample Player");
  assert.equal(p.clubs2, "[[Lille OSC|Lille]]");
});

test("senior career rows are parsed, national team rows are not", () => {
  const rows = parseSeniorCareer(WIKI);
  assert.equal(rows.length, 7);
  assert.deepEqual(rows[2], { years: "2019–2024", club: "AC Milan", apps: 200, goals: 60, loan: false });
  assert.equal(rows[3].loan, true);
  assert.equal(rows[3].club, "FC Example (loan)");
});

test("totals sum club rows, skip empty rows and exact duplicates, count a loan once", () => {
  const t = careerTotals(parseSeniorCareer(WIKI));
  assert.equal(t.apps, 12 + 26 + 200 + 30 + 8);
  assert.equal(t.goals, 7 + 8 + 60 + 4 + 2);
  assert.deepEqual(t.skipped.map((s) => s.why).sort(), ["duplicate row", "no appearances listed"]);
});

test("throughClub ignores the rows after that club", () => {
  const t = careerTotals(parseSeniorCareer(WIKI), { throughClub: "AC Milan" });
  // the loan rows come after Milan in this sample, so they are left out too
  assert.equal(t.apps, 12 + 26 + 200);
  assert.equal(t.goals, 7 + 8 + 60);
  assert.equal(t.skipped.filter((s) => s.why === "after AC Milan").length, 4);
});

test("plainWikitext strips links, refs and templates", () => {
  assert.equal(plainWikitext("[[Lille OSC|Lille]]<ref name=a>x</ref> {{small|(b)}}"), "Lille");
});

test("age is counted from the birth date", () => {
  assert.equal(ageOn("1999-06-10", new Date("2026-12-13T00:00:00Z")), 27);
  assert.equal(ageOn("1999-06-10", new Date("2026-06-09T00:00:00Z")), 26);
});

// --- age, height and the stats row: only trustworthy numbers reach the card ---------------------------------------------

import { bestClaim, cardStats, infoboxBirthDate, infoboxHeightCm, plausibleCareer, reconcileAgeHeight, wikidataHeightCm } from "../src/data/playerStats.js";

test("infobox birth date templates", () => {
  assert.equal(infoboxBirthDate("{{birth date and age|1999|3|7|df=y}}"), "1999-03-07");
  assert.equal(infoboxBirthDate("{{Birth date and age|df=yes|1999|03|07}}<ref>x</ref>"), "1999-03-07");
  assert.equal(infoboxBirthDate("{{bda|1998|12|29}}"), "1998-12-29");
  assert.equal(infoboxBirthDate("7 March 1999"), undefined);
});

test("infobox height in m, cm, ft/in and convert", () => {
  assert.equal(infoboxHeightCm("{{height|m=1.91}}"), 191);
  assert.equal(infoboxHeightCm("{{height|cm=188}}<ref>a</ref>"), 188);
  assert.equal(infoboxHeightCm("{{height|ft=6|in=2}}"), 188);
  assert.equal(infoboxHeightCm("{{convert|1.85|m|ftin|abbr=on}}"), 185);
  assert.equal(infoboxHeightCm("1.80 m"), 180);
});

test("wikidata: preferred rank wins, deprecated never, only metre / centimetre heights", () => {
  const c = (rank: string, value: unknown) => ({ rank, mainsnak: { datavalue: { value } } });
  assert.equal(bestClaim([c("normal", "a"), c("preferred", "b")])?.mainsnak?.datavalue?.value, "b");
  assert.equal(bestClaim([c("deprecated", "x"), c("normal", "a")])?.mainsnak?.datavalue?.value, "a");
  assert.equal(wikidataHeightCm({ amount: "+1.88", unit: "http://www.wikidata.org/entity/Q11573" }), 188);
  assert.equal(wikidataHeightCm({ amount: "+188", unit: "http://www.wikidata.org/entity/Q174728" }), 188);
  assert.equal(wikidataHeightCm({ amount: "+6.2", unit: "http://www.wikidata.org/entity/Q3710" }), undefined);
});

test("a wrong Wikidata value (age 127, 158 cm, as on the Araújo card) loses to the Wikipedia infobox", () => {
  const today = new Date("2026-12-13T00:00:00Z");
  // Wikidata with a wrong birth year and a wrong height: Wikipedia's 1999-03-07 and 1.91 m are used
  const r = reconcileAgeHeight({ birthDate: "1999-03-07", heightCm: 191 }, { birthDate: "1899-03-07", heightCm: 158 }, today);
  assert.equal(r.age, 27);
  assert.equal(r.heightCm, 191);
  assert.ok(r.notes.some((n) => n.includes("age 127")));
  // nothing trustworthy at all: the stat is left out, not guessed
  const none = reconcileAgeHeight({}, { birthDate: "1899-03-07", heightCm: 120 }, today);
  assert.equal(none.age, undefined);
  assert.equal(none.heightCm, undefined);
  assert.deepEqual(cardStats({ career: { apps: 235, goals: 24, rows: [], skipped: [] }, age: none.age, heightCm: none.heightCm }).map((s) => s.label), ["MATCHES", "GOALS"]);
});

test("stats row leaves out implausible values", () => {
  assert.equal(plausibleCareer({ apps: 0, goals: 0 }), false);
  assert.equal(plausibleCareer({ apps: 10, goals: 40 }), false);
  assert.equal(plausibleCareer({ apps: 235, goals: 24 }), true);
  const s = cardStats({ career: { apps: 235, goals: 24, rows: [], skipped: [] }, age: 127, heightCm: 158 });
  assert.deepEqual(s, [
    { value: 235, label: "MATCHES" },
    { value: 24, label: "GOALS" },
    { value: 158, label: "CM" },
  ]);
});
