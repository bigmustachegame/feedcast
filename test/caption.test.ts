import assert from "node:assert/strict";
import { test } from "node:test";
import { buildCaption, buildPackCaption, buildPackThreadsText, buildThreadsText, clubTag, hashtags, hookCandidates, hookLine, packHashtags, playerTag, questionLine, statsLine, type CaptionInput } from "../src/transferpacks/caption.js";
import { moneyFromCaption } from "../src/transferpacks/fbRepost.js";
import { captionMoneyLine } from "../src/transferpacks/money.js";
import type { DealStage } from "../src/render/dealStage.js";

const input = (over: Partial<CaptionInput> & { stage?: DealStage; quote?: string; from?: string; to?: string } = {}): CaptionInput => ({
  facts: { stage: over.stage ?? "warm", from: over.from ?? "Galatasaray", to: over.to ?? "Bayern Munich", name: "Victor Osimhen", role: "striker", quote: over.quote ?? "" },
  fullName: "Victor Osimhen",
  age: 27,
  nationality: "Nigeria",
  apps: 233,
  goals: 139,
  seed: "b",
  ...over,
});

const FEE = { fee: { currency: "EUR" as const, millions: 105 } };

test("caption: the approved layout, exactly (seeded)", () => {
  assert.equal(
    buildCaption(input({ money: FEE })),
    [
      "👀 Bayern Munich is eyeing Galatasaray star striker Victor Osimhen",
      "Reported fee: €105M. Galatasaray hasn't replied yet.",
      "",
      "Stage: WARM 🟡 (interest reported)",
      "27-year-old Nigeria striker, 139 goals in 233 club games.",
      "",
      "Is €105M worth it for Osimhen? 👇",
      "Follow @transferpacks for daily transfer packs 📦",
      "",
      "#Osimhen #Galatasaray #Bayern #Transfer #TransferNews",
    ].join("\n"),
  );
  assert.equal(buildCaption(input({ money: FEE })), buildCaption(input({ money: FEE })), "same seed, same caption");
});

test("caption: no amount means no money line; no stats means no stats line", () => {
  const c = buildCaption(input({ age: undefined, nationality: undefined, apps: undefined, goals: undefined }));
  assert.match(c.split("\n\n")[0], /^(🚨|👀) .*Victor Osimhen$/);
  assert.equal(c.split("\n\n")[1], "Stage: WARM 🟡 (interest reported)", "the role alone is not a stats line");
  assert.doesNotMatch(c, /Reported|answered|respond|replied/);
  assert.equal(statsLine(input({ goals: undefined })), "27-year-old Nigeria striker, 233 club games.");
});

test("caption: hook, stage emoji and money wording follow the stage", () => {
  const first = (c: string) => c.split("\n")[0];
  const hook = (over: Partial<CaptionInput> & { stage?: DealStage; quote?: string }) => first(buildCaption(input(over)));
  const seeds = ["a", "b", "c", "d", "e", "f", "g", "h"];
  const all = (over: Partial<CaptionInput> & { stage?: DealStage; quote?: string }) => seeds.map((seed) => hook({ ...over, seed }));
  for (const h of all({ stage: "cold" })) assert.match(h, /^❄️ .*(move for .* is off|pulls out of the race for|backs away from)/);
  for (const h of all({ stage: "warm" })) assert.match(h, /^(🚨|👀) /);
  for (const h of all({ stage: "hot", quote: "advanced talks" })) assert.match(h, /^🔥 .*(closing in on|pushing hard for|advanced talks for|moving fast for)/);
  for (const h of all({ stage: "hot", quote: "submitted a bid" })) assert.match(h, /^🔥 .*(has made a bid for|pushing hard for|has bid for|puts in a bid for)/);
  for (const h of all({ stage: "sealed" })) assert.match(h, /^🤝 .*(agrees a deal|is set to (join|land))/);
  for (const h of all({ stage: "packed" })) assert.match(h, /^✅ .*(signs|joins)/);
  // bid wording only when the evidence is a bid
  for (const h of hookCandidates(input({ stage: "hot", quote: "advanced talks" }))) assert.doesNotMatch(h, /\bbid\b/);
  const emoji = { cold: "🔵", warm: "🟡", hot: "🟠", sealed: "🟢", packed: "✅" } as const;
  for (const st of Object.keys(emoji) as DealStage[]) assert.ok(buildCaption(input({ stage: st })).includes(`Stage: ${st.toUpperCase()} ${emoji[st]} (`), st);
  // the "has not answered" note belongs to open deals only: singular, three wordings
  const answered = /Galatasaray (hasn't answered yet|has yet to respond|hasn't replied yet)\./;
  for (const seed of seeds) assert.match(buildCaption(input({ stage: "hot", money: FEE, seed })), answered);
  assert.equal(new Set(seeds.map((seed) => buildCaption(input({ stage: "warm", money: FEE, seed })).match(answered)?.[1])).size, 3);
  assert.doesNotMatch(buildCaption(input({ stage: "sealed", money: FEE })), answered);
  assert.match(buildCaption(input({ stage: "packed", money: FEE })), /\nFee: €105M\.\n/);
  assert.doesNotMatch(buildCaption(input({ stage: "packed", money: FEE })), answered);
});

test("hook: star only for a market value or fee of about EUR 50M; otherwise the role; no role, no word", () => {
  const cands = (money: CaptionInput["money"], role = "winger") => hookCandidates({ ...input({ money }), facts: { ...input().facts, role } }).join("|");
  assert.match(cands({ value: { currency: "EUR", millions: 200 } }), /star winger Victor Osimhen/);
  assert.match(cands({ fee: { currency: "EUR", millions: 50 } }), /star winger/);
  assert.doesNotMatch(cands({ value: { currency: "EUR", millions: 49 } }), /star/);
  assert.doesNotMatch(cands({ bid: { currency: "EUR", millions: 180 } }), /star/, "a bid is not a value");
  assert.doesNotMatch(cands(undefined), /star/);
  assert.match(cands(undefined), /Galatasaray winger Victor Osimhen/);
  assert.match(cands(undefined, ""), /Galatasaray's Victor Osimhen/);
  assert.doesNotMatch(cands(undefined, ""), /winger|star/);
  assert.doesNotMatch(hookCandidates(input({ age: undefined })).join("|"), /year-old/);
});

test("hook: at most 90 chars (the YouTube title keeps room for #Shorts), shorter wording as the fallback", () => {
  const long = input({ fullName: "Aurélien Tchouaméni-Fernandes", from: "Manchester United", to: "Paris Saint-Germain", money: { value: { currency: "EUR", millions: 100 } } });
  for (let n = 0; n < 40; n++) assert.ok([...hookLine({ ...long, seed: String(n) })].length <= 90, hookLine({ ...long, seed: String(n) }));
  const huge = input({ fullName: "Aurélien Djibril Tchouaméni-Fernandes-Nkunku-Dembélé Junior Segundo", from: "Manchester United", to: "Paris Saint-Germain" });
  assert.ok(hookCandidates(huge).length >= 1);
});

test("hook: across 24 players and dates at least 3 templates per stage, all with singular verbs", () => {
  const stages: DealStage[] = ["warm", "hot", "sealed", "packed", "cold"];
  const norm = (h: string, name: string) => h.replace(name, "N").replace(/\d+-year-old/, "A");
  for (const stage of stages) {
    for (const quote of stage === "hot" ? ["bid", "advanced talks"] : [""]) {
      const seen = new Set<string>();
      for (let n = 0; n < 24; n++) {
        const name = `Player${String.fromCharCode(65 + (n % 26))} Surname${n}`;
        const hook = hookLine(input({ stage, fullName: name, from: "Napoli", to: "Real Madrid", quote, seed: `${name}>real|2026-12-${10 + (n % 20)}` }));
        seen.add(norm(hook, name));
        // "wants to sign" is the one place the plain verb stays, as an infinitive
        assert.doesNotMatch(hook.replace(" to sign ", " to "), / (want|agree|sign|close in|have not|are) /, hook);
        assert.ok([...hook].length <= 90);
      }
      assert.ok(seen.size >= 3, `${stage}/${quote}: ${[...seen].join(" | ")}`);
    }
  }
});

test("hook: the seed decides; the same input gives the same hook, other seeds spread over the wordings", () => {
  assert.equal(hookLine(input({ seed: "x" })), hookLine(input({ seed: "x" })));
  const distinct = new Set(Array.from({ length: 30 }, (_, n) => hookLine(input({ seed: `k${n}` }))));
  assert.ok(distinct.size >= 4, [...distinct].join(" | "));
  // without a seed it comes from the player, the buying club and the UTC date: stable within a run
  assert.equal(hookLine(input({ seed: undefined })), hookLine(input({ seed: undefined })));
});

test("stats line: only known parts, factual wording, young players get the 'already' variant", () => {
  const o = { age: 26, nationality: "Norway", goals: 238, apps: 307 };
  const lines = new Set(Array.from({ length: 20 }, (_, n) => statsLine(input({ ...o, seed: `s${n}` }))));
  assert.deepEqual([...lines].sort(), ["238 goals in 307 club games at 26.", "26-year-old Norway striker, 238 goals in 307 club games."]);
  const young = new Set(Array.from({ length: 30 }, (_, n) => statsLine(input({ age: 18, nationality: "Spain", goals: 30, apps: 90, seed: `y${n}` }))));
  assert.ok(young.has("Only 18 and already 30 goals in 90 club games."));
  for (let n = 0; n < 10; n++) assert.doesNotMatch(statsLine(input({ age: 22, nationality: "Spain", goals: 30, apps: 90, seed: `o${n}` })) ?? "", /^Only/);
  assert.equal(statsLine(input({ age: undefined, nationality: undefined, apps: undefined, goals: undefined })), null);
  assert.match(statsLine(input({ age: 20, apps: 1, goals: 1, nationality: undefined, seed: "q" })) ?? "", /1 goal in 1 club game\b/);
  assert.equal(statsLine(input({ apps: undefined, goals: undefined })), "27-year-old Nigeria striker.");
});

test("question: several wordings; 'Should X sell?' only while open; the amount question needs an amount", () => {
  const qs = (over: Partial<CaptionInput> & { stage?: DealStage }) => new Set(Array.from({ length: 40 }, (_, n) => questionLine(input({ ...over, seed: `q${n}` }))));
  assert.deepEqual([...qs({})].sort(), ["Good move for Osimhen? 👇", "Should Galatasaray sell? 👇", "Would Osimhen fit at Bayern? 👇"]);
  assert.ok(qs({ money: FEE }).has("Is €105M worth it for Osimhen? 👇"));
  assert.ok(![...qs({ stage: "packed", money: FEE })].some((q) => /sell/.test(q)));
  for (const q of qs({ stage: "cold" })) assert.match(q, /^(Who ends up signing Osimhen|Was Bayern right to walk away|Does Osimhen stay at Galatasaray)\? 👇$/);
});

test("caption: no em dash, no source names, no 'here we go'; a Commons photo credit stays the last line", () => {
  for (const st of ["cold", "warm", "hot", "sealed", "packed"] as DealStage[]) assert.doesNotMatch(buildCaption(input({ stage: st, money: FEE })), /—|romano|ornstein|here we go|\bsource\b/i);
  const withPhoto = buildCaption(input({ photo: { author: "Someone", license: "CC BY 4.0" } }));
  assert.equal(withPhoto.split("\n").at(-1), "Photo: Someone / CC BY 4.0");
});

test("hashtags: exactly 5 for a known deal, player / selling club / buying club first, ASCII", () => {
  assert.deepEqual(hashtags(input()), ["#Osimhen", "#Galatasaray", "#Bayern", "#Transfer", "#TransferNews"]);
  assert.deepEqual(hashtags(input({ fullName: "Vinícius Júnior", from: "Real Madrid", to: "Arsenal" })), ["#ViniJr", "#Madrid", "#Arsenal", "#Transfer", "#TransferNews"]);
  assert.deepEqual(hashtags(input({ fullName: "Rafael Leão", to: "Paris Saint-Germain" })), ["#Leao", "#Galatasaray", "#PSG", "#Transfer", "#TransferNews"]);
  assert.equal(playerTag("Some Newplayer"), "#SomeNewplayer");
  assert.equal(clubTag("Örebro SK"), "#Orebro");
  assert.equal(clubTag("AC Milan"), "#Milan");
  assert.equal(clubTag("Beşiktaş A.Ş."), "#Besiktas");
  assert.equal(clubTag("Sevilla FC"), "#Sevilla");
  assert.equal(clubTag("FC Bayern München"), "#Bayern");
  assert.equal(clubTag("Real Betis"), "#Betis");
  for (const t of hashtags(input({ fullName: "Éder Militão", to: "Fenerbahçe" }))) assert.match(t, /^#[A-Za-z0-9]+$/);
});

test("caption: question uses the surname and a short club name", () => {
  const q = (over: Partial<CaptionInput> & { to?: string }) => Array.from({ length: 30 }, (_, n) => questionLine(input({ ...over, seed: `n${n}` }))).join("|");
  assert.match(q({ fullName: "Vinícius Júnior", to: "Arsenal" }), /Would Vinícius fit at Arsenal\? 👇/);
  assert.match(q({ fullName: "Rafael Leão", to: "Paris Saint-Germain" }), /Would Leão fit at PSG\? 👇/);
});

test("threads text: the same text within 500 chars; long input drops optional lines first", () => {
  const t = buildThreadsText(input({ money: FEE }));
  // short enough: the caption, with the buying club's hashtag moved first (Threads topic)
  assert.equal(t, buildCaption(input({ money: FEE })).replace("#Osimhen #Galatasaray #Bayern", "#Bayern #Osimhen #Galatasaray"));
  const long = buildThreadsText(input({ money: FEE, photo: { author: "A very long photographer name ".repeat(8), license: "CC BY-SA 4.0" } }));
  assert.ok(long.length <= 500);
  assert.match(long, /^👀 Bayern Munich is eyeing Galatasaray star striker Victor Osimhen\nReported fee/);
  assert.match(long, /Follow @transferpacks/);
  assert.match(long, /CC BY-SA 4\.0$/);
});

const pack = (): CaptionInput[] => [
  input({ fullName: "Erling Haaland", from: "Manchester City", to: "Galatasaray", stage: "hot", quote: "bid", money: { bid: { currency: "EUR", millions: 180 } } }),
  input({ fullName: "Lamine Yamal", from: "Barcelona", to: "Galatasaray", stage: "warm" }),
  input({ fullName: "Éder Militão", from: "Real Madrid", to: "Galatasaray", stage: "sealed" }),
];

test("pack caption: hook names the buying club and the count, one line per player, 5 hashtags", () => {
  const cards = pack().map((c) => ({ ...c, seed: "p" }));
  assert.equal(
    buildPackCaption(cards),
    [
      "🔥 Galatasaray has 3 targets on the list",
      "",
      "Erling Haaland (Manchester City) · HOT 🟠 · Reported bid: €180M.",
      "Lamine Yamal (Barcelona) · WARM 🟡",
      "Éder Militão (Real Madrid) · SEALED 🟢",
      "",
      "Who signs first? 👇",
      "Follow @transferpacks for daily transfer packs 📦",
      "",
      "#Galatasaray #Haaland #Yamal #Transfer #TransferNews",
    ].join("\n"),
  );
  assert.deepEqual(packHashtags(pack()), ["#Galatasaray", "#Haaland", "#Yamal", "#Transfer", "#TransferNews"]);
  const hooks = new Set(Array.from({ length: 30 }, (_, n) => buildPackCaption(pack().map((c) => ({ ...c, seed: `h${n}` }))).split("\n")[0]));
  assert.ok(hooks.size >= 3);
  for (const h of hooks) assert.match(h, /^(🚨|🔥|👀) Galatasaray (chases 3 targets|is chasing 3 targets|has 3 targets on the list|is eyeing 3 targets)$/);
  const star = { value: { currency: "EUR" as const, millions: 100 } };
  assert.match(buildPackCaption(pack().map((c) => ({ ...c, money: star, seed: "p" }))).split("\n")[0], /3 stars/);
  const th = buildPackThreadsText(cards);
  assert.ok(th.length <= 500 && th.startsWith("🔥 Galatasaray has 3 targets on the list"));
});

test("caption: a manual market value has three wordings, none with the 'has not answered' note, all read back by the Facebook repost parser", () => {
  const value = { value: { currency: "EUR" as const, millions: 220 } };
  const lines = new Set<string>();
  for (let n = 0; n < 30; n++) {
    const c = buildCaption(input({ money: value, seed: `v${n}` }));
    const line = c.split("\n")[1];
    lines.add(line);
    assert.doesNotMatch(c, /answered|respond|replied/);
    assert.deepEqual(moneyFromCaption(c), value);
  }
  assert.deepEqual([...lines].sort(), ["Market value: €220M.", "Transfermarkt value: €220M.", "Valued at €220M by Transfermarkt."]);
  for (let v = 0; v < 3; v++) assert.deepEqual(moneyFromCaption(captionMoneyLine(value, "warm", v) ?? ""), value);
});

test("threads: the buying club's hashtag comes first (Threads makes it the topic)", async () => {
  const { threadsTags } = await import("../src/transferpacks/caption.js");
  const tags = threadsTags({ fullName: "Kim Min-jae", facts: { from: "Bayern Munich", to: "Fenerbahçe", stage: "warm" } } as never);
  assert.equal(tags[0], "#Fenerbahce");
  assert.ok(tags.includes("#KimMinjae"));
});
