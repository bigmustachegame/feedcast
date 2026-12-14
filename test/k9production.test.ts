import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import sharp from "sharp";
import { K9_FINALE_HOLD, K9_PACK_FINALE_HOLD, PACK_MAX_SEC, TC_MAX_SEC, packClips, revealTT, transferTimeline } from "../src/render/transferCard.js";
import { buildPackCaption, buildPackThreadsText, buildCaption, type CaptionInput } from "../src/transferpacks/caption.js";
import { AI_CALLS_PER_DAY, NEURONS_PER_CALL, classifyAiError, k9Face, listSeedFaces, resetK9Ai } from "../src/transferpacks/k9Face.js";
import { AI_CALLS_PER_DRY_RUN, MAX_FACE_TRIES, aiBudget, cardsAllowed, gatherPack, parseMaxPosts, readyCard, runPipeline, type PackCard } from "../src/transferpacks/pipeline.js";
import { TpStore } from "../src/transferpacks/state.js";
import { syncBranch } from "../src/publish/mediaHost.js";
import { publishYoutubeShort, uploadTimeoutMs } from "../src/transferpacks/youtube.js";
import { csvRecords, findClubUid, findPlayer, loadK9Assets, logoPathOf, facePathOf, parseCsv, positionName } from "../src/transferpacks/k9Assets.js";
import { buildK9Card, fmPortraitCheck } from "../src/transferpacks/k9Card.js";
import { manualCandidates, parseManual } from "../src/transferpacks/manual.js";
import { buyerKey, packMates } from "../src/transferpacks/pack.js";
import { noop } from "./helpers-k9.js";
import { k9FigureLayer } from "../src/render/k9Theme.js";
import { cardMoney } from "../src/transferpacks/money.js";
import type { Candidate } from "../src/transferpacks/types.js";
import type { DealFacts } from "../src/transferpacks/lines.js";

// --- timing: the finished card stays 1.5 s longer ----------------------------------------------------------------------------------------

const withK9 = <T>(fn: () => T): T => {
  const prev = process.env.TP_THEME;
  process.env.TP_THEME = "k9";
  try {
    return fn();
  } finally {
    if (prev === undefined) delete process.env.TP_THEME;
    else process.env.TP_THEME = prev;
  }
};

test("timing: single k9 reel holds the finished card 3.2 s (1.5 s more than before) and stays within 16.5 s", () => {
  assert.equal(K9_FINALE_HOLD, 1.7 + 1.5);
  const tt = revealTT(false);
  const tl = transferTimeline(null, tt.finale + K9_FINALE_HOLD)!;
  assert.ok(tl, "timeline fits TC_MAX_SEC");
  assert.ok(Math.abs(tl.flipAt - (tt.finale + K9_FINALE_HOLD)) < 0.011, "flip waits 3.2 s after the finale");
  assert.ok(tl.total <= 16.5 && tl.total <= TC_MAX_SEC, `single reel ${tl.total} s`);
  assert.ok(tl.total > 14, "and it really got longer");
});

test("timing: every card of a pack holds its finished state 1.5 s longer; N=3 stays within 21.5 s", () => {
  assert.equal(K9_PACK_FINALE_HOLD, 0.75 + 1.5);
  withK9(() => {
    for (const n of [1, 2, 3]) {
      const clips = packClips(n);
      for (const c of clips) assert.ok(Math.abs(c.tl.flipAt - (c.seg.tt.finale + K9_PACK_FINALE_HOLD)) < 0.011, "exit 2.25 s after the finale");
      assert.equal(clips.at(-1)!.seg.exit, "flip");
      assert.ok(clips.slice(0, -1).every((c) => c.seg.exit === "swipe"));
      const total = clips.reduce((x, c) => x + c.tl.total, 0);
      assert.ok(total <= PACK_MAX_SEC, `${n} cards ${total} s`);
      if (n === 3) assert.ok(total <= 21.5, `3 cards ${total} s`);
    }
  });
});

// --- FM assets: csv, uid lookup, collisions, fallbacks -------------------------------------------------------------------------------------------

function fixtureAssets(extra = true): string {
  const dir = mkdtempSync(join(tmpdir(), "tp-assets-"));
  mkdirSync(join(dir, "data"), { recursive: true });
  mkdirSync(join(dir, "faces"));
  mkdirSync(join(dir, "logos"));
  writeFileSync(
    join(dir, "data/fm27_players_uid.csv"),
    "﻿uid,name,club,birth_year,nat,has_face\r\n" +
      [
        "1,Erling Haaland,Manchester City,2000,Norveç,1",
        "2,Erling Knudtzon,IF Ready,1988,Norveç,1",
        "10,Victor Osimhen,Galatasaray A.Ş.,1998,Nijerya,1",
        "11,Victor Osimhen,Lille U19,2009,Fransa,1",
        "20,Bremer,Juventus,1997,Brezilya,1",
        "21,Bremer,Bremer SV,1999,Almanya,1",
        "30,\"Smith, John\",Foo FC,1990,İngiltere,1",
        "31,John Smith,Bar FC,1991,İngiltere,1",
        "32,John Smith,Baz FC,1992,İngiltere,1",
        "40,Nobody Face,Foo FC,1990,İngiltere,0",
      ].join("\r\n") +
      "\r\n",
  );
  writeFileSync(
    join(dir, "data/fm27_clubs_uid.csv"),
    "uid,name,short_name,has_logo\n" + ["679,Manchester City,Man City,1", "1871,Galatasaray,Galatasaray,1", "5000,Galatasaray U19,Gala U19,1", "1139,Juventus,Juventus,1", "700,Nologo FC,Nologo,0"].join("\n") + "\n",
  );
  if (extra) writeFileSync(join(dir, "data/fm27_players_extra.csv"), "uid,foot,height_cm,position,club_uid,reputation\n" + ["1,L,195,ST,679,9000", "10,Rechts,186,ST,1871", "20,R,188,DC,1139", "21,,,,"].join("\n") + "\n");
  writeFileSync(join(dir, "faces/face_1.png"), "x");
  writeFileSync(join(dir, "logos/1871_club.png"), "x");
  return dir;
}

test("csv: BOM, CRLF, quoted comma", () => {
  assert.deepEqual(parseCsv("﻿a,b\r\n1,\"x, y\"\r\n"), [["a", "b"], ["1", "x, y"]]);
  assert.deepEqual(csvRecords("a,b\n1,2\n"), [{ a: "1", b: "2" }]);
});

test("assets: missing folder or uid tables -> null, never a throw; a missing extra table only drops foot / height / position", () => {
  assert.equal(loadK9Assets(null), null);
  assert.equal(loadK9Assets(join(tmpdir(), "does-not-exist-tp")), null);
  const empty = mkdtempSync(join(tmpdir(), "tp-assets-"));
  assert.equal(loadK9Assets(empty), null);
  const a = loadK9Assets(fixtureAssets(false))!;
  assert.equal(a.extra.size, 0);
  assert.equal(findPlayer(a, { names: ["Erling Haaland"], club: "Manchester City" })?.player.uid, "1");
});

test("uid lookup: name + current club settles namesakes; age is the second key; a wrong face is worse than none", () => {
  const a = loadK9Assets(fixtureAssets())!;
  // same name twice: the club decides
  assert.equal(findPlayer(a, { names: ["Victor Osimhen"], club: "Galatasaray" })?.player.uid, "10");
  assert.equal(findPlayer(a, { names: ["Victor Osimhen"], club: "Lille" })?.player.uid, "11");
  // no club hint: the age decides (2026 - 1998 = 28)
  assert.equal(findPlayer(a, { names: ["Victor Osimhen"], age: 28, year: 2026 })?.player.uid, "10");
  // a single-name player: club picks Juventus, not the Bremer SV namesake
  assert.equal(findPlayer(a, { names: ["Gleison Bremer", "Bremer"], club: "Juventus" })?.player.uid, "20");
  // surname alone is not enough ("Erling Knudtzon" is another man)
  assert.equal(findPlayer(a, { names: ["Erling Haaland"], club: "Manchester City" })?.player.uid, "1");
  // two unrelated John Smiths, no hint: refuse
  assert.equal(findPlayer(a, { names: ["John Smith"] }), null);
  assert.equal(findPlayer(a, { names: ["John Smith"], club: "Baz FC" })?.player.uid, "32");
  // no face in FM: never returned
  assert.equal(findPlayer(a, { names: ["Nobody Face"], club: "Foo FC" }), null);
  // unknown player
  assert.equal(findPlayer(a, { names: ["Totally Unknown"], club: "X" }), null);
  // quoted name with a comma loads as one name
  assert.equal(a.players.find((p) => p.uid === "30")?.name, "Smith, John");
});

test("assets: foot, height and position from the extra table, FM codes mapped to card names", () => {
  const a = loadK9Assets(fixtureAssets())!;
  assert.deepEqual(a.extra.get("1"), { foot: "left", heightCm: 195, position: "ST", clubUid: "679", reputation: 9000 });
  assert.equal(a.extra.get("10")?.foot, "right", "German foot words accepted");
  assert.equal(a.extra.get("21")?.foot, undefined);
  for (const [fm, card] of Object.entries({ DC: "CB", DL: "LB", DR: "RB", MC: "CM", DMC: "DM", AMC: "AM", AML: "LW", AMR: "RW", ML: "LM", MR: "RM", WBL: "LWB", WBR: "RWB", ST: "ST", GK: "GK" })) assert.equal(positionName(fm, "MID"), card, fm);
  assert.equal(positionName("XYZ", "DEF"), "DEF");
  assert.equal(positionName(undefined, "FWD"), "FWD");
});

test("club logo: exact name first, a club with a logo wins, missing file -> null (text crest)", () => {
  const a = loadK9Assets(fixtureAssets())!;
  assert.equal(findClubUid(a, "Galatasaray"), "1871");
  assert.equal(findClubUid(a, "Man City"), "679");
  assert.equal(findClubUid(a, "Unknown Club"), null);
  assert.ok(logoPathOf(a, "Galatasaray")!.endsWith("1871_club.png"));
  assert.equal(logoPathOf(a, "Manchester City"), null, "uid known, file not in the folder");
  assert.equal(logoPathOf(a, "Unknown Club"), null);
  assert.equal(facePathOf(a, "1") !== null, true);
  assert.equal(facePathOf(a, "999"), null);
});

// --- illustrated face: cache, errors, fallback --------------------------------------------------------------------------------------------------

test("Cloudflare errors: 3030 flagged and quota are told apart from other failures", () => {
  assert.match(classifyAiError(200, [{ code: 3030, message: "output flagged" }]).message, /3030/);
  assert.equal(classifyAiError(200, [{ code: 3030, message: "x" }]).constructor.name, "OutputFlagged");
  assert.equal(classifyAiError(429, []).constructor.name, "QuotaError");
  assert.equal(classifyAiError(400, [{ code: 4006, message: "you have used up your daily free allocation of 10,000 neurons" }]).constructor.name, "QuotaError");
  assert.equal(classifyAiError(500, [{ code: 1, message: "boom" }]).constructor.name, "Error");
});

const facePng = () => sharp({ create: { width: 600, height: 600, channels: 4, background: { r: 200, g: 150, b: 120, alpha: 1 } } }).png().toBuffer();

test("k9Face: a cached portrait is ready at no cost; no FM file = skip; no AI = defer (never a fallback face), nothing is uploaded or written", async () => {
  const cache = mkdtempSync(join(tmpdir(), "tp-k9cache-"));
  const savedRepo = process.env.MEDIA_REPO;
  delete process.env.MEDIA_REPO;
  try {
    const png = await facePng();
    writeFileSync(join(cache, "7.png"), png);
    const hit = await k9Face("7", null, noop, { cacheDir: cache, allowAi: false });
    assert.equal(hit.status === "ready" && hit.face.mode, "cached");
    assert.equal(hit.status === "ready" && hit.face.upload, undefined);
    assert.equal((await k9Face("8", null, noop, { cacheDir: cache, allowAi: false })).status, "skip");
    const fm = join(cache, "fm.png");
    writeFileSync(fm, png);
    const out = await k9Face("9", fm, noop, { cacheDir: cache, allowAi: false });
    assert.deepEqual([out.status, out.status === "defer" && out.counts], ["defer", false]);
    assert.ok(!existsSync(join(cache, "9.png")) && !existsSync(join(cache, "9.fallback.png")), "no fallback face is made");
    assert.equal((await k9Face("10", join(cache, "missing.png"), noop, { cacheDir: cache, allowAi: false })).status, "skip");
  } finally {
    if (savedRepo !== undefined) process.env.MEDIA_REPO = savedRepo;
  }
});

/** Runs fn with a fake Cloudflare answer and credentials set. */
async function withCloudflare<T>(answer: () => Response, fn: (calls: () => number) => Promise<T>): Promise<T> {
  const saved = { fetch: globalThis.fetch, id: process.env.CF_ACCOUNT_ID, tok: process.env.CF_API_TOKEN, repo: process.env.MEDIA_REPO };
  let n = 0;
  globalThis.fetch = (async () => (n++, answer())) as typeof fetch;
  process.env.CF_ACCOUNT_ID = "acc";
  process.env.CF_API_TOKEN = "tok";
  delete process.env.MEDIA_REPO;
  try {
    return await fn(() => n);
  } finally {
    globalThis.fetch = saved.fetch;
    for (const [k, v] of [["CF_ACCOUNT_ID", saved.id], ["CF_API_TOKEN", saved.tok], ["MEDIA_REPO", saved.repo]] as const) (v === undefined ? delete process.env[k] : (process.env[k] = v));
  }
}
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

test("defer: Cloudflare 3030 counts as a try; quota 429/4006 does not and switches the AI off for the run; the daily budget defers without any call", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tp-k9cache-"));
  const fm = join(dir, "fm.png");
  writeFileSync(fm, await facePng());
  await withCloudflare(() => json(200, { success: false, errors: [{ code: 3030, message: "output flagged" }] }), async (calls) => {
    resetK9Ai(6);
    const o = await k9Face("1", fm, noop, { cacheDir: dir });
    assert.deepEqual(o.status === "defer" && [o.counts, /3030/.test(o.reason)], [true, true]);
    assert.equal(calls(), 1);
    assert.ok(!existsSync(join(dir, "1.png")));
  });
  await withCloudflare(() => json(429, { success: false, errors: [{ code: 4006, message: "you have used up your daily free allocation of 10,000 neurons" }] }), async (calls) => {
    resetK9Ai(6);
    const o = await k9Face("2", fm, noop, { cacheDir: dir });
    assert.deepEqual(o.status === "defer" && [o.counts, /quota/.test(o.reason)], [false, true]);
    // the next player of the same run does not even ask again
    const o2 = await k9Face("3", fm, noop, { cacheDir: dir });
    assert.equal(o2.status, "defer");
    assert.equal(calls(), 1, "one call burned, then the AI is off");
  });
  await withCloudflare(() => json(200, {}), async (calls) => {
    resetK9Ai(0);
    const o = await k9Face("4", fm, noop, { cacheDir: dir });
    assert.deepEqual(o.status === "defer" && [o.counts, /daily AI budget/.test(o.reason)], [false, true]);
    assert.equal(calls(), 0);
  });
  resetK9Ai();
});

test("budget: neurons per call and the default daily calls follow the Cloudflare price (10,000 free neurons)", () => {
  assert.ok(NEURONS_PER_CALL >= 1363.64 + 181.82, "worst case: first output MP plus one input MP");
  assert.equal(AI_CALLS_PER_DAY, Math.floor(10_000 / NEURONS_PER_CALL));
  assert.ok(AI_CALLS_PER_DAY * NEURONS_PER_CALL <= 10_000);
});

const fakeDeal = (over: Record<string, unknown> = {}): any => ({ fullName: "Erling Haaland", spokenName: "Erling Haaland", from: "Manchester City", to: "Galatasaray", position: "FWD", facts: { nationality: "Norway", countryCode: "no", career: { apps: 0, goals: 0 }, checks: [], age: 26 }, views: 5000, cutoutPath: "", cutoutStyle: { zoom: 1 }, crests: { from: null, to: null }, ...over });

test("k9Card: no FM player -> skip; face file in the assets but AI off -> defer; cached portrait -> ready with FM logo, foot, position and height", async () => {
  const dir = fixtureAssets();
  writeFileSync(join(dir, "faces/face_1.png"), await facePng());
  const a = loadK9Assets(dir)!;
  const cache = mkdtempSync(join(tmpdir(), "tp-k9cache-"));
  const args = { deal: fakeDeal(), stage: "hot" as const, stats: [{ value: 26, label: "AGE" }], money: undefined, headline: "h", seed: 1, assets: a, log: noop, cacheDir: cache, allowAi: false };
  const none = await buildK9Card({ ...args, deal: fakeDeal({ fullName: "Totally Unknown", spokenName: "Totally Unknown" }) });
  assert.equal(none.status, "skip");
  const wait = await buildK9Card(args);
  assert.equal(wait.status, "defer");
  writeFileSync(join(cache, "1.png"), await facePng());
  const ok = await buildK9Card(args);
  assert.equal(ok.status, "ready");
  if (ok.status !== "ready") return;
  assert.equal(ok.parts.input.cutoutPath, join(cache, "1.png"));
  assert.equal(ok.parts.input.foot, "left");
  assert.equal(ok.parts.input.position, "ST");
  assert.ok(ok.parts.input.stats.some((s) => s.label === "CM" && s.value === 195), "height from the FM table when Wikipedia has none");
  assert.ok(ok.parts.input.to.crestPath?.endsWith("1871_club.png"), "FM logo of the buying club");
  assert.equal(ok.parts.audit.logoFrom, "shield", "no logo file for the selling club: the card draws its text crest");
  assert.ok(ok.parts.upload, "a portrait found only in the local cache is pushed to the media repo");
});

test("pipeline: a deferred rumour stays in the pool and is retried; after MAX_FACE_TRIES real failures Cloudflare is not asked again but the rumour keeps waiting for the Kaggle face job; a player with no FM face is failed for good", async () => {
  const dir = fixtureAssets();
  writeFileSync(join(dir, "faces/face_1.png"), await facePng());
  const a = loadK9Assets(dir)!;
  const cache = mkdtempSync(join(tmpdir(), "tp-k9cache-"));
  process.env.TP_K9_CACHE = cache;
  const prevTheme = process.env.TP_THEME;
  process.env.TP_THEME = "k9";
  const now = new Date();
  const o: any = { log: noop, now, allowAi: false };
  try {
    const c = cand("Erling Haaland", "Galatasaray", "hot");
    // quota / budget style deferral (AI off): no try is counted, never failed, never published
    assert.equal(await readyCard(o, c, fakeDeal(), 1, a), null);
    assert.equal(c.failed, undefined);
    assert.equal(c.deferred?.tries, 0);
    assert.match(c.deferred!.reason, /AI generation disabled/);
    // the portrait appears later (generated on another run / day): the same rumour is now ready
    writeFileSync(join(cache, "1.png"), await facePng());
    const card = await readyCard(o, c, fakeDeal(), 1, a);
    assert.ok(card?.parts);
    // unknown player: failed for good, logged
    const u = cand("Totally Unknown", "Galatasaray");
    assert.equal(await readyCard(o, u, fakeDeal({ fullName: "Totally Unknown", spokenName: "Totally Unknown" }), 1, a), null);
    assert.match(u.failed ?? "", /no FM player/);
    // real failures: 3030 each time -> Cloudflare is not asked after the third, the rumour is NOT dropped (the Kaggle job can still make the portrait)
    const f = cand("Erling Haaland", "Galatasaray", "hot");
    rmSync(join(cache, "1.png"));
    await withCloudflare(() => json(200, { success: false, errors: [{ code: 3030, message: "output flagged" }] }), async (calls) => {
      resetK9Ai(6);
      const oo = { ...o, allowAi: true };
      for (let i = 1; i <= 3; i++) {
        assert.equal(await readyCard(oo, f, fakeDeal(), 1, a), null);
        assert.equal(f.deferred?.tries, i);
        assert.equal(f.failed, undefined, "still waiting, not failed");
        assert.equal(f.deferred?.uid, "1", "the exact FM uid is kept for the face queue");
      }
      assert.equal(calls(), 3);
      assert.equal(await readyCard(oo, f, fakeDeal(), 1, a), null);
      assert.equal(calls(), 3, "no 4th Cloudflare call for this rumour");
      assert.equal(f.deferred?.tries, MAX_FACE_TRIES);
      // the Kaggle job seeds the portrait: the same rumour is ready on the next run
      writeFileSync(join(cache, "1.png"), await facePng());
      assert.ok((await readyCard(oo, f, fakeDeal(), 1, a))?.parts);
    });
    resetK9Ai();
  } finally {
    delete process.env.TP_K9_CACHE;
    if (prevTheme === undefined) delete process.env.TP_THEME;
    else process.env.TP_THEME = prevTheme;
  }
});

test("pack: only cards with a portrait join; companions without one are left out; the lead alone is a single reel", async () => {
  const mk = (n: string): PackCard => ({ c: cand(n, "Galatasaray"), deal: fakeDeal({ fullName: n }) });
  const lead = mk("Lead");
  const mates = ["Ready", "Deferred", "Ready2"];
  const prepare = async (n: string) => (n === "Deferred" ? null : mk(n));
  const three = await gatherPack(lead, mates, prepare);
  assert.deepEqual(three.map((x) => x.deal.fullName), ["Lead", "Ready", "Ready2"]);
  const single = await gatherPack(lead, ["Deferred"], prepare);
  assert.equal(single.length, 1);
});

test("portrait check: true only when the FM face file (or an already generated portrait) really exists", () => {
  const a = loadK9Assets(fixtureAssets())!;
  const cacheDir = mkdtempSync(join(tmpdir(), "tp-k9cache-"));
  const chk = fmPortraitCheck(a, cacheDir).hasFmPortrait!;
  assert.equal(chk(["Erling Haaland"], "Manchester City", 26), true, "face_1.png is in the folder");
  assert.equal(chk(["Victor Osimhen"], "Galatasaray", 28), false, "in the table, but no face file in the subset");
  writeFileSync(join(cacheDir, "10.png"), "x");
  assert.equal(chk(["Victor Osimhen"], "Galatasaray", 28), true, "an already generated portrait is enough");
  assert.equal(chk(["Totally Unknown"], "X", undefined), false);
});

// --- pack grouping --------------------------------------------------------------------------------------------------------------------------------

const cand = (player: string, to: string, stage: Candidate["stage"] = "warm"): Candidate => ({
  key: `${player}>${to}`,
  item: { id: player, feedId: "f", title: "t", summary: "", link: "", source: "s", publishedAt: new Date().toISOString(), trust: 5 },
  cls: { index: 0, player, fromClub: "X", toClub: to, position: "FWD", role: "striker", nationality: null, stage, quote: "q" },
  stage,
  firstSeen: new Date().toISOString(),
});
const ranked = (...c: Candidate[]) => c.map((x, i) => ({ c: x, score: 100 - i }));

test("pack: same buying club (any spelling) groups up to 3 in score order; other clubs and the same player twice stay out", () => {
  assert.equal(buyerKey("Man Utd"), buyerKey("Manchester United"));
  const r = ranked(cand("Haaland", "Galatasaray"), cand("Kane", "Chelsea"), cand("Yamal", "Galatasaray"), cand("Haaland", "Galatasaray", "hot"), cand("Militao", "Galatasaray"), cand("Osimhen", "Galatasaray"));
  const g = packMates(r[0], r.slice(1));
  assert.deepEqual(g.map((x) => x.c.cls.player), ["Haaland", "Yamal", "Militao"]);
  // a lone rumour is a single card
  assert.deepEqual(packMates(r[1], r.filter((x) => x !== r[1])).map((x) => x.c.cls.player), ["Kane"]);
  // two cards
  const two = ranked(cand("A Player", "Arsenal"), cand("B Player", "Arsenal"));
  assert.equal(packMates(two[0], two.slice(1)).length, 2);
});

// --- captions -------------------------------------------------------------------------------------------------------------------------------------

const capIn = (name: string, from: string, stage: DealFacts["stage"], photo = true): CaptionInput => ({
  facts: { stage, from, to: "Galatasaray", name, role: "striker", fame: "", quote: "bid" },
  fullName: name,
  age: 26,
  nationality: "Norway",
  photo: photo ? { author: "Someone", license: "CC BY 4.0" } : undefined,
});

test("captions: single card with an illustrated portrait has no photo credit; a pack caption covers every player and names no source", () => {
  const single = buildCaption(capIn("Erling Haaland", "Manchester City", "hot", false));
  assert.ok(!/Photo:/.test(single));
  assert.ok(/Photo: Someone/.test(buildCaption(capIn("Erling Haaland", "Manchester City", "hot", true))));
  const cards = [capIn("Erling Haaland", "Manchester City", "hot", false), capIn("Lamine Yamal", "Barcelona", "warm", false), capIn("Éder Militão", "Real Madrid", "sealed", true)];
  const cap = buildPackCaption(cards);
  for (const n of ["Erling Haaland", "Lamine Yamal", "Éder Militão"]) assert.ok(cap.includes(n), n);
  assert.match(cap, /^(🚨|🔥|👀) Galatasaray (chases 3 targets|is chasing 3 targets|has 3 targets on the list|is eyeing 3 targets)\n/);
  assert.match(cap, /Erling Haaland \(Manchester City\) · HOT 🟠/);
  assert.match(cap, /Éder Militão \(Real Madrid\) · SEALED 🟢/);
  assert.equal((cap.match(/Photo:/g) ?? []).length, 1, "only the card that shows a photo is credited");
  assert.ok(!/Romano|Ornstein|Sky|BBC|Fabrizio/.test(cap));
  const th = buildPackThreadsText(cards);
  assert.ok(th.length <= 500);
  assert.ok(th.includes("Galatasaray"));
  assert.ok(!/ (chase|are|have) /.test(cap.split("\n")[0]), "singular verbs");
});

// --- manual post -------------------------------------------------------------------------------------------------------------------------------------

test("manual: no player = normal run; inputs become deals with the typed stage and amount", () => {
  assert.equal(parseManual({}), null);
  assert.equal(parseManual({ MANUAL_PLAYER: "  " }), null);
  const d = parseManual({ MANUAL_PLAYER: "Erling Haaland", MANUAL_FROM_CLUB: "Manchester City", MANUAL_TO_CLUB: "Galatasaray", MANUAL_STAGE: "hot", MANUAL_FEE_M: "180", MANUAL_MONEY_KIND: "bid" })!;
  assert.deepEqual(d, [{ player: "Erling Haaland", fromClub: "Manchester City", toClub: "Galatasaray", stage: "hot", money: { bid: { currency: "EUR", millions: 180 } } }]);
  // defaults: stage warm, amount kind fee, decimal comma
  const e = parseManual({ MANUAL_PLAYER: "Bremer", MANUAL_TO_CLUB: "Galatasaray", MANUAL_FEE_M: "28,5" })!;
  assert.equal(e[0].stage, "warm");
  assert.deepEqual(e[0].money, { fee: { currency: "EUR", millions: 28.5 } });
  assert.equal(e[0].fromClub, undefined);
});

test("manual: extra players of the same buyer make a pack and inherit stage and kind; bad input fails loudly", () => {
  const d = parseManual({ MANUAL_PLAYER: "Erling Haaland", MANUAL_TO_CLUB: "Galatasaray", MANUAL_STAGE: "hot", MANUAL_FEE_M: "180", MANUAL_MONEY_KIND: "bid", MANUAL_EXTRA: "Lamine Yamal | Barcelona | warm | 250 | asking ; Éder Militão | Real Madrid" })!;
  assert.equal(d.length, 3);
  assert.deepEqual(d[1], { player: "Lamine Yamal", fromClub: "Barcelona", toClub: "Galatasaray", stage: "warm", money: { asking: { currency: "EUR", millions: 250 } } });
  assert.deepEqual(d[2], { player: "Éder Militão", fromClub: "Real Madrid", toClub: "Galatasaray", stage: "hot", money: undefined });
  const base = { MANUAL_PLAYER: "A B", MANUAL_TO_CLUB: "X FC" };
  assert.throws(() => parseManual({ MANUAL_PLAYER: "A B" }), /to_club is required/);
  assert.throws(() => parseManual({ ...base, MANUAL_STAGE: "cold" }), /stage must be one of/);
  assert.throws(() => parseManual({ ...base, MANUAL_FEE_M: "abc" }), /fee_m/);
  assert.throws(() => parseManual({ ...base, MANUAL_FEE_M: "900" }), /fee_m/);
  assert.throws(() => parseManual({ ...base, MANUAL_FEE_M: "5", MANUAL_MONEY_KIND: "wage" }), /money_kind/);
  assert.throws(() => parseManual({ ...base, MANUAL_EXTRA: "C D;E F;G H" }), /holds 3 cards/);
  assert.throws(() => parseManual({ ...base, MANUAL_EXTRA: "a b" }), /listed twice/);
});

test("manual: candidates carry no reporter or source, the stage as typed, a bid word for a bid, and a key that dedupes like news", () => {
  const now = new Date("2026-12-14T10:00:00Z");
  const [c] = manualCandidates([{ player: "Erling Haaland", fromClub: "Manchester City", toClub: "Galatasaray", stage: "hot", money: { bid: { currency: "EUR", millions: 180 } } }], now);
  assert.equal(c.stage, "hot");
  assert.equal(c.item.reporter, undefined);
  assert.equal(c.item.source, "manual");
  assert.match(c.cls.quote, /bid/);
  assert.equal(c.cls.fromClub, "Manchester City");
  assert.match(c.key, />galatasaray$/);
  assert.deepEqual(c.money, { bid: { currency: "EUR", millions: 180 } });
});

// --- money label follows the stage; silhouette is plain ---------------------------------------------------------------------------------------

test("money label: a fee or bid on a warm / hot rumour reads REPORTED, plain FEE only on sealed / packed, ASKING stays", () => {
  const fee = { fee: { currency: "EUR" as const, millions: 65 } };
  const bid = { bid: { currency: "EUR" as const, millions: 180 } };
  const ask = { asking: { currency: "EUR" as const, millions: 250 } };
  for (const st of ["warm", "hot", "cold"] as const) {
    assert.equal(cardMoney(fee, st)[0].label, "REPORTED FEE", st);
    assert.equal(cardMoney(bid, st)[0].label, "REPORTED BID", st);
    assert.equal(cardMoney(ask, st)[0].label, "ASKING", st);
  }
  for (const st of ["sealed", "packed"] as const) {
    assert.equal(cardMoney(fee, st)[0].label, "FEE", st);
    assert.equal(cardMoney(bid, st)[0].label, "BID", st);
    assert.equal(cardMoney(ask, st)[0].label, "ASKING", st);
  }
  // without a stage (classic card, old callers) nothing changes
  assert.equal(cardMoney(fee)[0].label, "FEE");
});

test("silhouette: plain black figure, no red question mark or text", async () => {
  const face = await sharp({ create: { width: 600, height: 700, channels: 4, background: { r: 200, g: 150, b: 120, alpha: 1 } } }).png().toBuffer();
  const sil = await k9FigureLayer(face, true);
  const { data } = await sharp(sil.buf).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  let bright = 0;
  for (let i = 0; i < data.length; i += 4) if (data[i + 3] > 200 && data[i] > 170 && data[i + 1] < 70) bright++;
  assert.equal(bright, 0, "no bright red pixels (the old '?' was K9.red)");
  const real = await k9FigureLayer(face, false);
  assert.notDeepEqual(sil.buf, real.buf);
});

test("figure layer: wide, narrow and very wide portraits all reach the name-band cut line (no gap under the neck)", async () => {
  // The band's top edge runs from y 716 (left) to y 658 (right) of the 936 px layer; the figure is cut along it, 5 px higher, so a portrait that reaches the band
  // ends at about y 690-705. A wide portrait fitted by width used to stop at ~y 560 and left a gap between the neck and the band.
  const lowestOpaqueRow = async (w: number, h: number): Promise<number> => {
    const face = await sharp({ create: { width: w, height: h, channels: 4, background: { r: 200, g: 150, b: 120, alpha: 1 } } }).png().toBuffer();
    const layer = await k9FigureLayer(face);
    const { data, info } = await sharp(layer.buf).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    let low = -1;
    for (let y = 0; y < info.height; y++) for (let x = 0; x < info.width; x++) if (data[(y * info.width + x) * 4 + 3] > 200) low = Math.max(low, y);
    return low;
  };
  for (const [w, h, what] of [[700, 660, "wide"], [400, 700, "narrow"], [1000, 500, "very wide"]] as const) {
    const low = await lowestOpaqueRow(w, h);
    assert.ok(low >= 685 && low <= 715, `${what} ${w}x${h}: lowest opaque row ${low} is not at the band cut line (685-715)`);
  }
});

// --- review fixes -------------------------------------------------------------------------------------------------------------------------------

test("max input: a whole number from 1 to the daily cap, anything else throws", () => {
  assert.equal(parseMaxPosts(undefined), undefined);
  assert.equal(parseMaxPosts(""), undefined);
  assert.equal(parseMaxPosts("2", 6), 2);
  assert.equal(parseMaxPosts(" 6 ", 6), 6);
  for (const bad of ["0", "-1", "abc", "2.5", "7", "NaN", "1e3"]) assert.throws(() => parseMaxPosts(bad, 6), /max must be a whole number from 1 to 6/, bad);
});

test("daily cap counts cards: a pack is trimmed to what is left; a manual post is not capped", () => {
  assert.equal(cardsAllowed(6, 4, 0, false), 2);
  assert.equal(cardsAllowed(6, 4, 1, false), 1);
  assert.equal(cardsAllowed(6, 6, 0, false), 0);
  assert.equal(cardsAllowed(6, 99, 0, true), Infinity);
});

test("AI budget: what is left of the day; a dry run only a small part of it; calls are counted even when the run throws", async () => {
  assert.equal(aiBudget(false, 0), AI_CALLS_PER_DAY);
  assert.equal(aiBudget(false, AI_CALLS_PER_DAY), 0);
  assert.equal(aiBudget(false, AI_CALLS_PER_DAY + 5), 0);
  assert.ok(aiBudget(true, 0) <= AI_CALLS_PER_DRY_RUN);
  assert.equal(aiBudget(true, AI_CALLS_PER_DAY), 0);
  // the run throws (k9 without assets): the finally still writes today's usage
  const prevTheme = process.env.TP_THEME;
  const prevAssets = process.env.TP_ASSETS_DIR;
  process.env.TP_THEME = "k9";
  delete process.env.TP_ASSETS_DIR;
  try {
    const dir = mkdtempSync(join(tmpdir(), "tp-state-"));
    const store = new TpStore(dir);
    const now = new Date("2026-12-14T10:00:00Z");
    store.state.aiUsage = { day: "2026-12-14", calls: 2 };
    await assert.rejects(runPipeline({ store, log: noop, now, dryRun: true, outRoot: dir }), /needs the FM assets/);
    assert.deepEqual(store.state.aiUsage, { day: "2026-12-14", calls: 2 });
    store.state.aiUsage = { day: "2026-12-13", calls: 5 };
    await assert.rejects(runPipeline({ store, log: noop, now, dryRun: true, outRoot: dir }));
    assert.deepEqual(store.state.aiUsage, { day: "2026-12-14", calls: 0 }, "a new UTC day starts from zero");
  } finally {
    if (prevTheme === undefined) delete process.env.TP_THEME;
    else process.env.TP_THEME = prevTheme;
    if (prevAssets !== undefined) process.env.TP_ASSETS_DIR = prevAssets;
  }
});

test("in-flight marker survives a restart: saved state reloads with the marker and the other cards of a pack", () => {
  const dir = mkdtempSync(join(tmpdir(), "tp-state-"));
  const a = new TpStore(dir);
  const pending = { id: "p1", key: "k1", player: "A", fromClub: "X", toClub: "Y", stage: "hot" as const, evidence: "e", caption: "cap", photo: { author: "", license: "", pageUrl: "" } };
  a.setInflight({ postId: "p1", stage: "publishing", startedAt: "2026-12-14T10:00:00.000Z", captionHead: "cap", pending, more: [{ ...pending, id: "p1-c2", key: "k2" }] });
  a.save();
  const b = new TpStore(dir);
  assert.equal(b.state.inflight?.stage, "publishing");
  assert.equal(b.state.inflight?.more?.[0].id, "p1-c2");
});

test("media branch: a failed fetch of an EXISTING branch throws (no orphan force-push); only a confirmed absent branch is created; an unreachable remote throws", () => {
  const ok = (calls: string[]) => (args: string[]) => (calls.push(args[0]), "");
  const c1: string[] = [];
  assert.equal(syncBranch(ok(c1), "main", []), true);
  assert.deepEqual(c1, ["fetch"]);
  // fetch fails, ls-remote answers nothing: the branch is absent, start a new one
  const absent = (args: string[]) => {
    if (args[0] === "fetch") throw new Error("fatal: couldn't find remote ref main");
    return "";
  };
  assert.equal(syncBranch(absent, "main", []), false);
  // fetch fails but the branch is there: refuse
  const exists = (args: string[]) => {
    if (args[0] === "fetch") throw new Error("early EOF");
    return "abc123\trefs/heads/main\n";
  };
  assert.throws(() => syncBranch(exists, "main", []), /could not fetch the existing branch main/);
  // the remote cannot be asked at all: refuse
  const down = () => {
    throw new Error("Could not resolve host");
  };
  assert.throws(() => syncBranch(down, "main", []), /Could not resolve host/);
});

test("youtube: every request has a deadline, the upload one grows with the file", async () => {
  assert.equal(uploadTimeoutMs(1024), 120_000);
  assert.ok(uploadTimeoutMs(50 * 1048576) > 120_000);
  assert.equal(uploadTimeoutMs(10 * 1024 * 1048576), 900_000);
  const dir = mkdtempSync(join(tmpdir(), "tp-yt-"));
  const mp4 = join(dir, "r.mp4");
  writeFileSync(mp4, Buffer.alloc(2048));
  const seen: (AbortSignal | null | undefined)[] = [];
  const f = (async (url: string, init?: RequestInit) => {
    seen.push(init?.signal);
    if (String(url).includes("oauth2")) return new Response(JSON.stringify({ access_token: "t" }), { status: 200 });
    if (String(url).includes("uploadType=resumable")) return new Response("", { status: 200, headers: { location: "https://upload.example/session" } });
    return new Response(JSON.stringify({ id: "vid1" }), { status: 200 });
  }) as unknown as typeof fetch;
  const r = await publishYoutubeShort("Headline\n\n#a", { dryRun: false, log: noop, creds: { clientId: "i", clientSecret: "s", refreshToken: "r" }, videoPath: mp4, fetch: f });
  assert.equal(r.id, "vid1");
  assert.equal(seen.length, 3);
  assert.ok(seen.every((s) => s instanceof AbortSignal), "token, start and upload all carry a signal");
});

test("seed: only <uid>.png portraits that are real images are picked, FM originals and fallbacks never", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tp-seed-"));
  const png = await facePng();
  for (const f of ["29179241.png", "7.png", "face_29179241.png", "9.fallback.png", "5.in.png", "notes.png"]) writeFileSync(join(dir, f), png);
  writeFileSync(join(dir, "8.png"), "not an image");
  writeFileSync(join(dir, "readme.txt"), "x");
  const { ok, refused } = await listSeedFaces(dir);
  assert.deepEqual(ok.map((x) => x.uid).sort(), ["29179241", "7"]);
  assert.ok(refused.some((r) => r.file === "8.png"));
  assert.ok(refused.some((r) => r.file === "face_29179241.png"));
  assert.ok(!ok.some((x) => /face_|fallback|\.in\./.test(x.path)));
});
