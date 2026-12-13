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
