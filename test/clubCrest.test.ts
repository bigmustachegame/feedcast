import assert from "node:assert/strict";
import { test } from "node:test";
import sharp from "sharp";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fetchCrest, infoboxImageFile, looksLikeWordmark, pickClubHit, pickLogoClaim } from "../src/render/clubCrest.js";

test("crest: the enwiki infobox image is read in its usual spellings", () => {
  assert.equal(infoboxImageFile("{{Infobox football club\n| clubname = Liverpool\n| image = Liverpool FC.svg\n| upright = 0.8\n}}"), "Liverpool FC.svg");
  assert.equal(infoboxImageFile("| logo = [[File:Chelsea FC.svg|150px]]"), "Chelsea FC.svg");
  assert.equal(infoboxImageFile("| image = \n| ground = Anfield"), undefined);
});

test("crest: P154 prefers the preferred, current, not deprecated value", () => {
  const v = (value: string, rank = "normal", ended = false) => ({ rank, mainsnak: { datavalue: { value } }, qualifiers: ended ? { P582: [{}] } : undefined });
  assert.equal(pickLogoClaim([v("old.svg", "normal", true), v("now.svg")]), "now.svg");
  assert.equal(pickLogoClaim([v("a.svg"), v("pref.svg", "preferred")]), "pref.svg");
  assert.equal(pickLogoClaim([v("bad.svg", "deprecated")]), undefined);
});

test("crest: a wide lettering image counts as a wordmark, a round badge does not", async () => {
  const box = (w: number, h: number) => sharp({ create: { width: w, height: h, channels: 4, background: { r: 200, g: 0, b: 0, alpha: 1 } } }).png().toBuffer();
  assert.equal(await looksLikeWordmark(await box(600, 200)), true);
  assert.equal(await looksLikeWordmark(await box(300, 320)), false);
});

// --- the whole fetch path, with Wikidata, Wikipedia and the image server answered locally ---------------------------------------------

const quietLog = { info: () => {}, warn: () => {}, error: () => {} } as unknown as Parameters<typeof fetchCrest>[2];

async function withFakeWiki<T>(files: Record<string, { w: number; h: number }>, infoboxFile: string | null, p154: string, run: () => Promise<T>): Promise<{ result: T; urls: string[] }> {
  const urls: string[] = [];
  const real = globalThis.fetch;
  const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200, headers: { "content-type": "application/json" } });
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    urls.push(url.toString());
    const q = url.searchParams;
    if (url.hostname === "img.test") {
      const f = files[decodeURIComponent(url.pathname.slice(1))];
      return new Response(new Uint8Array(await sharp({ create: { width: f.w, height: f.h, channels: 4, background: { r: 200, g: 16, b: 46, alpha: 1 } } }).png().toBuffer()), { status: 200 });
    }
    if (q.get("action") === "wbsearchentities") return json({ search: [{ id: "Q1130849", label: "Liverpool F.C.", description: "association football club in Liverpool, England" }] });
    if (q.get("action") === "wbgetentities") return json({ entities: { Q1130849: { claims: { P154: [{ rank: "normal", mainsnak: { datavalue: { value: p154 } } }] }, sitelinks: { enwiki: { title: "Liverpool F.C." } } } } });
    if (q.get("prop") === "revisions") return json({ query: { pages: [{ revisions: [{ slots: { main: { content: `{{Infobox football club\n| clubname = Liverpool\n${infoboxFile ? `| image = ${infoboxFile}\n` : ""}| ground = Anfield\n}}` } } }] }] } });
    if (q.get("prop") === "imageinfo") {
      const file = (q.get("titles") ?? "").replace(/^File:/, "");
      if (!files[file]) return json({ query: { pages: [{ missing: true }] } });
      return json({ query: { pages: [{ imageinfo: [{ thumburl: `https://img.test/${encodeURIComponent(file)}`, descriptionurl: `https://en.wikipedia.org/wiki/File:${file}`, extmetadata: { LicenseShortName: { value: "Non-free logo" } } }] }] } });
    }
    if (q.get("prop") === "pageimages") return json({ query: { pages: [{}] } });
    return new Response("unexpected", { status: 404 });
  }) as typeof fetch;
  try {
    return { result: await run(), urls };
  } finally {
    globalThis.fetch = real;
  }
}

test("crest: the real crest from the Wikipedia infobox is used, not the Commons wordmark", async () => {
  const dir = mkdtempSync(join(tmpdir(), "crest-"));
  const { result } = await withFakeWiki({ "Liverpool FC.svg": { w: 300, h: 360 }, "Liverpool FC logo.svg": { w: 600, h: 180 } }, "Liverpool FC.svg", "Liverpool FC logo.svg", () => fetchCrest("Liverpool", dir, quietLog));
  assert.ok(result, "a crest was found");
  assert.equal(result!.source.via, "enwiki-infobox-image");
  assert.equal(result!.source.file, "Liverpool FC.svg");
  assert.equal(existsSync(result!.path), true);
  const m = await sharp(result!.path).metadata();
  assert.ok(m.height! > m.width!, "the crest file, not the wide wordmark");
});

test("crest: with no infobox image, a P154 wordmark is passed over and the card keeps its stand-in badge", async () => {
  const dir = mkdtempSync(join(tmpdir(), "crest-"));
  const { result } = await withFakeWiki({ "Liverpool FC logo.svg": { w: 600, h: 180 } }, null, "Liverpool FC logo.svg", () => fetchCrest("Liverpool", dir, quietLog));
  assert.equal(result, null);
});

test("crest: of clubs that share a name, the best-known one is picked", () => {
  const search = [
    { id: "Q8682", label: "Real Madrid Club de Fútbol", description: "association football club in Madrid, Spain" },
    { id: "Q54922", label: "Real Madrid Baloncesto", description: "professional basketball team in Madrid, Spain" },
    { id: "Q2469894", label: "Real Madrid", description: "Argentine football club" },
    { id: "Q6362982", label: "Real Madrid CF", description: "multi-sport club" },
    { id: "Q12217", label: "Real Madrid Castilla", description: "association football reserve team of Real Madrid CF" },
    { id: "Q1246437", label: "Real Madrid C", description: "association football team in Spain" },
  ];
  assert.equal(pickClubHit(search, "Real Madrid", { Q8682: 180, Q2469894: 12, Q1246437: 9 })?.id, "Q8682");
  // no sitelink counts: search order
  assert.equal(pickClubHit(search, "Real Madrid")?.id, "Q8682");
  assert.equal(pickClubHit([{ id: "Q1", label: "Galatasaray S.K.", description: "multi-sport club in Istanbul" }, { id: "Q2", label: "Galatasaray S.K. (football)", description: "football club in Istanbul, Turkey" }], "Galatasaray")?.id, "Q2");
  assert.equal(pickClubHit([{ id: "Q1", label: "Galatasaray S.K.", description: "sports club in Istanbul" }], "Galatasaray")?.id, "Q1");
});
