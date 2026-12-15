import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { buildCaption, buildThreadsText, hashtags, photoLine, type CaptionInput } from "../src/transferpacks/caption.js";
import { dealKey, validateAnswer, playerKey } from "../src/transferpacks/classify.js";
import { TP_FEEDS, feedsForSourceTiers, reporterOfFeed, sourceTiersFromEnv } from "../src/transferpacks/feeds.js";
import { selectItems, tpFeeds } from "../src/transferpacks/ingest.js";
import { headlineLine, hotKind, voiceLine, type DealFacts } from "../src/transferpacks/lines.js";
import { clubTier, fameWord, preScore } from "../src/transferpacks/rank.js";
import { maxAgeFromEnv, overMaxAge, positionGroup, sameName } from "../src/transferpacks/resolve.js";
import { sourceOf } from "../src/transferpacks/source.js";
import { canPost, replaces, sameDeal, TpStore } from "../src/transferpacks/state.js";
import { checkEvidence, enforceStage, isSubstring, supportsStage } from "../src/transferpacks/stage.js";
import type { Candidate, ItemSnapshot } from "../src/transferpacks/types.js";
import { DEAL_STAGES, type DealStage } from "../src/render/dealStage.js";
import { TC_MAX_SEC, TT, transferTimeline } from "../src/render/transferCard.js";
import type { RawItem } from "../src/types.js";

// --- stage evidence -----------------------------------------------------------------------------------------------------

test("stage: the claimed stage stands when the quote has its wording", () => {
  assert.deepEqual(enforceStage("warm", "Arsenal are interested in the winger"), { stage: "warm" });
  assert.deepEqual(enforceStage("hot", "PSV have submitted a bid for De Bruyne"), { stage: "hot" });
  assert.deepEqual(enforceStage("sealed", "Arsenal have agreed a fee with Juventus, medical booked"), { stage: "sealed" });
  assert.deepEqual(enforceStage("packed", "Chelsea have officially announced the signing"), { stage: "packed" });
  assert.deepEqual(enforceStage("cold", "Talks are off after the player rejected the move"), { stage: "cold" });
});

test("stage: a claim the quote does not support is downgraded one level at a time, never raised", () => {
  const e = enforceStage("hot", "Man Utd told chances of signing Victor Osimhen amid claims he wants transfer");
  assert.equal(e?.stage, "warm");
  assert.match(e?.note ?? "", /claimed hot, evidence supports warm/);
  assert.equal(enforceStage("packed", "Arsenal have agreed a deal with Juventus")?.stage, "sealed");
  assert.equal(enforceStage("sealed", "Arsenal have made a bid for the winger")?.stage, "hot");
  assert.equal(enforceStage("warm", "Arsenal have made a bid for the winger"), null, "a warm claim is never raised to hot; no warm wording means drop")
});

test("stage: a quote with no wording at all drops the candidate", () => {
  assert.equal(enforceStage("warm", "The winger was on the bench at the weekend"), null);
  assert.equal(enforceStage("cold", "Arsenal are interested in the winger")?.stage, "warm");
});

test("stage: hedges and denials void sealed and packed", () => {
  assert.equal(supportsStage("Arsenal are close to an agreement", "sealed"), false);
  assert.equal(supportsStage("An official announcement is expected on Monday", "packed"), false);
  assert.equal(supportsStage("The clubs have not yet agreed a fee", "sealed"), false);
  assert.equal(supportsStage("Arsenal agreed a fee with Juventus", "sealed"), true);
});

test("stage: personal terms are HOT, not SEALED", () => {
  assert.equal(enforceStage("sealed", "Arsenal have agreed personal terms with the player")?.stage, "hot");
  assert.equal(enforceStage("sealed", "The winger has agreed to join Arsenal")?.stage !== "sealed", true);
});

test("stage: Turkish wording per stage", () => {
  assert.equal(supportsStage("Fenerbahçe forvet için ilgileniyor", "warm"), true);
  assert.equal(supportsStage("Galatasaray resmi teklif yaptı", "hot"), true);
  assert.equal(supportsStage("Görüşmeler ilerledi, şahsi şartlar netleşti", "hot"), true);
  assert.equal(supportsStage("Kulüpler arasında anlaşma sağlandı, sağlık kontrolü yarın", "sealed"), true);
  assert.equal(supportsStage("Beşiktaş transferi KAP'a bildirdi, resmen açıklandı", "packed"), true);
  assert.equal(supportsStage("Oyuncu teklifi reddetti", "cold"), true);
  assert.equal(supportsStage("Görüşmeler bitti", "cold"), true);
  // the verb comes last in Turkish: the negative form must not count, and "resmi açıklama bekleniyor" is not official
  assert.equal(supportsStage("Henüz anlaşma sağlanamadı", "sealed"), false);
  assert.equal(supportsStage("Resmi açıklama bekleniyor", "packed"), false);
  assert.equal(supportsStage("Oyuncuyla şahsi şartlarda anlaştı", "sealed"), false);
  assert.equal(enforceStage("packed", "Kulüpler anlaştı, sağlık kontrolü yapılacak")?.stage, "sealed");
});

test("stage: the quote must be verbatim in the item text", () => {
  const text = "Arsenal enquire about Juventus winger Kenan Yildiz for January move";
  assert.equal(isSubstring("Arsenal enquire about Juventus winger", text), true);
  assert.equal(isSubstring("arsenal ENQUIRE about juventus winger", text), true, "case does not matter");
  assert.equal(isSubstring("Arsenal bid for Juventus winger", text), false);
  assert.equal(checkEvidence("warm", "Arsenal have made a bid for Yildiz", text).ok, false);
  assert.equal(checkEvidence("warm", "Arsenal enquire about Juventus winger", text).ok, true);
  assert.equal(isSubstring("short", "short text"), false, "a quote under 8 characters proves nothing");
});

// --- classifier answer validation -----------------------------------------------------------------------------------------

const item = (over: Partial<ItemSnapshot> = {}): ItemSnapshot => ({ id: "a1", feedId: "tp-romano", title: "Arsenal enquire about Juventus winger Kenan Yildiz for January move", summary: "", link: "", source: "Google News", publishedAt: new Date().toISOString(), trust: 7, ...over });
const row = (over: Record<string, unknown> = {}) => ({ index: 0, player: "Kenan Yildiz", fromClub: "Juventus", toClub: "Arsenal", position: "FWD", role: "winger", nationality: null, stage: "WARM", quote: "Arsenal enquire about Juventus winger", ...over });

test("validateAnswer: keeps a good row, drops invented players, clubs and quotes", () => {
  const items = [item()];
  const ok = validateAnswer({ items: [row()] }, items);
  assert.equal(ok.candidates.length, 1);
  assert.equal(ok.candidates[0].stage, "warm");
  assert.equal(ok.candidates[0].key, dealKey("Kenan Yildiz", "Arsenal"));
  assert.match(validateAnswer({ items: [row({ player: "Erling Haaland" })] }, items).dropped[0].why, /not named/);
  assert.match(validateAnswer({ items: [row({ toClub: "Real Madrid" })] }, items).dropped[0].why, /not named/);
  assert.match(validateAnswer({ items: [row({ quote: "Arsenal have made a huge bid for Yildiz" })] }, items).dropped[0].why, /not in the item text/);
  assert.equal(validateAnswer({ items: [row({ stage: "PACKED" })] }, items).candidates[0].stage, "warm", "a packed claim on enquiry wording goes down to warm");
  assert.throws(() => validateAnswer({ nope: 1 }, items));
});

test("deal key: the same move written two ways is one deal", () => {
  assert.equal(playerKey("Rafa Leão"), playerKey("Rafael Leão"));
  assert.equal(dealKey("Rafa Leão", "Man Utd"), dealKey("Rafael Leão", "Manchester United"));
  assert.notEqual(dealKey("Rafael Leão", "Arsenal"), dealKey("Rafael Leão", "Chelsea"));
});

// --- dedupe, stage changes, limits ----------------------------------------------------------------------------------------

test("dedupe: a deal posts once and again only when its stage changes", () => {
  assert.equal(canPost(undefined, "warm").ok, true);
  assert.equal(canPost({ stage: "warm" }, "warm").ok, false);
  assert.equal(canPost({ stage: "warm" }, "hot").ok, true);
  assert.equal(canPost({ stage: "hot" }, "sealed").ok, true);
  assert.equal(canPost({ stage: "sealed" }, "packed").ok, true);
  assert.equal(canPost({ stage: "hot" }, "cold").ok, true, "a deal that collapses is news");
  assert.equal(canPost({ stage: "hot" }, "warm").ok, false, "a step back is the same story");
  assert.equal(canPost({ stage: "cold" }, "warm").ok, true, "talks restart after they were off");
});

const cand = (over: Partial<Candidate> & { stage?: DealStage; at?: string } = {}): Candidate => {
  const it = item({ publishedAt: over.at ?? new Date().toISOString() });
  return { key: "k|arsenal", item: it, cls: { index: 0, player: "Kenan Yildiz", fromClub: "Juventus", toClub: "Arsenal", position: "FWD", role: "winger", nationality: null, stage: over.stage ?? "warm", quote: "q" }, stage: over.stage ?? "warm", firstSeen: new Date().toISOString(), ...over };
};

test("state: posts per UTC day, last post per key, pool replacement rules", () => {
  const dir = mkdtempSync(join(tmpdir(), "tp-"));
  const store = new TpStore(dir);
  const base = { fromClub: "Juventus", toClub: "Arsenal", evidence: "q", caption: "c", mediaId: "1", permalink: "p", photo: { author: "a", license: "l", pageUrl: "u" } };
  store.appendPost({ ...base, id: "p1", key: "k1", player: "A", stage: "warm", postedAt: "2026-12-13T08:00:00.000Z" });
  store.appendPost({ ...base, id: "p2", key: "k1", player: "A", stage: "hot", postedAt: "2026-12-13T09:00:00.000Z" });
  store.appendPost({ ...base, id: "p3", key: "k2", player: "B", stage: "warm", postedAt: "2026-12-12T23:00:00.000Z" });
  assert.equal(store.postsOn("2026-12-13"), 2);
  assert.equal(store.lastPost("k1")?.stage, "hot");
  assert.throws(() => store.appendPost({ ...base, id: "p1", key: "k1", player: "A", stage: "hot", postedAt: "2026-12-13T10:00:00.000Z" }));
  store.save();
  assert.equal(new TpStore(dir).state.posts.length, 3, "state round-trips through the file");

  const h = (n: number) => new Date(Date.UTC(2026, 11, 13, 12) - n * 3_600_000).toISOString();
  const old = cand({ stage: "hot", at: h(3) });
  assert.equal(replaces(cand({ stage: "warm", at: h(1) }), old), false, "a rewrite with weaker evidence does not erase a stronger one from the last hours");
  assert.equal(replaces(cand({ stage: "cold", at: h(1) }), old), true, "the move being off always wins when newer");
  assert.equal(replaces(cand({ stage: "sealed", at: h(1) }), old), true);
  assert.equal(replaces(cand({ stage: "sealed", at: h(5) }), old), false, "older item never replaces");
});

test("state: the pool drops items older than 36 hours", () => {
  const store = new TpStore(mkdtempSync(join(tmpdir(), "tp-")));
  const now = new Date("2026-12-13T12:00:00Z");
  store.addToPool([cand({ key: "a", at: "2026-12-13T10:00:00Z" }), cand({ key: "b", at: "2026-12-11T22:00:00Z" })]);
  store.prunePool(now);
  assert.deepEqual(store.state.pool.map((c) => c.key), ["a"]);
});

// --- voice line and caption -----------------------------------------------------------------------------------------------

const facts = (stage: DealStage, quote = ""): DealFacts => ({ stage, from: "Galatasaray", to: "Arsenal", name: "Rafa Leão", role: "winger", fame: "superstar", quote });

test("voice: one natural sentence per stage, built from the classified facts only", () => {
  assert.equal(voiceLine(facts("warm")), "Arsenal interested in Galatasaray's superstar winger, Rafa Leão.");
  assert.equal(voiceLine(facts("cold")), "Arsenal's move for Galatasaray's superstar winger, Rafa Leão, is off.");
  assert.equal(voiceLine(facts("hot", "Arsenal submitted a bid")), "Arsenal have made a bid for Galatasaray's superstar winger, Rafa Leão.");
  assert.equal(voiceLine(facts("hot", "advanced talks and personal terms")), "Arsenal in advanced talks for Galatasaray's superstar winger, Rafa Leão.");
  assert.equal(voiceLine(facts("sealed")), "Arsenal have agreed a deal with Galatasaray for superstar winger, Rafa Leão.");
  assert.equal(voiceLine(facts("packed")), "Arsenal announce superstar winger, Rafa Leão, from Galatasaray.");
  const lines = DEAL_STAGES.map((s) => voiceLine(facts(s)));
  assert.equal(new Set(lines).size, 5, "every stage reads differently");
  for (const l of lines) assert.equal(l.split(/[.!?]\s/).length, 1, "one sentence");
  assert.equal(voiceLine({ ...facts("warm"), fame: "", from: "Leeds" }), "Arsenal interested in Leeds' winger, Rafa Leão.");
  assert.equal(hotKind("Teklif yaptı"), "bid");
});

test("fame word comes from pageviews, not from the model", () => {
  assert.equal(fameWord(40_000), "superstar");
  assert.equal(fameWord(8_000), "star");
  assert.equal(fameWord(1_300), "");
});

const capIn = (over: Partial<CaptionInput> = {}): CaptionInput => ({
  facts: facts("hot", "bid"),
  fullName: "Rafael Leão",
  age: 27,
  nationality: "Portugal",
  apps: 280,
  goals: 70,
  photo: { author: "Michał Pietrzak", license: "CC BY-SA 4.0" },
  seed: "t1",
  ...over,
});

test("caption: hook, stage, stats, question, follow line, 5 hashtags, photo credit last, no news-source credit", () => {
  const c = buildCaption(capIn());
  const lines = c.split("\n").filter(Boolean);
  assert.equal(lines[0], "🔥 Arsenal has made a bid for Galatasaray winger Rafael Leão");
  assert.match(c, /Stage: HOT 🟠 \(bid or advanced talks reported\)/);
  assert.match(c, /\n(27-year-old Portugal winger, 70 goals in 280 club games\.|70 goals in 280 club games at 27\.)\n/);
  assert.match(c, /(Would Leão fit at Arsenal\?|Good move for Leão\?|Should Galatasaray sell\?) 👇\nFollow @transferpacks for daily transfer packs 📦/);
  assert.equal(lines[lines.length - 1], "Photo: Michał Pietrzak / CC BY-SA 4.0", "the licence credit is the last line");
  assert.ok(c.indexOf("Follow @transferpacks") < c.indexOf("Photo:"));
  for (const banned of [/romano/i, /ornstein/i, /sky sports/i, /\bbbc\b/i, /guardian/i, /\bsource\b/i, /here we go/i, /\bvia\b/i, /\bexclusive\b/i, /—/]) assert.doesNotMatch(c, banned);
  const tags = hashtags(capIn());
  assert.deepEqual(tags, ["#Leao", "#Galatasaray", "#Arsenal", "#Transfer", "#TransferNews"]);
  assert.equal(hashtags(capIn({ facts: { ...facts("hot"), to: "PSV" } }))[2], "#PSV");
  assert.equal(hashtags(capIn({ fullName: "Some Newplayer" }))[0], "#SomeNewplayer", "unknown players fall back to the CamelCase name");
});

test("threads text: at most 500 chars, always keeps the photo credit and the follow line", () => {
  const t = buildThreadsText(capIn());
  assert.ok(t.length <= 500);
  assert.match(t, /Photo: Michał Pietrzak \/ CC BY-SA 4\.0$/);
  assert.match(t, /Follow @transferpacks/);
  const long = buildThreadsText(capIn({ photo: { author: "A very long photographer name ".repeat(8), license: "CC BY-SA 4.0" } }));
  assert.ok(long.length <= 500);
  assert.match(long, /CC BY-SA 4\.0/);
  assert.doesNotMatch(long, /romano/i);
  assert.ok(photoLine({ author: "x".repeat(300), license: "CC BY 2.0" }).length <= 130);
});

test("headline is plain: no fame word, no punctuation tricks", () => {
  for (const s of DEAL_STAGES) {
    const h = headlineLine(facts(s));
    assert.doesNotMatch(h, /superstar|!|,/);
  }
});

// --- sources, ingest ------------------------------------------------------------------------------------------------------

test("feeds: one Google News query per reporter, the Turkish one in Turkish and in English", () => {
  const names = ["Fabrizio Romano", "David Ornstein", "Gianluca Di Marzio", "Florian Plettenberg", "Simon Stone", "Gerard Romero", "Guillem Balagué", "Christian Falk", "Ben Jacobs", "Yağız Sabuncuoğlu"];
  for (const n of names) assert.ok(TP_FEEDS.some((f) => f.reporter === n && f.url.startsWith("https://news.google.com/rss/search?q=") && decodeURIComponent(f.url).includes("when:1d")), n);
  const tr = TP_FEEDS.find((f) => f.reporter === "Yağız Sabuncuoğlu")!;
  assert.match(tr.url, /hl=tr&gl=TR&ceid=TR%3Atr|hl=tr&gl=TR&ceid=TR:tr/);
  assert.equal(reporterOfFeed("tp-romano"), "Fabrizio Romano");
});

const raw = (over: Partial<RawItem>): RawItem => ({ id: "x", feedId: "tp-romano", title: "t", summary: "", link: "", source: "Google News", lang: "en", publishedAt: new Date().toISOString(), trust: 7, kind: "gnews", ...over });

test("ingest: moves only, unseen only, reporter recorded, stale and betting dropped", () => {
  const now = new Date();
  const hoursAgo = (h: number) => new Date(now.getTime() - h * 3_600_000).toISOString();
  const items = [
    raw({ id: "1", title: "Arsenal enquire about Juventus winger Kenan Yildiz" }),
    raw({ id: "2", title: "Fenerbahçe forvet için resmi teklif yaptı", feedId: "tp-sabuncuoglu" }),
    raw({ id: "3", title: "Brentford beat Fulham 2-0 on Saturday", feedId: "bbc-football", kind: "rss" }),
    raw({ id: "4", title: "Chelsea bid for striker, best odds and betting tips", }),
    raw({ id: "5", title: "Liverpool agree deal for defender", publishedAt: hoursAgo(40) }),
    raw({ id: "6", title: "Spurs sign midfielder", feedId: "football365", kind: "rss", trust: 6 }),
  ];
  const sel = selectItems(items, { now, seen: new Set(["6"]) });
  assert.deepEqual(sel.items.map((i) => i.id).sort(), ["1", "2"]);
  assert.equal(sel.items.find((i) => i.id === "1")?.reporter, "Fabrizio Romano");
  assert.equal(sel.items.find((i) => i.id === "2")?.reporter, "Yağız Sabuncuoğlu");
});

// --- ranking, names -------------------------------------------------------------------------------------------------------

test("rank: bigger clubs and fresher items score higher", () => {
  assert.equal(clubTier("Arsenal"), 3);
  assert.equal(clubTier("Galatasaray"), 1);
  assert.equal(clubTier("Nobody FC"), 0);
  const now = new Date();
  const big = cand({ at: now.toISOString() });
  const small = { ...cand({ at: now.toISOString() }), cls: { ...cand().cls, toClub: "Nobody FC", fromClub: null } };
  assert.ok(preScore(big, now) > preScore(small as Candidate, now));
});

test("resolve helpers: nickname match and position group", () => {
  assert.equal(sameName("Rafa Leão", "Rafael Leão"), true);
  assert.equal(sameName("Kenan Yildiz", "Kenan Yıldız"), true);
  assert.equal(sameName("Rodri", "Rodri (footballer, born 1996)"), true);
  assert.equal(sameName("Bruno Fernandes", "Bruno Guimarães"), false);
  assert.equal(positionGroup("Attacking midfielder"), "MID");
  assert.equal(positionGroup("Left midfielder, left-back"), "MID");
  assert.equal(positionGroup("Right winger"), "FWD");
  assert.equal(positionGroup("Centre-back"), "DEF");
  assert.equal(positionGroup("Goalkeeper"), "GK");
});

// --- the ending of the reel -----------------------------------------------------------------------------------------------

test("reel ending: still end frame of at least 1.5 s, voice done at least 0.6 s before the end, never over the limit", () => {
  for (const voice of [undefined, 2.5, 4.3, 5.5]) {
    const tl = transferTimeline(voice)!;
    assert.ok(tl, `timeline for ${voice}`);
    assert.ok(tl.total <= TC_MAX_SEC);
    const stillFrom = tl.flipEnd + TT.settleAt + TT.settleDur;
    assert.ok(tl.total - stillFrom >= 1.5 - 0.01, `end hold ${(tl.total - stillFrom).toFixed(2)} s`);
    if (voice) assert.ok(tl.total - (TT.voice + voice) >= 0.6);
  }
  assert.ok(TT.audioFade >= 0.8);
});

test("sameDeal: a surname-only report matches the full-name post of the same move", () => {
  assert.equal(sameDeal(dealKey("Victor Osimhen", "Manchester United"), dealKey("Osimhen", "Man Utd")), true);
  assert.equal(sameDeal("v|osimhen>manutd", "osimhen>manutd"), true);
  assert.equal(sameDeal("v|osimhen>manutd", "v|osimhen>manutd"), true);
  assert.equal(sameDeal("v|osimhen>manutd", "a|osimhen>manutd"), false);
  assert.equal(sameDeal("v|osimhen>manutd", "v|osimhen>chelsea"), false);
  assert.equal(sameDeal("v|osimhen>manutd", "v|jashari>manutd"), false);
});

test("TP_MAX_AGE: a player at or over the cap is over; an unknown age is allowed; blank or bad env = 35", () => {
  assert.equal(maxAgeFromEnv({}), 35);
  assert.equal(maxAgeFromEnv({ TP_MAX_AGE: " " }), 35);
  assert.equal(maxAgeFromEnv({ TP_MAX_AGE: "abc" }), 35);
  assert.equal(maxAgeFromEnv({ TP_MAX_AGE: "33" }), 33);
  // Arturo Vidal (39) from the stale 2018 article: over the default cap
  assert.equal(overMaxAge(39, maxAgeFromEnv({})), true);
  assert.equal(overMaxAge(35, 35), true);
  assert.equal(overMaxAge(34, 35), false);
  assert.equal(overMaxAge(undefined, 35), false);
});

test("TP_SOURCE_TIERS: default 1 keeps only tier-1 reporter feeds; outlets and lower tiers need their env", () => {
  assert.deepEqual([...sourceTiersFromEnv({}).reporterTiers], [1]);
  assert.equal(sourceTiersFromEnv({}).outlets, false);
  assert.deepEqual([...sourceTiersFromEnv({ TP_SOURCE_TIERS: "1, 2" }).reporterTiers].sort(), [1, 2]);
  assert.equal(sourceTiersFromEnv({ TP_SOURCE_TIERS: "1,outlets" }).outlets, true);
  // the live feed list (default env): only tier-1 reporter feeds, no outlet feed
  assert.ok(tpFeeds().length > 0);
  for (const f of tpFeeds()) assert.equal(f.outlet, undefined, `outlet feed ${f.id} fetched by default`);
  const all = [{ id: "a", reporter: "Christian Falk" }, { id: "b", reporter: "Fabrizio Romano" }, { id: "c", outlet: "Sky Sports" }].map((f) => f as never);
  assert.deepEqual(feedsForSourceTiers(all as never, sourceTiersFromEnv({})).map((f) => (f as { id: string }).id), ["b"]);
  assert.deepEqual(feedsForSourceTiers(all as never, sourceTiersFromEnv({ TP_SOURCE_TIERS: "2,outlets" })).map((f) => (f as { id: string }).id), ["a", "c"]);
});

test("sourceOf: only a tier-1 reporter (or an outlet with 'outlets') is a source; a companion from another feed gets no label", () => {
  const romano = { reporter: "Fabrizio Romano", source: "", title: "Romano: Osimhen to Chelsea, here we go", summary: "" };
  assert.equal(sourceOf(romano, sourceTiersFromEnv({})), "@FabrizioRomano");
  const falk = { reporter: "Christian Falk", source: "", title: "Christian Falk: Kane deal close", summary: "" };
  assert.equal(sourceOf(falk, sourceTiersFromEnv({})), undefined);
  assert.equal(sourceOf(falk, sourceTiersFromEnv({ TP_SOURCE_TIERS: "1,2" })), "@cfbayern");
  const outlet = { outlet: "Sky Sports", source: "Sky Sports", title: "Club agree fee for Jones", summary: "" };
  assert.equal(sourceOf(outlet, sourceTiersFromEnv({})), undefined);
  assert.equal(sourceOf(outlet, sourceTiersFromEnv({ TP_SOURCE_TIERS: "1,outlets" })), "Sky Sports");
});
