// Source list, the "Source:" caption line, the known-source gate, the transfer-only filter and the region rule of @transferpacks.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { buildCaption, buildPackCaption, buildPackThreadsText, buildThreadsText, type CaptionInput } from "../src/transferpacks/caption.js";
import { MAX_BATCH } from "../src/transferpacks/classify.js";
import { OUTLETS, REPORTERS, TP_FEEDS, isPriorityReporter, outletOfFeed, priorityReporterKeys, reporterOfFeed } from "../src/transferpacks/feeds.js";
import { captionFromRecord, sourceFromRecord } from "../src/transferpacks/fbRepost.js";
import { isNotAMove, selectItems } from "../src/transferpacks/ingest.js";
import { manualCandidates, parseManual } from "../src/transferpacks/manual.js";
import { eligible, requireSourceFrom, sourceGate } from "../src/transferpacks/pipeline.js";
import { bigPlayer, clubRegion, regionBonus, regionGate } from "../src/transferpacks/region.js";
import { candidateSource, manualSource, outletFromName, sourceLine, sourceOf } from "../src/transferpacks/source.js";
import { supportsStage } from "../src/transferpacks/stage.js";
import { TpStore } from "../src/transferpacks/state.js";
import type { Candidate, ItemSnapshot, PostRecord } from "../src/transferpacks/types.js";
import type { DealStage } from "../src/render/dealStage.js";
import type { RawItem } from "../src/types.js";

// These source rules cover every reporter tier and the approved outlets. The default (tier 1 only) is tested in transferpacks.test.ts.
process.env.TP_SOURCE_TIERS = "1,2,3,outlets";

// --- the source list ----------------------------------------------------------------------------------------------------------

test("reporters: the owner's list with handles, tiers and trust; Sabuncuoglu is tier 1 with a Turkish and an English feed", () => {
  const by = (n: string) => REPORTERS.find((r) => r.name === n)!;
  assert.equal(REPORTERS.length, 40);
  assert.deepEqual([by("Fabrizio Romano").handle, by("Fabrizio Romano").tier, by("Fabrizio Romano").trust], ["FabrizioRomano", 1, 8]);
  assert.deepEqual([by("Yağız Sabuncuoğlu").handle, by("Yağız Sabuncuoğlu").tier, by("Yağız Sabuncuoğlu").trust], ["yagosabuncuoglu", 1, 8]);
  assert.deepEqual([by("Matt Law").handle, by("Matt Law").tier, by("Matt Law").trust], ["Matt_Law_DT", 2, 7]);
  assert.deepEqual([by("Alfredo Pedullà").handle, by("Alfredo Pedullà").tier, by("Alfredo Pedullà").trust], ["AlfredoPedulla", 3, 6]);
  assert.equal(REPORTERS.filter((r) => r.tier === 1).length, 9);
  assert.equal(REPORTERS.filter((r) => r.tier === 2).length, 7);
  assert.ok(by("Ertan Süzgün").tr && by("Ertan Süzgün").tier === 3, "Suzgun stays a Turkish source of the others group");
  assert.ok(by("Gerard Romero") && by("Guillem Balagué"), "the older entries stay");
  const sab = TP_FEEDS.filter((f) => f.reporter === "Yağız Sabuncuoğlu");
  assert.equal(sab.length, 2);
  assert.ok(sab.some((f) => /hl=tr&gl=TR/.test(f.url) && f.text === "tr") && sab.some((f) => /hl=en&gl=GB/.test(f.url) && f.text === "en"));
  assert.ok(sab.every((f) => f.trust === 8));
  const q = (n: string) => decodeURIComponent(TP_FEEDS.find((f) => f.reporter === n)!.url);
  assert.match(q("Sam Lee"), /"Sam Lee" "Manchester City" when:1d/);
  assert.match(q("Matt Law"), /"Matt Law" Chelsea when:1d/);
  assert.match(q("Simon Stone"), /"Simon Stone" BBC when:1d/);
  assert.match(q("Paul Joyce"), /"Paul Joyce" Liverpool when:1d/);
  assert.match(q("John Percy"), /"John Percy" Telegraph when:1d/);
  assert.match(q("Mike McGrath"), /"Mike McGrath" Telegraph when:1d/);
  assert.match(q("Ben Ransom"), /"Ben Ransom" Sky when:1d/);
  assert.match(q("César Luis Merlo"), /"César Luis Merlo" OR "Cesar Luis Merlo" when:1d/);
});

test("outlets: every approved outlet has a feed; non-English ones use their Google News edition; no tifolab / footyrumour; feed count", () => {
  const wanted = ["Sky Sports", "BBC Sport", "The Athletic", "ESPN FC", "The Guardian", "talkSPORT", "GOAL", "90min", "Marca", "AS", "Mundo Deportivo", "SPORT", "Relevo", "Fichajes", "Football España", "La Gazzetta dello Sport", "Corriere dello Sport", "Tuttosport", "Sky Sport Italia", "Football Italia", "Calciomercato.com", "BILD", "Kicker", "Sky Sport DE", "SPORT1", "Transfermarkt", "L'Équipe", "RMC Sport", "Foot Mercato", "Le Parisien", "A Bola", "Record", "O Jogo", "De Telegraaf", "Voetbal International", "Sporza", "TEAMtalk", "CaughtOffside", "Sport Witness", "Football Transfers", "OneFootball", "Turkish Football", "Bulinews", "Standard Sport", "Daily Record", "The Independent"];
  for (const n of wanted) assert.ok(OUTLETS.some((o) => o.name === n) && TP_FEEDS.some((f) => f.outlet === n), n);
  assert.equal(OUTLETS.length, wanted.length);
  const gn = (n: string) => decodeURIComponent(TP_FEEDS.find((f) => f.outlet === n)!.url);
  assert.match(gn("Marca"), /site:marca\.com .*transfer.*when:1d.*hl=es&gl=ES&ceid=ES:es/);
  assert.match(gn("BILD"), /site:bild\.de .*hl=de&gl=DE&ceid=DE:de/);
  assert.match(gn("Kicker"), /hl=de&gl=DE/);
  assert.match(gn("L'Équipe"), /site:lequipe\.fr .*hl=fr&gl=FR/);
  assert.match(gn("Tuttosport"), /hl=it&gl=IT/);
  assert.match(gn("A Bola"), /hl=pt-PT&gl=PT/);
  assert.match(gn("De Telegraaf"), /hl=nl&gl=NL/);
  assert.match(gn("talkSPORT"), /site:talksport\.com transfer when:1d.*hl=en&gl=GB/);
  assert.equal(TP_FEEDS.find((f) => f.outlet === "Marca")!.text, "es");
  assert.equal(TP_FEEDS.find((f) => f.id === "tp-bulinews")!.kind, "rss");
  assert.ok(!TP_FEEDS.some((f) => /tifolab|footyrumour|getfootballnews/.test(f.url)));
  assert.equal(new Set(TP_FEEDS.map((f) => f.id)).size, TP_FEEDS.length, "feed ids are unique");
  const gnews = TP_FEEDS.filter((f) => f.kind === "gnews").length;
  assert.ok(gnews <= 80, `Google News feeds run one after another (about 2 s each): ${gnews}`);
  assert.equal(outletOfFeed("tp-site-marca-com"), "Marca");
  assert.equal(reporterOfFeed("tp-site-marca-com"), undefined);
});

// --- source label ---------------------------------------------------------------------------------------------------------------

const item = (over: Partial<ItemSnapshot> = {}): ItemSnapshot => ({ id: "a1", feedId: "tp-romano", title: "Arsenal enquire about Juventus winger Kenan Yildiz for January move", summary: "", link: "", source: "Google News", publishedAt: new Date().toISOString(), trust: 7, ...over });

test("source: reporter handle first, then the approved outlet (feed or publisher name), else none", () => {
  assert.equal(sourceOf(item({ reporter: "Fabrizio Romano" })), "@FabrizioRomano");
  assert.equal(sourceOf(item({ reporter: "Yağız Sabuncuoğlu" })), "@yagosabuncuoglu");
  // credit precedence: the reporter only when he is named in the title or summary, else the approved outlet, else the reporter of the query
  const athletic = { reporter: "Fabrizio Romano", feedId: "tp-romano", outlet: "The Athletic", source: "The Athletic", title: "Man City appeal against financial breaches verdict set to start", summary: "" };
  assert.equal(sourceOf(item(athletic)), "The Athletic", "an Athletic item from a reporter query that does not name him");
  assert.equal(sourceOf(item({ ...athletic, source: "The Athletic", outlet: undefined })), "The Athletic", "outlet from the publisher name");
  assert.equal(sourceOf(item({ ...athletic, title: "Romano: Arsenal agree fee for Yildiz" })), "@FabrizioRomano", "title names Romano");
  assert.equal(sourceOf(item({ ...athletic, title: "Arsenal agree fee for Yildiz", summary: "Fabrizio Romano reports the clubs are close." })), "@FabrizioRomano", "summary names him");
  assert.equal(sourceOf(item({ reporter: "Fabrizio Romano", outlet: undefined, source: "Lente Desportiva", title: "Vinicius Jr exit ruled out" })), "@FabrizioRomano", "unapproved publisher, Romano query");
  assert.equal(sourceOf(item({ reporter: "Matt Law", outlet: undefined, source: "Yahoo Sports", title: "Chelsea set to sign defender", summary: "" })), "@Matt_Law_DT");
  assert.equal(sourceOf(item({ reporter: "Matt Law", outlet: undefined, source: "Yahoo Sports", title: "New law firm hired by Chelsea" })), "@Matt_Law_DT", "unapproved publisher: still the reporter of the query");
  assert.equal(sourceOf(item({ reporter: "Matt Law", outlet: "Sky Sports", source: "Sky Sports", title: "New law firm hired by Chelsea" })), "Sky Sports", "a common surname alone does not name him");
  assert.equal(sourceOf(item({ feedId: "tp-site-marca-com", outlet: "Marca", source: "Marca" })), "Marca");
  assert.equal(sourceOf(item({ source: "AS.com" })), "AS");
  assert.equal(sourceOf(item({ source: "Sky Sports Football" })), "Sky Sports");
  assert.equal(sourceOf(item({ source: "The Guardian" })), "The Guardian");
  assert.equal(sourceOf(item({ source: "Daily Mail" })), undefined, "not on the approved list");
  assert.equal(sourceOf(item({ source: "Google News" })), undefined);
  assert.equal(sourceOf(item({ reporter: "Somebody Else" })), undefined, "a name that is not on the list is no reporter");
  assert.equal(outletFromName("L'Equipe"), "L'Équipe");
  assert.equal(outletFromName("Record"), "Record");
  assert.equal(outletFromName("Daily Record"), "Daily Record");
  assert.equal(sourceLine(["@A", undefined, "@A", "Sky Sports"]), "Source: @A, Sky Sports");
  assert.equal(sourceLine([undefined]), "");
});

test("source: a manual source typed as a name, handle, outlet or free text", () => {
  assert.equal(manualSource("Fabrizio Romano"), "@FabrizioRomano");
  assert.equal(manualSource("@fabrizioromano"), "@FabrizioRomano");
  assert.equal(manualSource("Source: skysports.com"), undefined === outletFromName("skysports.com") ? "skysports.com" : "Sky Sports");
  assert.equal(manualSource("Daily Mail"), "Daily Mail");
  assert.equal(manualSource("  "), undefined);
  assert.equal(manualSource(undefined), undefined);
  assert.equal(manualSource("Daily #Mail\nline two"), "Daily Mail line two", "one line, no hashtags");
  const d = parseManual({ MANUAL_PLAYER: "Erling Haaland", MANUAL_TO_CLUB: "Galatasaray", MANUAL_SOURCE: "Daily Mail", MANUAL_EXTRA: "Lamine Yamal | Barcelona" } as NodeJS.ProcessEnv)!;
  assert.deepEqual(d.map((x) => x.source), ["Daily Mail", "Daily Mail"]);
  const c = manualCandidates(d, new Date());
  assert.equal(candidateSource(c[0]), "Daily Mail");
  const none = manualCandidates(parseManual({ MANUAL_PLAYER: "Erling Haaland", MANUAL_TO_CLUB: "Galatasaray" } as NodeJS.ProcessEnv)!, new Date());
  assert.equal(candidateSource(none[0]), undefined, "empty source input = no Source line");
});

// --- caption --------------------------------------------------------------------------------------------------------------------

const input = (over: Partial<CaptionInput> & { stage?: DealStage } = {}): CaptionInput => ({
  facts: { stage: over.stage ?? "warm", from: "Galatasaray", to: "Bayern Munich", name: "Victor Osimhen", role: "striker", quote: "" },
  fullName: "Victor Osimhen",
  age: 27,
  nationality: "Nigeria",
  apps: 233,
  goals: 139,
  seed: "b",
  ...over,
});

test("caption: the very last line is Source: @Handle / Source: Outlet, after the hashtags and the photo credit; none without a source", () => {
  const plain = buildCaption(input());
  assert.ok(!/Source:/.test(plain));
  const rep = buildCaption(input({ source: "@FabrizioRomano" }));
  assert.equal(rep, `${plain}\n\nSource: @FabrizioRomano`);
  assert.equal(rep.split("\n").at(-1), "Source: @FabrizioRomano");
  assert.equal(buildCaption(input({ source: "Sky Sports" })).split("\n").at(-1), "Source: Sky Sports");
  const photo = buildCaption(input({ source: "Daily Mail", photo: { author: "A. Person", license: "CC BY 2.0" } }));
  assert.match(photo, /#TransferNews\n\nPhoto: A\. Person \/ CC BY 2\.0\n\nSource: Daily Mail$/);
  // the editorial layout carries it too, and the editorial text itself is untouched
  const ed = buildCaption(input({ source: "@David_Ornstein", editorial: { angle: "x", headline: "Bayern eye Osimhen", body: "A striker move that could reshape the front line.", engagement: "Would he fit? 👇" } as CaptionInput["editorial"] }));
  assert.match(ed, /Bayern eye Osimhen\n\nA striker move/);
  assert.equal(ed.split("\n").at(-1), "Source: @David_Ornstein");
});

test("caption: Threads keeps the source line whole as the last line, also when everything else is cut", () => {
  const t = buildThreadsText(input({ source: "@FabrizioRomano" }));
  assert.ok(t.length <= 500);
  assert.equal(t.split("\n").at(-1), "Source: @FabrizioRomano");
  const long = buildThreadsText(input({ source: "Voetbal International", editorial: { angle: "x", headline: "Bayern eye Osimhen", body: "x".repeat(300), engagement: "y".repeat(80) } as CaptionInput["editorial"] }), 200);
  assert.ok(long.length <= 200);
  assert.equal(long.split("\n").at(-1), "Source: Voetbal International");
});

test("caption: a pack lists each distinct source once, as its last line (also on Threads)", () => {
  const cards = [input({ source: "@FabrizioRomano" }), input({ source: "@FabrizioRomano" }), input({ source: "Marca" })];
  assert.equal(buildPackCaption(cards).split("\n").at(-1), "Source: @FabrizioRomano, Marca");
  assert.equal(buildPackThreadsText(cards).split("\n").at(-1), "Source: @FabrizioRomano, Marca");
  assert.ok(!/Source:/.test(buildPackCaption([input(), input()])));
});

const rec = (over: Partial<PostRecord> = {}): PostRecord => ({
  id: "20261214-tp1", key: "v|osimhen>bayern", player: "Victor Osimhen", fromClub: "Galatasaray", toClub: "Bayern Munich", stage: "warm", evidence: "manual warm",
  caption: "Bayern Munich interested in Galatasaray forward Victor Osimhen\n\nStage: WARM (interest reported)\nReported fee: €105M.\nVictor Osimhen (27, Nigeria) has 233 club games and 139 goals.\n\n#transfers",
  photo: { author: "", license: "", pageUrl: "" }, postedAt: "2026-12-14T06:32:56.408Z", mediaId: "1", permalink: "p", ...over,
});

test("fbRepost: the source of the record (or of its stored last line) is kept when the caption is rebuilt; a stored current caption is untouched", () => {
  assert.match(captionFromRecord(rec({ source: "@FabrizioRomano" })), /\n\nSource: @FabrizioRomano$/);
  assert.equal(sourceFromRecord(rec({ caption: "x\n\n#a\n\nSource: Sky Sports" })), "Sky Sports");
  assert.match(captionFromRecord(rec({ caption: `${rec().caption}\n\nSource: Marca` })), /\n\nSource: Marca$/);
  assert.ok(!/Source:/.test(captionFromRecord(rec())));
  const stored = "🚨 Headline\n\nBody\n\n#a #b\n\nSource: @DiMarzio";
  assert.equal(captionFromRecord(rec({ caption: stored, editorial: { angle: "a", path: "llm" }, source: "@DiMarzio" })), stored);
  // the amount line still parses with a source line below it
  assert.match(captionFromRecord(rec({ source: "Marca" })), /€105M/);
});

// --- the gate -----------------------------------------------------------------------------------------------------------------

const cand = (over: Partial<Candidate> & { to?: string; from?: string | null; player?: string; at?: string; it?: Partial<ItemSnapshot> } = {}): Candidate => ({
  key: `${over.player ?? "p"}>${over.to ?? "Arsenal"}`,
  item: item({ publishedAt: over.at ?? new Date().toISOString(), ...over.it }),
  cls: { index: 0, player: over.player ?? "Kenan Yildiz", fromClub: over.from === undefined ? "Juventus" : over.from, toClub: over.to ?? "Arsenal", position: "FWD", role: "winger", nationality: null, stage: "warm", quote: "q" },
  stage: "warm",
  firstSeen: new Date().toISOString(),
  ...("money" in over ? { money: over.money } : {}),
  ...("source" in over ? { source: over.source } : {}),
});

test("gate: auto posts need a known source (reporter or approved outlet); the old env name still works", () => {
  const list = [
    cand({ it: { reporter: "Ben Jacobs" } }),
    cand({ it: { feedId: "tp-site-marca-com", outlet: "Marca", source: "Marca" } }),
    cand({ it: { feedId: "gn-pl", source: "AS.com" } }),
    cand({ it: { feedId: "gn-pl", source: "Daily Mail" } }),
    cand({ it: { feedId: "gn-pl", source: "Google News" } }),
  ];
  assert.deepEqual(sourceGate(list, true).map((c) => candidateSource(c)), ["@JacobsBen", "Marca", "AS"]);
  assert.equal(sourceGate(list, false).length, 5, "switched off: everything passes (and the caption has no Source line for the unknown ones)");
  assert.equal(requireSourceFrom({} as NodeJS.ProcessEnv), true);
  assert.equal(requireSourceFrom({ TP_REQUIRE_REPORTER: "off" } as NodeJS.ProcessEnv), false, "old name");
  assert.equal(requireSourceFrom({ TP_REQUIRE_SOURCE: "off" } as NodeJS.ProcessEnv), false);
  assert.equal(requireSourceFrom({ TP_REQUIRE_SOURCE: "on", TP_REQUIRE_REPORTER: "off" } as NodeJS.ProcessEnv), true, "the new name wins");
});

test("ingest: with requireSource only items of a known source go to the classifier", () => {
  const now = new Date();
  const mk = (id: string, over: Partial<RawItem>): RawItem => ({ id, feedId: "gn-pl", title: `Arsenal enquire about winger ${id}`, summary: "", link: "", source: "Daily Mail", lang: "en", publishedAt: now.toISOString(), trust: 5, kind: "gnews", ...over });
  const raw = [mk("1", { source: "Daily Mail" }), mk("2", { source: "Sky Sports" }), mk("3", { feedId: "tp-site-marca-com", source: "Marca" }), mk("4", { feedId: "tp-ornstein", source: "The Times" })];
  const all = selectItems(raw, { now, seen: new Set() });
  assert.equal(all.items.length, 4);
  const sel = selectItems(raw, { now, seen: new Set(), requireSource: true });
  assert.deepEqual(sel.items.map((i) => i.id).sort(), ["2", "3", "4"]);
  assert.equal(sel.stats.unknownSource, 1);
  assert.equal(sel.items.find((i) => i.id === "3")?.outlet, "Marca");
  assert.equal(sel.items.find((i) => i.id === "4")?.reporter, "David Ornstein");
  assert.ok(MAX_BATCH >= 40);
});

test("ingest: a reporter named in the text counts only as whole words", () => {
  const now = new Date();
  const mk = (id: string, title: string): RawItem => ({ id, feedId: "bbc-football", title, summary: "", link: "", source: "BBC Sport", lang: "en", publishedAt: now.toISOString(), trust: 9, kind: "rss" });
  const sel = selectItems([mk("1", "Chelsea set to sign defender, says Matt Law"), mk("2", "Chelsea set to sign defender, says Matt Lawson")], { now, seen: new Set() });
  assert.equal(sel.items.find((i) => i.id === "1")?.reporter, "Matt Law");
  assert.equal(sel.items.find((i) => i.id === "2")?.reporter, undefined);
});

// --- transfer-only ------------------------------------------------------------------------------------------------------------

test("transfer-only: injuries, return dates, press conferences, statements, match reports, manager hires and roundups are dropped; clear moves are not", () => {
  const dropped = [
    "Saka injury update: Arsenal winger ruled out for six weeks",
    "Haaland return date confirmed after hamstring injury",
    "Arteta press conference: Arsenal boss on Saturday's game",
    "Mourinho speaks after defeat: 'we were unlucky'",
    "Arsenal 2-1 Chelsea: match report and player ratings",
    "Chelsea appoint new head coach on three-year deal",
    "Galatasaray kaptanı sakatlandı, kadroda yok",
    "Teknik direktör açıklama yaptı",
    "Lesión de Pedri: baja de tres semanas",
    "Verletzung bei Bayern: Musiala fällt aus",
    "Paper Talk: Monday's transfer gossip from the newspapers",
    "Transfer news LIVE: Premier League deadline latest",
  ];
  for (const t of dropped) assert.equal(isNotAMove({ title: t, summary: "", link: "" }), true, t);
  const kept = [
    "Chelsea injury blow: club submit €50m bid for striker",
    "Arsenal agree fee for Juventus winger, medical booked",
    "Fenerbahçe sakatlık sonrası yeni forvet için resmi teklif yaptı",
    "Joao Felix signs for Al Nassr",
    "Real Madrid presenta oferta por el delantero tras la lesión de Mbappé",
  ];
  for (const t of kept) assert.equal(isNotAMove({ title: t, summary: "", link: "" }), false, t);
  assert.equal(isNotAMove({ title: "Arsenal sign defender", summary: "", link: "https://www.skysports.com/football/live-blog/11095/1234/transfer" }), true, "live blog URL");
  const now = new Date();
  const mk = (id: string, title: string): RawItem => ({ id, feedId: "tp-romano", title, summary: "", link: "", source: "Google News", lang: "en", publishedAt: now.toISOString(), trust: 7, kind: "gnews" });
  const sel = selectItems([mk("1", "Arsenal winger Saka injury update ahead of Chelsea clash"), mk("2", "Arsenal enquire about Juventus winger Kenan Yildiz")], { now, seen: new Set() });
  assert.deepEqual(sel.items.map((i) => i.id), ["2"]);
  assert.equal(sel.stats.notMoves, 1);
});

test("ingest and stage: items of the other languages look like a move and their stage wording is read", () => {
  const now = new Date();
  const mk = (id: string, title: string): RawItem => ({ id, feedId: "tp-site-marca-com", title, summary: "", link: "", source: "Marca", lang: "en", publishedAt: now.toISOString(), trust: 6, kind: "gnews" });
  const sel = selectItems(
    [mk("es", "El Madrid presenta una oferta de 80 millones por Rafael Leão"), mk("it", "Il Milan ha trovato l'accordo con il Napoli per Lookman, visite mediche domani"), mk("de", "Bayern verpflichtet Musiala-Ersatz: Einigung perfekt"), mk("fr", "Mercato: le PSG dans le viseur pour Osimhen"), mk("pt", "Benfica propõe empréstimo por defesa do Sporting"), mk("nl", "Ajax bereikt akkoord over transfer van Brobbey")],
    { now, seen: new Set() },
  );
  assert.equal(sel.items.length, 6);
  assert.equal(supportsStage("El Madrid presenta una oferta de 80 millones por Rafael Leão", "hot"), true);
  assert.equal(supportsStage("Il Milan ha trovato l'accordo con il Napoli per Lookman, visite mediche domani", "sealed"), true);
  assert.equal(supportsStage("Einigung perfekt zwischen Bayern und Dortmund", "sealed"), true);
  assert.equal(supportsStage("Le PSG est dans le viseur pour Osimhen", "warm"), true);
  assert.equal(supportsStage("Le joueur est officiellement un joueur de Lyon, c'est officiel", "packed"), true);
  assert.equal(supportsStage("El Madrid podría cerrar un acuerdo total", "sealed"), false, "hedged");
  assert.equal(supportsStage("Il Milan non ha trovato l'accordo con il Napoli", "sealed"), false, "denied");
  assert.equal(supportsStage("Bayern ist nahe an einer Einigung mit Dortmund", "sealed"), false, "close to is not done");
  assert.equal(supportsStage("Arsenal have agreed a fee with Juventus", "sealed"), true, "English unchanged");
});

// --- region -------------------------------------------------------------------------------------------------------------------

test("region: Europe including Turkey, clubs outside Europe, unknown clubs", () => {
  for (const c of ["Arsenal", "Galatasaray", "Fenerbahçe", "Trabzonspor", "Brentford", "Wolverhampton Wanderers", "Union Berlin", "Celtic", "Olympiacos", "Benfica", "Ajax", "Real Betis", "Torino", "Dinamo Zagreb"]) assert.equal(clubRegion(c), "europe", c);
  for (const c of ["Al-Nassr", "Al Hilal", "Al-Ittihad", "Al Qadsiah", "Inter Miami", "LA Galaxy", "Flamengo", "Boca Juniors", "Club América", "Atlético Mineiro", "Al Ahly", "Vissel Kobe"]) assert.equal(clubRegion(c), "outside", c);
  assert.equal(clubRegion("Atlético Madrid"), "europe", "Atletico Madrid is not Atletico Mineiro");
  assert.equal(clubRegion("Newbury Town"), "unknown");
  assert.equal(clubRegion("Newbury Town", "Newbury Town sign striker from the Saudi Pro League"), "outside", "the item's own words, for a club on no list");
  assert.equal(clubRegion(null), "unknown");
  assert.equal(regionBonus("Galatasaray"), 1);
  assert.equal(regionBonus("Al-Nassr"), 0);
  assert.equal(regionBonus("Newbury Town"), 0);
});

test("region: a big player to a club outside Europe is kept, a small name is dropped, a Turkish move is kept", () => {
  // Felix-style: an elite-club player (Chelsea) with a solid name, to Al Nassr
  const felix = cand({ player: "Joao Felix", from: "Chelsea", to: "Al-Nassr", it: { title: "Al-Nassr agree deal for Chelsea forward Joao Felix" } });
  const g = regionGate(felix, 3_000);
  assert.deepEqual([g.ok, g.region], [true, "outside"]);
  assert.equal(regionGate(felix, 12_000).ok, true, "a star by views alone");
  // the same club, a nobody: dropped
  const nobody = cand({ player: "Jan Kowalski", from: "Zaglebie Lubin", to: "Al-Nassr", it: { title: "Al-Nassr eye Zaglebie Lubin midfielder Jan Kowalski" } });
  const n = regionGate(nobody, 300);
  assert.deepEqual([n.ok, n.region], [false, "outside"]);
  assert.match(n.why, /not a big player/);
  assert.equal(regionGate(cand({ player: "Mid Table", from: "Brentford", to: "Al-Nassr" }), 1_500).ok, false, "a major club alone is not enough without the views");
  assert.equal(regionGate(cand({ player: "Mid Table", from: "Brighton", to: "Inter Miami" }), 2_500).ok, true, "major club and 2,000+ views");
  assert.equal(regionGate(cand({ player: "Unknown Kid", from: "Brentford", to: "Al-Hilal", money: { fee: { currency: "EUR", millions: 60 } } }), 100).ok, true, "a fee of about EUR 50M or more");
  assert.equal(regionGate(cand({ player: "Unknown Kid", from: "Brentford", to: "Al-Hilal", money: { fee: { currency: "EUR", millions: 20 } } }), 100).ok, false);
  // Turkey is Europe: no big-player test
  const tr = regionGate(cand({ player: "Small Name", from: "Brentford", to: "Galatasaray" }), 0);
  assert.deepEqual([tr.ok, tr.region], [true, "europe"]);
  // an unknown club needs the big-player test too
  assert.equal(regionGate(cand({ player: "Small Name", from: "Brentford", to: "Newbury Town" }), 200).ok, false);
  assert.equal(regionGate(cand({ player: "Big Name", from: "Brentford", to: "Newbury Town" }), 9_000).ok, true);
  assert.equal(bigPlayer({ views: 5_000 }).big, true);
  assert.equal(bigPlayer({ views: 4_999 }).big, false);
});

test("region: Europe ranks above a club outside Europe at the same score, and the bonus never lets a weak deal in", () => {
  const store = new TpStore(mkdtempSync(join(tmpdir(), "tp-")));
  const now = new Date();
  const eu = cand({ player: "Eu Player", to: "Arsenal", from: "Juventus" });
  const out = cand({ player: "Out Player", to: "Inter Miami", from: "Juventus", it: { title: "Inter Miami enquire about Juventus winger Out Player" } });
  const small = cand({ player: "Small Player", to: "Nobody FC", from: null, it: { title: "Nobody FC enquire about Small Player" } });
  store.state.pool = [out, eu, small];
  const list = eligible(store.state.pool, store, now, true);
  assert.equal(list[0].c.cls.player, "Eu Player");
  assert.ok(list.find((x) => x.c.cls.player === "Eu Player")!.score > list.find((x) => x.c.cls.player === "Out Player")!.score + 0.9, "Europe: +1 on a score that is otherwise lower for this club");
  assert.ok(!list.some((x) => x.c.cls.player === "Small Player"), "below MIN_SCORE stays out, bonus or not");
});

test("priority reporters: Romano and Sabuncuoglu items rank first in the classifier batch, the list is set by TP_PRIORITY_REPORTERS", () => {
  const now = new Date();
  assert.deepEqual(priorityReporterKeys({} as NodeJS.ProcessEnv), ["romano", "sabuncuoglu"]);
  assert.deepEqual(priorityReporterKeys({ TP_PRIORITY_REPORTERS: "" } as NodeJS.ProcessEnv), [], "empty = no priority");
  assert.equal(isPriorityReporter("Fabrizio Romano"), true);
  assert.equal(isPriorityReporter("Yağız Sabuncuoğlu"), true);
  assert.equal(isPriorityReporter("Yagiz Sabuncuoglu"), true, "accents ignored");
  assert.equal(isPriorityReporter("David Ornstein"), false);
  assert.equal(isPriorityReporter("Fabrizio Romano", []), false);
  assert.equal(isPriorityReporter(undefined), false);
  const mk = (id: string, feedId: string, trust: number, title: string): RawItem => ({ id, feedId, title, summary: "", link: "", source: "Google News", lang: "en", publishedAt: now.toISOString(), trust, kind: "gnews" });
  // a tier 3 reporter's item with a higher trust and a Romano item: Romano first, with max 1
  const raw = [mk("ornstein", "tp-ornstein", 8, "Arsenal enquire about winger Ornstein"), mk("romano", "tp-romano", 7, "Arsenal enquire about winger Romano")];
  assert.equal(selectItems(raw, { now, seen: new Set(), max: 1 }).items[0].id, "romano");
  assert.equal(selectItems(raw, { now, seen: new Set(), max: 2 }).items[0].id, "romano");
});
