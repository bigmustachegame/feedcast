import assert from "node:assert/strict";
import { test } from "node:test";
import { buildCaption, buildPackCaption, buildPackThreadsText, buildThreadsText, type CaptionInput } from "../src/transferpacks/caption.js";
import { buildEditorialPrompt, EDITORIAL_SYSTEM_PROMPT, editorialFacts, geminiEditorial, guardEditorial, writeEditorial, type EditorialFact } from "../src/transferpacks/editorial.js";
import { captionFromRecord } from "../src/transferpacks/fbRepost.js";
import type { PostRecord } from "../src/transferpacks/types.js";
import { ytTitle } from "../src/transferpacks/youtube.js";

const NICO: EditorialFact = { name: "Nico Williams", nationality: "Spain", role: "winger", from: "Athletic Club", to: "Liverpool", stage: "warm" };
const OLISE: EditorialFact = { name: "Michael Olise", age: 25, nationality: "France", role: "winger", from: "Bayern Munich", to: "Real Madrid", stage: "warm", money: { value: { currency: "EUR", millions: 200 } }, goals: 55, apps: 226 };
const draft = (headline: string, body: string, engagement = "") => ({ headline, body, engagement });

test("guard: the three Nico Williams examples of the brief pass", () => {
  assert.equal(guardEditorial(draft("A different dimension for Liverpool's attack.", "Nico Williams could bring a new level of directness and one-on-one threat to Liverpool's attacking options. His profile would add something different to the team's current setup."), [NICO]), null);
  assert.equal(guardEditorial(draft("Liverpool could face competition for Nico Williams.", "The winger's availability and interest from other European clubs could make this a complicated pursuit."), [NICO]), null);
  assert.equal(guardEditorial(draft("Could this be the next big step in Nico Williams' career?", "A move to Anfield would put the Spanish winger on an entirely different stage, with expectations to match."), [NICO]), null);
});

test("guard: rejects an invented number, club, name, stage claim, generic opening, source, dash and invented detail", () => {
  const g = (headline: string, body: string, f: EditorialFact = OLISE) => guardEditorial(draft(headline, body), [f]);
  assert.equal(g("Real Madrid eye a new winger.", "Olise has 55 goals in 226 club games and a Transfermarkt value of €200M."), null, "all numbers from the facts");
  assert.match(g("Real Madrid eye a new winger.", "Olise has 60 goals in 226 club games.") ?? "", /number 60/);
  assert.match(g("Real Madrid eye a new winger.", "A €90M move would be a record.") ?? "", /number 90/);
  assert.match(g("Barcelona could lose out here.", "Olise would arrive from Bayern Munich.") ?? "", /club that is not in the facts/);
  assert.match(g("Real Madrid eye a new winger.", "He could line up next to Kylian Mbappe.") ?? "", /Mbappe|Kylian/);
  assert.match(g("Real Madrid eye a new winger.", "He could line up next to Vinicius.") ?? "", /Vinicius/);
  for (const bad of ["Real Madrid have agreed a deal for Olise.", "Olise is set to sign, officially.", "A done deal for the winger.", "The winger has been announced.", "Real Madrid made a bid for Olise."]) assert.match(g("Madrid look at the winger.", bad) ?? "", /overstates the WARM stage/, bad);
  assert.match(guardEditorial(draft("Madrid look at the winger.", "The deal is official."), [{ ...OLISE, stage: "sealed" }]) ?? "", /overstates the SEALED/);
  assert.equal(guardEditorial(draft("Madrid land the winger.", "The signing is official."), [{ ...OLISE, stage: "packed" }]), null);
  assert.match(g("Real Madrid wants Michael Olise.", "A winger with 55 goals.") ?? "", /generic opening/);
  assert.match(g("Madrid look at the winger.", "Real Madrid are interested in the winger.") ?? "", /generic opening/);
  assert.match(g("Madrid look at the winger.", "Fabrizio Romano says the winger is close.") ?? "", /source/);
  assert.match(g("Madrid look at the winger.", "The Athletic say the winger is close.") ?? "", /source/);
  assert.match(g("Madrid look at the winger.", "Here we go for the winger.") ?? "", /here we go/);
  assert.match(g("Madrid look at the winger — and fast.", "A winger with 55 goals.") ?? "", /dash/);
  assert.match(g("Madrid look at the winger.", "His contract runs until 2029.") ?? "", /number 2029|contract/);
  assert.match(g("Madrid look at the winger.", "His contract is a hurdle.") ?? "", /invented detail/);
  assert.match(g("Madrid look at the winger #RealMadrid.", "A winger with 55 goals.") ?? "", /hashtag/);
  assert.match(g("x".repeat(120), "A winger with 55 goals.") ?? "", /headline is/);
  assert.match(g("Madrid look at the winger.", "One. Two. Three. Four.") ?? "", /3 sentences/);
  // wording the news item itself carries is allowed
  assert.equal(guardEditorial(draft("Madrid look at the winger.", "The talks centre on his contract."), [{ ...OLISE, evidence: "Real Madrid have opened talks over his contract" }]), null);
});

const call = (answers: unknown[], status = 200) => {
  const calls: { url: string; body: any }[] = [];
  let n = 0;
  const f = (async (url: string, init: RequestInit) => {
    calls.push({ url, body: JSON.parse(String(init.body)) });
    const a = answers[Math.min(n++, answers.length - 1)];
    if (status !== 200) return new Response(JSON.stringify({ error: { message: "quota" } }), { status });
    return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(a) }] }, finishReason: "STOP" }] }), { status: 200 });
  }) as typeof fetch;
  return { calls, f };
};
const CFG = { key: "k", model: "m1", fallbackModel: "m2", retryDelayMs: 0 };
const GOOD = { angle: "market context", headline: "A winger Madrid rate at €200M", body: "Michael Olise brings 55 goals in 226 club games, and his Transfermarkt value of €200M sets the bar for any move.", alt_headline: "Olise at the center of Madrid's wide plans", alt_body: "The French winger is one name on the list.", engagement: "" };

test("writeEditorial: a good answer passes; exactly one call carries only the facts; the brief is the system prompt", async () => {
  const { calls, f } = call([GOOD]);
  const r = await writeEditorial([OLISE], geminiEditorial(f, CFG));
  assert.equal(r.path, "llm");
  assert.equal(r.editorial?.headline, GOOD.headline);
  assert.equal(r.editorial?.angle, "market context");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].body.systemInstruction.parts[0].text, EDITORIAL_SYSTEM_PROMPT);
  const user = calls[0].body.contents[0].parts[0].text as string;
  assert.match(user, /Player: Michael Olise/);
  assert.match(user, /Reporting status: WARM = interest reported/);
  assert.match(user, /Money: Transfermarkt market value \(a valuation, not a fee and not a bid\): €200M/);
  assert.match(user, /Career: 55 goals in 226 club games/);
  assert.doesNotMatch(user, /News item wording/, "a manual post has no evidence quote");
  assert.match(buildEditorialPrompt([{ ...OLISE, evidence: "Madrid have scouted him" }]), /News item wording: "Madrid have scouted him"/);
  assert.match(EDITORIAL_SYSTEM_PROMPT, /Never write generic, repetitive transfer captions/);
});

test("writeEditorial: a rejected main version falls back to the alternative; both rejected falls back to the templates", async () => {
  const bad: [string, Partial<typeof GOOD>][] = [
    ["invented number", { body: "Olise has 61 goals in 226 club games." }],
    ["invented club", { body: "Barcelona would also like the winger." }],
    ["overstated stage", { body: "Real Madrid have agreed a deal for the winger." }],
    ["generic opening", { headline: "Real Madrid want Michael Olise" }],
    ["source name", { body: "David Ornstein says the winger is a target." }],
    ["em dash", { headline: "A winger — and a fee" }],
  ];
  for (const [why, over] of bad) {
    const alt = await writeEditorial([OLISE], geminiEditorial(call([{ ...GOOD, ...over }]).f, CFG));
    assert.equal(alt.path, "llm-alt", why);
    assert.equal(alt.editorial?.headline, GOOD.alt_headline, why);
    assert.match(alt.notes[0], /^llm rejected/, why);
    const both = await writeEditorial([OLISE], geminiEditorial(call([{ ...GOOD, ...over, alt_headline: over.headline ?? GOOD.alt_headline, alt_body: over.body ?? GOOD.alt_body }]).f, CFG));
    assert.equal(both.path, "template", why);
    assert.equal(both.editorial, null);
    assert.equal(both.notes.length, 2, why);
  }
});

test("writeEditorial: a bad engagement line alone is dropped, the version stays; a question gets its pointing finger", async () => {
  const dropped = await writeEditorial([OLISE], geminiEditorial(call([{ ...GOOD, engagement: "Is a Barcelona rival coming?" }]).f, CFG));
  assert.equal(dropped.path, "llm");
  assert.equal(dropped.editorial?.engagement, "");
  const kept = await writeEditorial([OLISE], geminiEditorial(call([{ ...GOOD, engagement: "Is €200M too much for him?" }]).f, CFG));
  assert.equal(kept.editorial?.engagement, "Is €200M too much for him? 👇");
});

test("writeEditorial: quota or network errors, junk and no writer fall back to the templates without throwing", async () => {
  const q = call([GOOD], 429);
  const r = await writeEditorial([OLISE], geminiEditorial(q.f, CFG));
  assert.equal(r.path, "template");
  assert.match(r.notes[0], /editorial call failed: gemini HTTP 429/);
  assert.equal(q.calls.length, 3, "model, one retry, the fallback model");
  assert.equal((await writeEditorial([OLISE], async () => ({ nonsense: 1 }))).path, "template");
  assert.equal((await writeEditorial([OLISE], async () => { throw new Error("offline"); })).path, "template");
  assert.equal((await writeEditorial([OLISE], undefined)).path, "template");
});

const input = (e: Awaited<ReturnType<typeof writeEditorial>>["editorial"], over: Partial<CaptionInput> = {}): CaptionInput => ({
  facts: { stage: "warm", from: "Bayern Munich", to: "Real Madrid", name: "Michael Olise", role: "winger", quote: "" },
  fullName: "Michael Olise",
  age: 25,
  nationality: "France",
  apps: 226,
  goals: 55,
  money: { value: { currency: "EUR", millions: 200 } },
  seed: "e1",
  ...(e ? { editorial: e } : {}),
  ...over,
});

test("caption with an editorial text: headline, body, stage line, follow line, 5 hashtags; money line only when the body does not state the amount", async () => {
  const r = await writeEditorial([OLISE], geminiEditorial(call([{ ...GOOD, engagement: "Does he fit the left side? " }]).f, CFG));
  const c = buildCaption(input(r.editorial));
  const paras = c.split("\n\n");
  assert.match(paras[0], /^(🚨|👀) A winger Madrid rate at €200M$/);
  assert.equal(paras[1], GOOD.body, "the body states €200M: no money line");
  assert.equal(paras[2], "Stage: WARM 🟡 (interest reported)");
  assert.equal(paras[3], "Does he fit the left side? 👇\nFollow @transferpacks for daily transfer packs 📦");
  assert.equal(paras[4].split(" ").length, 5);
  assert.doesNotMatch(c, /—/);
  // a body without the amount gets the money line under it
  const noAmount = await writeEditorial([OLISE], geminiEditorial(call([{ ...GOOD, headline: "A winger on Madrid's wide shortlist", body: "Michael Olise brings 55 goals in 226 club games." }]).f, CFG));
  const c2 = buildCaption(input(noAmount.editorial));
  assert.match(c2, /club games\.\nMarket value: €200M\.|club games\.\nValued at €200M by Transfermarkt\.|club games\.\nTransfermarkt value: €200M\./);
  assert.match(c2, /Stage: WARM 🟡/);
  assert.doesNotMatch(c2, /answered/);
  assert.match(c2, /\n\nStage: WARM 🟡 \(interest reported\)\n\nFollow @transferpacks/, "no engagement line: stage, follow");
  // YouTube title: the caption's first line + #Shorts, at most 100 chars
  const t = ytTitle(c2);
  assert.ok(t.endsWith(" #Shorts") && [...t].length <= 100, t);
  // Threads: at most 500, keeps headline, stage, follow
  const th = buildThreadsText(input(noAmount.editorial, { photo: { author: "A very long photographer name ".repeat(8), license: "CC BY-SA 4.0" } }));
  assert.ok(th.length <= 500);
  assert.match(th, /Stage: WARM/);
  assert.match(th, /Follow @transferpacks/);
  assert.match(th, /CC BY-SA 4\.0$/);
  // a long body still fits Threads
  const longBody = "Michael Olise brings 55 goals in 226 club games. ".repeat(6).trim();
  const lt = buildThreadsText(input({ angle: "x", headline: "A winger on Madrid's wide shortlist", body: longBody, engagement: "", path: "llm" }, { photo: { author: "Someone", license: "CC BY 4.0" } }));
  assert.ok(lt.length <= 500 && lt.endsWith("CC BY 4.0"));
});

test("pack: one call for the whole pack, one text, the player lines stay", async () => {
  const facts: EditorialFact[] = [
    { name: "Erling Haaland", nationality: "Norway", role: "striker", from: "Manchester City", to: "Galatasaray", stage: "hot", money: { bid: { currency: "EUR", millions: 180 } } },
    { name: "Lamine Yamal", nationality: "Spain", role: "winger", from: "Barcelona", to: "Galatasaray", stage: "warm" },
  ];
  const { calls, f } = call([{ angle: "ambition", headline: "Galatasaray set their sights high", body: "Erling Haaland and Lamine Yamal would give the attack a very different look.", alt_headline: "a", alt_body: "b", engagement: "" }]);
  const r = await writeEditorial(facts, geminiEditorial(f, CFG));
  assert.equal(r.path, "llm");
  assert.equal(calls.length, 1);
  assert.match(calls[0].body.contents[0].parts[0].text, /One pack of 2 players for Galatasaray/);
  const cards: CaptionInput[] = facts.map((x, i) => ({ facts: { stage: x.stage, from: x.from, to: x.to, name: x.name, role: x.role ?? "", quote: "" }, fullName: x.name, money: x.money, seed: "p", ...(i === 0 && r.editorial ? { editorial: r.editorial } : {}) }));
  const c = buildPackCaption(cards);
  const paras = c.split("\n\n");
  assert.equal(paras[0], "🚨 Galatasaray set their sights high");
  assert.equal(paras[1], "Erling Haaland and Lamine Yamal would give the attack a very different look.");
  assert.match(paras[2], /^Erling Haaland \(Manchester City\) · HOT 🟠 · Reported bid: €180M\.\nLamine Yamal \(Barcelona\) · WARM 🟡$/);
  assert.equal(paras[3], "Follow @transferpacks for daily transfer packs 📦");
  assert.ok(buildPackThreadsText(cards).length <= 500);
  // a guard failure on a pack falls back too
  const bad = await writeEditorial(facts, geminiEditorial(call([{ angle: "x", headline: "Galatasaray add Mbappe", body: "Two stars.", alt_headline: "Galatasaray add Mbappe", alt_body: "Two stars.", engagement: "" }]).f, CFG));
  assert.equal(bad.path, "template");
});

test("facebook repost keeps the stored text of a post with an editorial record (no second call, same words)", () => {
  const rec = { id: "x", key: "k", player: "Michael Olise", fromClub: "Bayern Munich", toClub: "Real Madrid", stage: "warm", evidence: "manual warm", caption: "👀 Stored headline\n\nStored body.", editorial: { angle: "a", path: "llm" }, photo: { author: "", license: "", pageUrl: "" }, postedAt: "2026-12-14T06:00:00.000Z", mediaId: "1", permalink: "p" } as PostRecord;
  assert.equal(captionFromRecord(rec), "👀 Stored headline\n\nStored body.");
  assert.equal(editorialFacts([{ fullName: "A B", age: 20, facts: { stage: "hot", from: "X", to: "Y", role: "winger" } }], ["manual hot"])[0].evidence, "manual hot");
});

test("guard: the player's demonym and the buying club's country word pass, others do not", () => {
  const KIM: EditorialFact = { name: "Kim Min-jae", nationality: "South Korea", role: "defender", from: "Bayern Munich", to: "Fenerbahçe", stage: "warm" };
  assert.equal(guardEditorial(draft("A Korean return to Turkey and the Turkish capital of passion", "Fenerbahçe have Kim Min-jae on their list as the German side weighs its options."), [KIM]), null);
  assert.match(guardEditorial(draft("A Brazilian twist for Fenerbahçe", "Kim Min-jae is on the list."), [KIM]) ?? "", /Brazilian/);
});
