import assert from "node:assert/strict";
import { test } from "node:test";
import type { RawItem, Story } from "../src/types.js";
import { groundingIssues, midSentenceCapitals } from "../src/write/ground.js";
import { cloudflareProvider, geminiProvider, parseJsonText } from "../src/write/providers.js";
import { validateCard, tagFor } from "../src/write/validate.js";
import { buildCaption, sourceLine } from "../src/write/caption.js";
import { writeCard } from "../src/write/writer.js";

const it = (title: string, over: Partial<RawItem> = {}): RawItem => ({
  id: title, feedId: "t", title, summary: "", link: "", source: "Football365", lang: "en", publishedAt: "2026-12-11T10:00:00Z", trust: 6, kind: "gnews", ...over,
});
const story = (title: string, tagHint: Story["tagHint"] = "rumour"): Story => ({
  key: "k", lead: it(title), items: [it(title)], score: 80, reasons: [], clubs: ["arsenal"], reporter: "Fabrizio Romano", tagHint,
});
const good = {
  headline: "Arsenal Endrick için 12 milyon euroluk teklif yaptı",
  summary: "Fabrizio Romano'ya göre Arsenal, Endrick için 12 milyon euro teklif etti. Henüz resmi bir açıklama yok.",
  caption: "Arsenal'in Endrick hamlesi gündemi sarstı. Romano'ya göre teklif masada. Sizce Endrick Londra'ya gider mi?",
  hashtags: ["#Arsenal", "#Endrick", "#transfer"],
  tag: "rumour",
  subject_person: "Endrick",
  subject_club: "Arsenal",
};
const S = story("Arsenal make €12m bid for Endrick as Fabrizio Romano confirms Gunners move");

test("validateCard accepts a grounded Turkish card and keeps credits out of the LLM text", () => {
  const v = validateCard(good, S);
  assert.deepEqual(v.issues, []);
  assert.equal(v.card?.subjectPerson, "Endrick");
  assert.equal(v.card?.tag, "rumour");
});

test("validateCard rejects invented numbers and names", () => {
  const badNum = validateCard({ ...good, summary: "Fabrizio Romano'ya göre Arsenal, Endrick için 45 milyon euro teklif etti." }, S);
  assert.ok(badNum.issues.some((i) => i.includes('"45"')), badNum.issues.join("|"));
  const badName = validateCard({ ...good, summary: "Fabrizio Romano'ya göre Arsenal, Endrick için Mikel Arteta ile görüştü. Henüz açıklama yok." }, S);
  assert.ok(badName.issues.some((i) => i.includes("Arteta")), badName.issues.join("|"));
});

test("validateCard enforces length, question, language and no emoji in headline", () => {
  assert.ok(validateCard({ ...good, headline: "A".repeat(71) }, S).issues.some((i) => /headline is 71/.test(i)));
  assert.ok(validateCard({ ...good, caption: "Arsenal teklif yaptı." }, S).issues.some((i) => /question/.test(i)));
  assert.ok(validateCard({ ...good, headline: "Arsenal Endrick teklifi 🚨" }, S).issues.some((i) => /emoji/.test(i)));
  const en = validateCard({ ...good, summary: "The Gunners have made a bid for the player and the club will wait for the answer from them." }, S);
  assert.ok(en.issues.some((i) => /Turkish/.test(i)));
});

test("tags are downgraded when the source does not support them", () => {
  assert.equal(tagFor("hereWeGo", S), "transfer");
  assert.equal(tagFor("official", S), "rumour");
  const hwg = story("Here we go! Fabrizio Romano confirms Endrick to Arsenal", "hereWeGo");
  assert.equal(tagFor("hereWeGo", hwg), "hereWeGo");
});

test("RESMİ tag needs a real announcement in a single item, not tabloid 'resmen bitti' or words spread over items", () => {
  const hype = story("Fenerbahçe'de Mert Hakan dönemi resmen bitti!", "rumour");
  assert.equal(tagFor("official", hype), "rumour");
  const split: Story = { ...hype, items: [it("Galatasaray officially interested in winger"), it("Club announce new stadium plan")] };
  assert.equal(tagFor("official", split), "rumour");
  assert.equal(tagFor("official", story("Galatasaray Icardi ile resmen anlaştı, imzayı attı")), "official");
  assert.equal(tagFor("official", story("OFFICIAL: Chelsea sign Endrick")), "official");
  assert.equal(tagFor("official", story("Başakşehir Nhaga'yı kadrosuna katmak istiyor")), "rumour");
  assert.equal(tagFor("official", story("Fenerbahçe Greenwood'u kadrosuna kattı")), "official");
});

test("grounding helpers", () => {
  assert.deepEqual(midSentenceCapitals("Bugün Arsenal'in yeni hamlesi. Endrick Londra'ya gelir mi?"), ["Arsenal", "Londra"]);
  assert.deepEqual(groundingIssues(["Arsenal 12 milyon euro verdi"], "Arsenal bid €12m"), []);
});

test("caption: source credit is built from feed data, photo credit follows", () => {
  const card = validateCard(good, S).card!;
  const text = buildCaption(card, S, { creditLine: "Foto: Zafer, CC BY 4.0, Wikimedia Commons" });
  assert.match(text, /\nKaynak: Football365 · Fabrizio Romano\nFoto: Zafer, CC BY 4\.0, Wikimedia Commons\n\n#Arsenal #Endrick #transfer$/);
  assert.equal(sourceLine({ ...S, reporter: undefined }), "Kaynak: Football365");
});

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
  const bad = { ...good, headline: "x" };
  const p1 = { name: "p1", async generate(_s: string, u: string) { seen.push(u.includes("REJECTED") ? "p1-retry" : "p1"); return bad; } };
  const p2 = { name: "p2", async generate() { seen.push("p2"); return good; } };
  const r = await writeCard(S, [p1, p2], { log: () => {} });
  assert.equal(r.provider, "p2");
  assert.deepEqual(seen, ["p1", "p1-retry", "p2"]);
  const down = { name: "down", async generate() { throw new Error("HTTP 429"); } };
  await assert.rejects(writeCard(S, [down], { log: () => {} }), (e: any) => e.transient === true);
});
