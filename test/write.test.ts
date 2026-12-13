import assert from "node:assert/strict";
import { test } from "node:test";
import type { RawItem, Story } from "../src/types.js";
import { existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { capitalWords, groundingIssues } from "../src/write/ground.js";
import { looksEnglish, quoteIssues, summaryNewInfoIssues } from "../src/write/style.js";
import { mockProvider } from "../src/write/mock.js";
import { cloudflareProvider, geminiProvider, ParseError, parseJsonText } from "../src/write/providers.js";
import { validateCard, tagFor, voiceoverIssues } from "../src/write/validate.js";
import { CARD_JSON_SCHEMA, GEMINI_CARD_SCHEMA, SYSTEM_PROMPT } from "../src/write/prompt.js";
import { buildCaption, buildHashtags, sourceLine } from "../src/write/caption.js";
import { writeCard } from "../src/write/writer.js";

const it = (title: string, over: Partial<RawItem> = {}): RawItem => ({
  id: title, feedId: "t", title, summary: "", link: "", source: "Football365", lang: "en", publishedAt: "2026-12-11T10:00:00Z", trust: 6, kind: "gnews", ...over,
});
const story = (title: string, tagHint: Story["tagHint"] = "report", summary = ""): Story => ({
  key: "k", lead: it(title, { summary }), items: [it(title, { summary })], score: 80, reasons: [], clubs: ["arsenal"], reporter: "Fabrizio Romano", tagHint,
});
const good = {
  headline: "Arsenal make €12m bid for Endrick",
  summary: "Fabrizio Romano reports that Arsenal have bid €12m for Endrick. The offer is a loan until June, with no official statement yet.",
  question: "Would Endrick be a good signing for Arsenal?",
  tag: "report",
  subject_person: "Endrick",
  subject_club: "Arsenal",
};
const S = story("Arsenal make €12m bid for Endrick as Fabrizio Romano confirms Gunners move");

test("validateCard accepts a grounded English card and builds exactly 5 hashtags in code", () => {
  const v = validateCard(good, S);
  assert.deepEqual(v.issues, []);
  assert.equal(v.card?.subjectPerson, "Endrick");
  assert.equal(v.card?.tag, "report");
  assert.deepEqual(v.card?.hashtags, ["#Arsenal", "#Endrick", "#PremierLeague", "#transfernews", "#football"]);
  // The model cannot smuggle hashtags in: the schema has no hashtag field and the text rejects them.
  assert.ok(validateCard({ ...good, summary: "Arsenal have bid €12m for Endrick, Fabrizio Romano reports. #transfer" }, S).issues.some((i) => /hashtags/.test(i)));
});

test("validateCard rejects invented numbers and names", () => {
  const badNum = validateCard({ ...good, summary: "Fabrizio Romano reports that Arsenal have bid €45m for Endrick." }, S);
  assert.ok(badNum.issues.some((i) => i.includes('"45"')), badNum.issues.join("|"));
  const badName = validateCard({ ...good, summary: "Fabrizio Romano reports that Arsenal talked to Mikel Arteta about Endrick. There is no statement yet." }, S);
  assert.ok(badName.issues.some((i) => i.includes("Arteta")), badName.issues.join("|"));
});

test("validateCard enforces length, question, language, tone and no emoji", () => {
  assert.ok(validateCard({ ...good, headline: "Arsenal ".repeat(10) + "Endrick" }, S).issues.some((i) => /headline is \d+ characters/.test(i)));
  assert.ok(validateCard({ ...good, question: "Arsenal made a bid." }, S).issues.some((i) => /question/.test(i)));
  assert.ok(validateCard({ ...good, headline: "Arsenal bid for Endrick 🚨" }, S).issues.some((i) => /emoji/.test(i)));
  assert.ok(validateCard({ ...good, headline: "Shock Arsenal bid for Endrick!" }, S).issues.some((i) => /exclamation|hype/.test(i)));
  assert.ok(validateCard({ ...good, summary: "Arsenal have bid €12m for Endrick — Fabrizio Romano reports the news." }, S).issues.some((i) => /dash/.test(i)));
  const tr = validateCard({ ...good, summary: "Arsenal Endrick için teklif yaptı ve oyuncunun kulübü cevap verecek." }, S);
  assert.ok(tr.issues.some((i) => /English/.test(i)), tr.issues.join("|"));
});

test("the headline must not copy a source headline", () => {
  const v = validateCard({ ...good, headline: "Arsenal make €12m bid for Endrick as Fabrizio Romano confirms Gunners move" }, S);
  assert.ok(v.issues.some((i) => /copies|characters/.test(i)));
});

test("tags are downgraded when the source does not support them", () => {
  assert.equal(tagFor("official", S), "report");
  assert.equal(tagFor("transfer", S), "report");
  assert.equal(tagFor("injury", S), "news");
  assert.equal(tagFor("match", S), "news");
  assert.equal(tagFor("report", S), "report");
  assert.equal(tagFor("transfer", story("Arsenal agree fee for Endrick, medical on Monday", "transfer")), "transfer");
  assert.equal(tagFor("injury", story("Saka ruled out for three weeks with hamstring injury", "injury")), "injury");
});

test("OFFICIAL tag needs a real announcement in a single item, not words spread over items", () => {
  const split: Story = { ...S, items: [it("Galatasaray officially interested in winger"), it("Club announce new stadium plan")] };
  assert.equal(tagFor("official", split), "report");
  assert.equal(tagFor("official", story("OFFICIAL: Chelsea sign Endrick", "official")), "official");
  assert.equal(tagFor("official", story("Chelsea complete the signing of Endrick", "official")), "official");
  assert.equal(tagFor("official", story("Chelsea want Endrick and are monitoring his situation")), "report");
});

test("grounding helpers", () => {
  assert.deepEqual(capitalWords("Today Arsenal made a move. Endrick may go to London?"), ["Arsenal", "London"]);
  assert.deepEqual(groundingIssues(["Arsenal bid €12m"], "Arsenal bid €12m"), []);
  assert.deepEqual(groundingIssues(["Arsenal bid €12.5m"], "Arsenal bid €12,5m"), []);
  assert.equal(groundingIssues([{ text: "Chelsea bid for Endrick", includeFirst: true }], "Arsenal bid for Endrick").length, 1);
});

test("hashtags: club, player, league, topic by card tag, #football (5, no duplicates, none from the LLM)", () => {
  const base = { tag: "report" as const, subjectClub: "Man City", subjectPerson: "Erling Haaland" };
  assert.deepEqual(buildHashtags(base, { clubs: [] }), ["#ManchesterCity", "#ErlingHaaland", "#PremierLeague", "#transfernews", "#football"]);
  const topics = { transfer: "#transfernews", report: "#transfernews", injury: "#injurynews", match: "#matchday", official: "#transfers", news: "#footballnews" } as const;
  for (const [tag, topic] of Object.entries(topics)) assert.equal(buildHashtags({ ...base, tag: tag as keyof typeof topics }, { clubs: [] })[3], topic, tag);
  assert.deepEqual(buildHashtags({ tag: "injury", subjectClub: null, subjectPerson: "Kylian Mbappé" }, { clubs: ["realmadrid"] }), ["#RealMadrid", "#KylianMbappe", "#LaLiga", "#injurynews", "#football"]);
  for (const [club, league] of [["Juventus", "#SerieA"], ["Bayern Munich", "#Bundesliga"], ["PSG", "#Ligue1"], ["Galatasaray", "#SuperLig"]] as const) {
    assert.equal(buildHashtags({ tag: "news", subjectClub: club, subjectPerson: null }, { clubs: [] }).includes(league), true, club);
  }
});

test("hashtags: a match story names its competition; empty slots take the second club, then generic football tags; never a duplicate", () => {
  // Champions League named in the card text wins for a match story
  assert.equal(buildHashtags({ tag: "match", subjectClub: "Barcelona", subjectPerson: null, headline: "Barcelona beat Paris in the Champions League" }, { clubs: [] })[1], "#ChampionsLeague");
  // ...but a transfer story at a club keeps the club's league
  assert.equal(buildHashtags({ tag: "report", subjectClub: "Barcelona", subjectPerson: null, headline: "Barcelona want a Champions League striker" }, { clubs: [] })[1], "#LaLiga");
  // no player: the second club fills the slot
  assert.deepEqual(buildHashtags({ tag: "report", subjectClub: "Arsenal", subjectPerson: null }, { clubs: ["arsenal", "chelsea"] }), ["#Arsenal", "#Chelsea", "#PremierLeague", "#transfernews", "#football"]);
  // no club, no league, no player: only relevant generic tags, no duplicates
  const bare = buildHashtags({ tag: "news", subjectClub: null, subjectPerson: null }, { clubs: [] });
  assert.deepEqual(bare, ["#footballnews", "#football", "#soccer", "#soccernews", "#worldfootball"]);
  // a competition named only in the source fills the league slot
  assert.equal(buildHashtags({ tag: "report", subjectClub: null, subjectPerson: "Erling Haaland" }, { clubs: [], items: [{ title: "Haaland wanted in the Bundesliga", summary: "" }] }).includes("#Bundesliga"), true);
  for (const t of [bare, buildHashtags({ tag: "official", subjectClub: "PSV", subjectPerson: "Kevin De Bruyne" }, { clubs: ["psv"] })]) {
    assert.equal(new Set(t.map((x) => x.toLowerCase())).size, t.length);
    assert.equal(t.length, 5);
  }
});

test("hashtags keep short all-caps club names", () => {
  assert.deepEqual(buildHashtags({ tag: "report", subjectClub: "PSV", subjectPerson: "Kevin De Bruyne" }, { clubs: [] }), ["#PSV", "#KevinDeBruyne", "#Eredivisie", "#transfernews", "#football"]);
});

test("caption format: headline, summary, question, 5 hashtags, then source and photo credit at the bottom; passes the human-text lint", () => {
  const card = validateCard(good, S).card!;
  const text = buildCaption(card, S, { creditLine: "Photo: Jacek Stanislawek (CC BY-SA 4.0)" });
  assert.equal(
    text,
    [
      "Arsenal make €12m bid for Endrick",
      good.summary,
      `${good.question} Tell us in the comments and follow for every transfer update.`,
      "#Arsenal #Endrick #PremierLeague #transfernews #football",
      "Source: Football365 · Fabrizio Romano\nPhoto: Jacek Stanislawek (CC BY-SA 4.0)",
    ].join("\n\n"),
  );
  assert.equal(sourceLine({ ...S, reporter: undefined }), "Source: Football365");
  assert.equal(text.split(/\s#/).length - 1 + (text.startsWith("#") ? 1 : 0), 5);
  assert.ok(!/[—–!]/.test(text), "no em dashes, en dashes or exclamation marks in a caption");
  humanLint(text);
});

/** Optional: runs the ig-human detector's typographic-fingerprint check when it is installed here (skipped on CI). */
function humanLint(text: string) {
  const script = join(homedir(), ".claude/skills/ig-human/detect.py");
  if (!existsSync(script)) return;
  const r = spawnSync("python3", [script, "-", "--json"], { input: text, encoding: "utf8" });
  if (r.error || r.status !== 0) return; // detector unusable here, do not fail the suite
  const out = JSON.parse(r.stdout) as { checks: Record<string, { score: number; detail: string }> };
  // Prose-style checks (burstiness, voice) do not suit a news caption; invisible characters and dashes always matter.
  assert.equal(out.checks.FINGERPRINT.score, 100, out.checks.FINGERPRINT.detail);
}

test("parseJsonText tolerates fences", () => {
  assert.deepEqual(parseJsonText('```json\n{"a":1}\n```'), { a: 1 });
  assert.deepEqual(parseJsonText('Here you go: {"a":2} thanks'), { a: 2 });
  assert.throws(() => parseJsonText("no json"));
});

test("gemini and cloudflare providers build the right requests and parse replies", async () => {
  const calls: { url: string; init: RequestInit }[] = [];
  const mk = (body: unknown, status = 200): typeof fetch =>
    (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init: init! });
      return new Response(JSON.stringify(body), { status });
    }) as typeof fetch;

  const g = geminiProvider(mk({ candidates: [{ content: { parts: [{ text: JSON.stringify(good) }] } }] }), { key: "K", model: "gemini-test" });
  assert.deepEqual(await g.generate("sys", "usr"), good);
  assert.match(calls[0].url, /models\/gemini-test:generateContent$/);
  assert.equal((calls[0].init.headers as Record<string, string>)["x-goog-api-key"], "K");
  assert.equal(JSON.parse(calls[0].init.body as string).generationConfig.responseMimeType, "application/json");

  const c = cloudflareProvider(mk({ success: true, result: { response: good } }), { accountId: "ACC", token: "T", model: "@cf/meta/llama-3.3-70b-instruct-fp8-fast" });
  assert.deepEqual(await c.generate("sys", "usr"), good);
  assert.match(calls[1].url, /accounts\/ACC\/ai\/run\/@cf\/meta\/llama-3\.3-70b/);
  const c2 = cloudflareProvider(mk({ success: true, result: { response: JSON.stringify(good) } }), { accountId: "ACC", token: "T", model: "m" });
  assert.deepEqual(await c2.generate("s", "u"), good);
});

test("writeCard: retries once with feedback, then falls back to the next provider", async () => {
  const seen: string[] = [];
  const bad = { ...good, headline: "Shock!" };
  const p1 = { name: "p1", async generate(_s: string, u: string) { seen.push(u.includes("REJECTED") ? "p1-retry" : "p1"); return bad; } };
  const p2 = { name: "p2", async generate() { seen.push("p2"); return good; } };
  const r = await writeCard(S, [p1, p2], { log: () => {} });
  assert.equal(r.provider, "p2");
  assert.deepEqual(seen, ["p1", "p1-retry", "p2"]);
  const down = { name: "down", async generate() { throw new Error("HTTP 429"); } };
  await assert.rejects(writeCard(S, [down], { log: () => {} }), (e: any) => e.transient === true);
});

// --- summaries must add information; quotes must be exact -----------------------------------------------------------

const ALONSO_BODY =
  'Xabi Alonso has taken his post-match press conference following Chelsea\'s frantic 3-3 draw with Manchester City at the Etihad. ' +
  'Asked about Cole Palmer, who came off late, Alonso said: "Cole is fine, it is only a knock and he should be back for Wednesday." ' +
  "Reece James and Rogers were also discussed. The result leaves Chelsea fourth in the table.";
const ALONSO = story("Every word Xabi Alonso said on Palmer and Rogers, Chelsea draw, fresh injury blow, VAR drama", "injury");
ALONSO.lead.source = "football.london";
ALONSO.lead.body = ALONSO_BODY;
ALONSO.items = [ALONSO.lead];
const alonsoCard = {
  headline: "Xabi Alonso says Palmer injury is not serious",
  summary: 'Alonso said: "Cole is fine, it is only a knock and he should be back for Wednesday." Chelsea drew 3-3 with Manchester City.',
  question: "Is Palmer fit for Chelsea's next game?",
  tag: "injury",
  subject_person: "Xabi Alonso",
  subject_club: "Chelsea",
};

test("Alonso example: the outlet's teaser is not a headline, a headline-copy summary is rejected, an exact quote passes", () => {
  const teaser = validateCard({ ...alonsoCard, headline: "Every word Xabi Alonso said on Palmer and Rogers, Chelsea draw", summary: "Every word Xabi Alonso said on Palmer and Rogers, Chelsea draw, according to football.london." }, ALONSO);
  assert.ok(teaser.issues.some((i) => /teaser/.test(i)), teaser.issues.join("|"));
  assert.ok(teaser.issues.some((i) => /repeats the headline/.test(i)), teaser.issues.join("|"));

  const copy = validateCard({ ...alonsoCard, summary: "Xabi Alonso says Palmer injury is not serious, according to football.london." }, ALONSO);
  assert.ok(copy.issues.some((i) => /repeats the headline/.test(i)), copy.issues.join("|"));

  const ok = validateCard(alonsoCard, ALONSO);
  assert.deepEqual(ok.issues, []);
});

test("quotes must be word for word in the source and at most 160 characters", () => {
  const fake = validateCard({ ...alonsoCard, summary: 'Alonso said: "Cole is absolutely fine and will play on Wednesday for sure." Chelsea drew 3-3 with Manchester City.' }, ALONSO);
  assert.ok(fake.issues.some((i) => /not word for word/.test(i)), fake.issues.join("|"));
  const curly = validateCard({ ...alonsoCard, summary: "Alonso said: “Cole is fine, it is only a knock and he should be back for Wednesday.” Chelsea drew 3-3 with Manchester City." }, ALONSO);
  assert.deepEqual(curly.issues, []);
  const long = "x ".repeat(90).trim();
  assert.ok(quoteIssues("summary", `He said: "${long}"`, `${long}`).some((i) => /160/.test(i)));
});

test("a what-was-said story with a usable quote must carry one", () => {
  const noQuote = validateCard({ ...alonsoCard, summary: "Alonso played down the injury worry after the draw and Chelsea are fourth in the table, the press conference showed." }, ALONSO);
  assert.ok(noQuote.issues.some((i) => /exact quote/.test(i)), noQuote.issues.join("|"));
  // No quote in the source: nothing to require.
  const plain = story("Barcelona boss says Olmo will stay", "news");
  plain.lead.body = "Barcelona boss Flick said Olmo will stay at the club this winter, with talks over a new contract planned for January and no offers received so far.";
  plain.items = [plain.lead];
  const v = validateCard({ headline: "Barcelona boss says Olmo will stay", summary: "Flick said Olmo will stay this winter, with contract talks planned for January and no offers received so far.", question: "Should Olmo sign a new contract?", tag: "news", subject_person: null, subject_club: "Barcelona" }, plain);
  assert.ok(!v.issues.some((i) => /quote/.test(i)), v.issues.join("|"));
});

test("summary must add 4+ new content words and at most 60% overlap", () => {
  assert.equal(summaryNewInfoIssues("Arsenal agree €60m fee for Zubimendi", "Arsenal agree fee for Zubimendi, Sky Sports reports.", ["Sky Sports"]).length, 1);
  assert.equal(summaryNewInfoIssues("Arsenal agree €60m fee for Zubimendi", "Arsenal have a deal.", []).length, 1);
  assert.deepEqual(
    summaryNewInfoIssues("Arsenal agree €60m fee for Zubimendi", "Personal terms and a medical are next, with the Spanish midfielder expected to sign a five-year contract.", ["Sky Sports"]),
    [],
  );
});

test("mock writer skips stories whose sources hold nothing beyond the headline", async () => {
  const bare = story("Arsenal agree €60m fee for Zubimendi", "transfer");
  await assert.rejects(mockProvider(bare).generate("", ""), /nothing beyond the headline/);
  const rich = story("Arsenal agree €60m fee for Zubimendi", "transfer");
  rich.lead.body = "Arsenal have agreed a fee with Real Sociedad for the Spanish midfielder Martin Zubimendi. Personal terms and a medical are expected early next week before a five-year contract is signed.";
  rich.items = [rich.lead];
  const raw = await mockProvider(rich).generate("", "");
  const v = validateCard(raw, rich, { skipOriginality: true });
  assert.deepEqual(v.issues, []);
});

// --- Gemini output handling -----------------------------------------------------------------------------------------

test("gemini request: JSON mime type, response schema, no thinking, 2048+ output tokens", async () => {
  let body: any;
  const f = (async (_u: string | URL | Request, init?: RequestInit) => {
    body = JSON.parse(init!.body as string);
    return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(good) }] }, finishReason: "STOP" }] }), { status: 200 });
  }) as typeof fetch;
  await geminiProvider(f, { key: "K", model: "m" }).generate("s", "u");
  const g = body.generationConfig;
  assert.equal(g.responseMimeType, "application/json");
  assert.ok(g.maxOutputTokens >= 2048);
  assert.equal(g.thinkingConfig.thinkingBudget, 0);
  assert.deepEqual(Object.keys(g.responseSchema.properties), ["headline", "summary", "question", "tag", "subject_person", "subject_club", "voiceover"]);
});

test("gemini: a model that rejects responseSchema or thinkingConfig is asked again in plain JSON mode", async () => {
  const bodies: any[] = [];
  const f = (async (_u: string | URL | Request, init?: RequestInit) => {
    bodies.push(JSON.parse(init!.body as string));
    return bodies.length === 1
      ? new Response("thinking_config not supported", { status: 400 })
      : new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(good) }] } }] }), { status: 200 });
  }) as typeof fetch;
  assert.deepEqual(await geminiProvider(f, { key: "K", model: "m" }).generate("s", "u"), good);
  assert.equal(bodies[1].generationConfig.thinkingConfig, undefined);
  assert.equal(bodies[1].generationConfig.responseMimeType, "application/json");
});

test("truncated JSON is a ParseError that names the finishReason; fenced JSON parses", () => {
  assert.throws(() => parseJsonText("{", "MAX_TOKENS"), (e: any) => e instanceof ParseError && /MAX_TOKENS/.test(e.message));
  assert.deepEqual(parseJsonText('```json\n{"a":1}\n```'), { a: 1 });
});

test("writeCard: a cut-off answer counts as one retry (with feedback), not as a provider failure", async () => {
  const seen: string[] = [];
  const p = {
    name: "g",
    async generate(_s: string, u: string) {
      seen.push(u.includes("not complete valid JSON") ? "retry" : "first");
      if (seen.length === 1) throw new ParseError("model did not return complete JSON (finishReason MAX_TOKENS)");
      return good;
    },
  };
  const logs: string[] = [];
  const r = await writeCard(S, [p], { log: (m) => logs.push(m) });
  assert.equal(r.attempts, 2);
  assert.deepEqual(seen, ["first", "retry"]);
  assert.ok(logs.some((l) => /MAX_TOKENS/.test(l)));
  // two cut-off answers in a row: not judged, so the story may be tried again later
  const bad = { name: "g", async generate() { throw new ParseError("cut"); } };
  await assert.rejects(writeCard(S, [bad], { log: () => {} }), (e: any) => e.transient === true);
});

test("the rendered card carries no photo credit line, only the source line (the credit stays in the caption)", async () => {
  const { buildTree, loadBrand } = await import("../src/render/card.js");
  const tree = JSON.stringify(buildTree({ tag: "report", headline: "Real Madrid interested in Haaland", summary: "Real Madrid have made contact, Sky Sports reports.", sourceLine: "Source: Sky Sports", brand: loadBrand() }, "data:image/jpeg;base64,AA"));
  assert.ok(!/Photo:|Wikimedia/.test(tree));
  assert.ok(tree.includes("Source: Sky Sports"));
});

// --- voiceover (spoken script of the Reel) ---------------------------------------------------------------------------

const VO = "Arsenal have made a twelve million euro bid for Endrick, according to Fabrizio Romano. The offer is a loan until June, and there is no official statement yet.";
const VO_S = story("Arsenal make €12m bid for Endrick as Fabrizio Romano says loan until June, no statement");

test("voiceover: a grounded broadcast-English script is kept on the card; a missing one is simply absent", () => {
  const withVo = validateCard({ ...good, voiceover: "Arsenal have bid for Endrick, according to Fabrizio Romano. The offer is a loan until June, and there is no official statement yet." }, S);
  assert.deepEqual(withVo.issues, []);
  assert.match(withVo.card?.voiceover ?? "", /^Arsenal have bid for Endrick/);
  assert.equal(withVo.voiceoverDropped, undefined);
  assert.equal(validateCard(good, S).card?.voiceover, undefined, "the field is optional");
  assert.equal(validateCard({ ...good, voiceover: "" }, S).card?.voiceover, undefined);
  assert.equal(validateCard({ ...good, voiceover: null }, S).card?.voiceover, undefined);
});

test("voiceover: invented names or numbers, hype, hashtags, other outlets, quotes drop the voiceover but never the card", () => {
  const cases: [string, RegExp][] = [
    ["Arsenal have bid for Endrick, and Mikel Arteta is delighted with the deal. The offer is a loan until June, with no statement yet.", /Arteta/],
    ["Arsenal have bid forty five million for Endrick, and 45 will be paid in June. The loan runs until June, with no statement.", /"45"/],
    ["Arsenal have made a stunning bid for Endrick, according to Fabrizio Romano. The offer is a loan until June, with no statement.", /stunning|hype/i],
    ["Arsenal have bid for Endrick, according to Sky Sports. The offer is a loan until June, with no official statement yet.", /Sky Sports/],
    ["Arsenal have bid for Endrick #transfer, according to Fabrizio Romano. The offer is a loan until June, with no statement.", /hashtags/],
    ['Arsenal have bid for Endrick, and Romano said "it is done". The offer is a loan until June, with no statement yet.', /quotation/],
    ["Arsenal bid for Endrick.", /too short/],
    ["Here we go, Arsenal have bid for Endrick according to Fabrizio Romano. The offer is a loan until June with no statement.", /here we go/],
  ];
  for (const [vo, want] of cases) {
    const v = validateCard({ ...good, voiceover: vo }, S);
    assert.deepEqual(v.issues, [], "the card itself is unaffected");
    assert.ok(v.card, "card kept");
    assert.equal(v.card?.voiceover, undefined, vo);
    assert.ok(v.voiceoverDropped?.some((i) => want.test(i)), `${vo} -> ${v.voiceoverDropped?.join("|")}`);
  }
  const long = validateCard({ ...good, voiceover: Array.from({ length: 60 }, () => "Arsenal").join(" ") + "." }, S);
  assert.ok(long.voiceoverDropped?.some((i) => /words/.test(i)));
});

test("voiceover: grounding uses the same corpus as the summary (VO fixture is accepted for its own story)", () => {
  assert.deepEqual(voiceoverIssues(VO, VO_S), []);
  assert.ok(voiceoverIssues(VO.replace("twelve million euro", "45"), VO_S).some((i) => /"45"/.test(i)));
});

test("prompt and schemas ask for the optional voiceover; the mock provider writes one the validator accepts", async () => {
  assert.match(SYSTEM_PROMPT, /VOICEOVER:/);
  assert.match(SYSTEM_PROMPT, /"voiceover": string/);
  assert.ok("voiceover" in CARD_JSON_SCHEMA.properties && !CARD_JSON_SCHEMA.required.includes("voiceover"));
  assert.ok("voiceover" in GEMINI_CARD_SCHEMA.properties && !GEMINI_CARD_SCHEMA.required.includes("voiceover"));
  const st = story("Arsenal agree fee for Endrick", "transfer", "Arsenal have agreed a fee with the club for Endrick, according to reports from Spain on Friday. The medical is planned for next week in London.");
  const raw = (await mockProvider(st).generate("", "")) as { voiceover?: string };
  assert.ok(raw.voiceover && raw.voiceover.length > 20);
  const v = validateCard(raw, st, { skipOriginality: true });
  assert.deepEqual(v.issues, []);
  assert.equal(v.card?.voiceover, raw.voiceover);
});
