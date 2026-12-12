import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { geminiProvider, ProviderError } from "../src/write/providers.js";
import { crossPostToThreads } from "../src/publish/threads.js";
import { decryptToken, encryptToken, fingerprint, refreshThreadsToken, resolveThreadsToken, writeStoredToken } from "../src/publish/threadsToken.js";
import { publishStory } from "../src/publish/publishStory.js";
import { Store } from "../src/state/store.js";
import { buildThreadsText } from "../src/write/caption.js";
import type { Card, RawItem, Story } from "../src/types.js";

const item: RawItem = { id: "1", feedId: "f", title: "Real Madrid interested in Haaland", summary: "", link: "", source: "Sky Sports", lang: "en", publishedAt: "2026-12-12T10:00:00Z", trust: 8, kind: "rss" };
const story: Story = { key: "k", lead: item, items: [item], score: 80, reasons: [], clubs: ["realmadrid"], tagHint: "report" };
const card = (over: Partial<Card> = {}): Card => ({
  headline: "Real Madrid interested in Haaland",
  summary: "Real Madrid have made contact over a move for the Manchester City striker, Sky Sports reports, with talks expected next week.",
  question: "Would Haaland be a good signing for Real Madrid?",
  hashtags: ["#RealMadrid", "#ErlingHaaland", "#LaLiga", "#transfernews", "#football"],
  tag: "report",
  subjectPerson: "Erling Haaland",
  subjectClub: "Real Madrid",
  ...over,
});
const credit = { creditLine: "Photo: Jacek Stanislawek (CC BY-SA 4.0)" };

test("threads text: headline, summary, question, the Instagram hashtags, then source and photo credit last", () => {
  const t = buildThreadsText(card(), story, credit);
  assert.equal(
    t,
    ["Real Madrid interested in Haaland", card().summary, card().question, card().hashtags.join(" "), `Source: Sky Sports\n${credit.creditLine}`].join("\n\n"),
  );
  assert.ok(!buildThreadsText(card(), story, { creditLine: "" }).includes("Photo:"), "no credit line when none is owed");
  assert.equal((t.match(/#/g) ?? []).length, 5, "the 5 Instagram hashtags; Threads makes the first the topic tag");
  assert.ok(t.length <= 500);
});

test("threads text: never longer than 500, summary trimmed cleanly, attribution and headline kept", () => {
  const long = Array.from({ length: 30 }, (_, i) => `Sentence number ${i} says that the clubs are still talking about the deal.`).join(" ");
  const t = buildThreadsText(card({ summary: long }), story, credit);
  assert.ok(t.length <= 500, String(t.length));
  assert.ok(t.startsWith("Real Madrid interested in Haaland"));
  assert.ok(t.includes("Source: Sky Sports") && t.includes(credit.creditLine));
  const summary = t.split("\n\n")[1];
  assert.match(summary, /[.…]$/, "ends on a sentence or an ellipsis, not mid-word");
  // tight budget: the photo credit goes first, then the full hashtag line (club tag kept), then the tag, then the question
  const budgets = [320, 260, 195, 170, 140];
  const lens = budgets.map((m) => buildThreadsText(card({ summary: long }), story, credit, m));
  lens.forEach((x, i) => {
    assert.ok(x.length <= budgets[i]);
    assert.ok(x.startsWith("Real Madrid interested in Haaland"));
    assert.ok(x.includes("Source: Sky Sports"));
  });
  assert.ok(lens[0].includes(credit.creditLine) && lens[0].includes("#ErlingHaaland"));
  assert.ok(!lens[1].includes("Photo:") && lens[1].includes("#ErlingHaaland"), "credit dropped before the hashtags");
  assert.ok(!lens[2].includes("#ErlingHaaland") && lens[2].includes("#RealMadrid"), "then only the club tag is kept");
  assert.ok(!lens[3].includes("#RealMadrid") && lens[3].includes("Would Haaland"), "then the tag, question still there");
  assert.ok(!lens[4].includes("Would Haaland"), "then the question");
});

test("threads: no credentials = one log line, nothing sent; dry run prints the calls with the token masked", async () => {
  const logs: string[] = [];
  const log = { info: (m: string) => logs.push(m), warn: (m: string) => logs.push(m) };
  assert.equal(await crossPostToThreads({ dryRun: false, log, creds: null }, { text: "t", imageUrl: "https://x/y.jpg" }), undefined);
  assert.equal(logs.length, 1);
  logs.length = 0;
  const out = await crossPostToThreads({ dryRun: true, log, creds: { userId: "123", token: "SECRET_TOKEN_VALUE" } }, { text: "hello", imageUrl: "https://cdn/x.jpg" });
  const all = logs.join("\n");
  assert.ok(out?.permalink);
  assert.match(all, /threads-create: POST https:\/\/graph\.threads\.net\/v1\.0\/123\/threads/);
  assert.match(all, /media_type":"IMAGE".*image_url":"https:\/\/cdn\/x\.jpg"/);
  assert.match(all, /threads-status/);
  assert.match(all, /threads-publish: POST .*\/123\/threads_publish/);
  assert.match(all, /threads-permalink/);
  assert.ok(!all.includes("SECRET_TOKEN_VALUE"), "token must never be printed");
});

test("threads: real flow create -> poll FINISHED -> publish -> permalink; a failure is returned, never thrown", async () => {
  const calls: string[] = [];
  const real = globalThis.fetch;
  try {
    globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      calls.push(`${init?.method ?? "GET"} ${u.replace(/access_token=[^&]+/, "access_token=***").split("?")[0]}`);
      if (u.endsWith("/threads")) return new Response(JSON.stringify({ id: "C1" }), { status: 200 });
      if (u.includes("/C1?")) return new Response(JSON.stringify({ status: "FINISHED" }), { status: 200 });
      if (u.endsWith("/threads_publish")) return new Response(JSON.stringify({ id: "P1" }), { status: 200 });
      return new Response(JSON.stringify({ permalink: "https://www.threads.net/@swapsfootball/post/P1" }), { status: 200 });
    }) as typeof fetch;
    const log = { info: () => {}, warn: () => {} };
    const ok = await crossPostToThreads({ dryRun: false, log, creds: { userId: "U", token: "TOKEN-SECRET-123" }, pollMs: 1 }, { text: "x", imageUrl: "https://i" });
    assert.equal(ok?.permalink, "https://www.threads.net/@swapsfootball/post/P1");
    assert.deepEqual(calls.map((c) => c.split(" ")[0]), ["POST", "GET", "POST", "GET"]);

    globalThis.fetch = (async () => new Response(JSON.stringify({ error: { message: "Invalid OAuth access token TOKEN-SECRET-123 (retry TOKEN-SECRET-123)", code: 190, type: "OAuthException" } }), { status: 400 })) as typeof fetch;
    const bad = await crossPostToThreads({ dryRun: false, log, creds: { userId: "U", token: "TOKEN-SECRET-123" }, pollMs: 1 }, { text: "x", imageUrl: "https://i" });
    assert.ok(bad?.error && !bad.permalink);
    assert.ok(!bad.error.includes("TOKEN-SECRET-123"), "token masked in the stored error");
  } finally {
    globalThis.fetch = real;
  }
});

test("a Threads failure never fails the Instagram publish or loses its record", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ftb-threads-"));
  const store = new Store(dir);
  const logs: string[] = [];
  const log = { info: (m: string) => logs.push(m), warn: (m: string) => logs.push(m) };
  const input = {
    postId: "20261212-abc123",
    cardPath: new URL("../brand/brand.json", import.meta.url).pathname,
    caption: "caption",
    threadsText: "threads text",
    pending: { id: "20261212-abc123", storyKey: "k", headline: "h", titleTokens: [], hashes: [], clubs: [], caption: "caption" },
  };
  // posting function that throws although it should not: publishStory must still return the Instagram record
  const rec = await publishStory(input, { dryRun: true, store, log, crossPost: async () => { throw new Error("threads down"); } });
  assert.match(rec.permalink, /instagram\.com/);
  assert.match(rec.threads?.error ?? "", /threads down/);
  assert.ok(logs.some((l) => /Instagram is unaffected/.test(l)));
  // posting function that reports an error: same
  const rec2 = await publishStory({ ...input, postId: "20261212-def456", pending: { ...input.pending, id: "20261212-def456" } }, { dryRun: true, store, log, crossPost: async () => ({ at: "now", error: "HTTP 400" }) });
  assert.equal(rec2.threads?.error, "HTTP 400");
  assert.match(rec2.permalink, /instagram\.com/);
  // no threadsText: Threads is not attempted at all
  let called = false;
  const rec3 = await publishStory({ ...input, threadsText: undefined, postId: "20261212-ghi789", pending: { ...input.pending, id: "20261212-ghi789" } }, { dryRun: true, store, log, crossPost: async () => { called = true; return undefined; } });
  assert.equal(called, false);
  assert.equal(rec3.threads, undefined);
});

test("published.json keeps the Threads result next to the Instagram record", () => {
  const store = new Store(mkdtempSync(join(tmpdir(), "ftb-threads-")));
  store.appendPublished({ id: "a", storyKey: "k", headline: "h", titleTokens: [], hashes: [], clubs: [], publishedAt: "t", mediaId: "m", permalink: "p", caption: "c" });
  store.updatePublished("a", { threads: { at: "t", permalink: "https://threads/x" } });
  const rec = store.published()[0];
  assert.equal(rec.permalink, "p");
  assert.equal(rec.threads?.permalink, "https://threads/x");
});

test("token refresh: encrypted in state, used only while it belongs to the current secret, refresh call shape", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ftb-threads-"));
  const secret = "THAAB-initial-token";
  assert.equal(resolveThreadsToken(secret, "pass", dir), secret, "no state yet: the secret");
  const stored = encryptToken("THAAB-refreshed", "pass", fingerprint(secret));
  assert.ok(!JSON.stringify(stored).includes("THAAB-refreshed"));
  assert.equal(decryptToken(stored, "pass"), "THAAB-refreshed");
  assert.throws(() => decryptToken(stored, "wrong"));
  writeStoredToken(dir, stored);
  assert.equal(resolveThreadsToken(secret, "pass", dir), "THAAB-refreshed");
  assert.equal(resolveThreadsToken(secret, "wrong", dir), secret, "wrong key falls back to the secret");
  assert.equal(resolveThreadsToken(secret, "", dir), secret, "no key falls back to the secret");
  assert.equal(resolveThreadsToken("THAAB-new-secret", "pass", dir), "THAAB-new-secret", "a newly pasted secret beats the stored token");

  let url = "";
  const f = (async (u: string | URL | Request) => {
    url = String(u);
    return new Response(JSON.stringify({ access_token: "NEW", token_type: "bearer", expires_in: 5184000 }), { status: 200 });
  }) as typeof fetch;
  const r = await refreshThreadsToken("OLD", "https://graph.threads.net", f);
  assert.equal(r.token, "NEW");
  assert.match(url, /^https:\/\/graph\.threads\.net\/refresh_access_token\?grant_type=th_refresh_token&access_token=OLD$/);
  await assert.rejects(refreshThreadsToken("OLD", undefined, (async () => new Response(JSON.stringify({ error: { message: "expired" } }), { status: 400 })) as typeof fetch), /expired/);
});

// --- Gemini overload handling -------------------------------------------------------------------------------------

const okBody = { candidates: [{ content: { parts: [{ text: JSON.stringify({ headline: "h" }) }] }, finishReason: "STOP" }] };

test("gemini 503: retry the same model once, then the fallback model; success stops the chain", async () => {
  const models: string[] = [];
  const f = (outcomes: number[]) =>
    (async (u: string | URL | Request) => {
      models.push(/models\/([^:]+):/.exec(String(u))![1]);
      const code = outcomes[models.length - 1];
      return code === 200 ? new Response(JSON.stringify(okBody), { status: 200 }) : new Response(JSON.stringify({ error: { message: "high demand" } }), { status: code });
    }) as typeof fetch;
  const cfg = { key: "K", model: "main", fallbackModel: "lite", retryDelayMs: 0 };
  assert.deepEqual(await geminiProvider(f([503, 200]), cfg).generate("s", "u"), { headline: "h" });
  assert.deepEqual(models, ["main", "main"]);
  models.length = 0;
  assert.deepEqual(await geminiProvider(f([429, 500, 200]), cfg).generate("s", "u"), { headline: "h" });
  assert.deepEqual(models, ["main", "main", "lite"]);
  models.length = 0;
  await assert.rejects(geminiProvider(f([503, 503, 503]), cfg).generate("s", "u"), (e: any) => e instanceof ProviderError && e.status === 503);
  assert.deepEqual(models, ["main", "main", "lite"]);
  models.length = 0;
  // a non-overload error (401) is not retried
  await assert.rejects(geminiProvider(f([401]), cfg).generate("s", "u"), (e: any) => e.status === 401);
  assert.deepEqual(models, ["main"]);
});
