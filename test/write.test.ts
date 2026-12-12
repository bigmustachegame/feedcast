import assert from "node:assert/strict";
import { test } from "node:test";
import type { RawItem, Story } from "../src/types.js";
import { existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { capitalWords, groundingIssues } from "../src/write/ground.js";
import { cloudflareProvider, geminiProvider, parseJsonText } from "../src/write/providers.js";
import { validateCard, tagFor } from "../src/write/validate.js";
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
  summary: "Fabrizio Romano reports that Arsenal have bid €12m for Endrick. There is no official statement yet.",
  question: "Would Endrick be a good signing for Arsenal?",
  tag: "report",
  subject_person: "Endrick",
  subject_club: "Arsenal",
};
const S = story("Arsenal make €12m bid for Endrick as Fabrizio Romano confirms Gunners move");

test("validateCard accepts a grounded English card and builds exactly 3 hashtags in code", () => {
  const v = validateCard(good, S);
  assert.deepEqual(v.issues, []);
  assert.equal(v.card?.subjectPerson, "Endrick");
  assert.equal(v.card?.tag, "report");
  assert.deepEqual(v.card?.hashtags, ["#Arsenal", "#Endrick", "#transfernews"]);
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

test("hashtags: verified club and player, then #transfernews or #football; never more than 3", () => {
  const base = { tag: "report" as const, subjectClub: "Man City", subjectPerson: "Erling Haaland" };
  assert.deepEqual(buildHashtags(base, { clubs: [] }), ["#ManchesterCity", "#ErlingHaaland", "#transfernews"]);
  assert.deepEqual(buildHashtags({ ...base, tag: "match" }, { clubs: [] }), ["#ManchesterCity", "#ErlingHaaland", "#football"]);
  assert.deepEqual(buildHashtags({ tag: "news", subjectClub: null, subjectPerson: null }, { clubs: [] }), ["#football", "#transfernews", "#footballnews"]);
  assert.deepEqual(buildHashtags({ tag: "injury", subjectClub: null, subjectPerson: "Kylian Mbappé" }, { clubs: ["realmadrid"] }), ["#RealMadrid", "#KylianMbappe", "#football"]);
});

test("hashtags keep short all-caps club names", () => {
  assert.deepEqual(buildHashtags({ tag: "report", subjectClub: "PSV", subjectPerson: "Kevin De Bruyne" }, { clubs: [] }), ["#PSV", "#KevinDeBruyne", "#transfernews"]);
});

test("caption format: headline, summary, source and photo credit, question, 3 hashtags; passes the human-text lint", () => {
  const card = validateCard(good, S).card!;
  const text = buildCaption(card, S, { creditLine: "Photo: Jacek Stanislawek, CC BY-SA 4.0, Wikimedia Commons" });
  assert.equal(
    text,
    [
      "Arsenal make €12m bid for Endrick",
      good.summary,
      "Source: Football365 · Fabrizio Romano\nPhoto: Jacek Stanislawek, CC BY-SA 4.0, Wikimedia Commons",
      `${good.question} Tell us in the comments and follow for every transfer update.`,
      "#Arsenal #Endrick #transfernews",
    ].join("\n\n"),
  );
  assert.equal(sourceLine({ ...S, reporter: undefined }), "Source: Football365");
  assert.equal(text.split(/\s#/).length - 1 + (text.startsWith("#") ? 1 : 0), 3);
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
