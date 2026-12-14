import assert from "node:assert/strict";
import { test } from "node:test";
import { buildCaption, buildPackCaption, buildPackThreadsText, buildThreadsText, clubTag, hashtags, packHashtags, playerTag, type CaptionInput } from "../src/transferpacks/caption.js";
import type { DealStage } from "../src/render/dealStage.js";

const input = (over: Partial<CaptionInput> & { stage?: DealStage; quote?: string; from?: string; to?: string } = {}): CaptionInput => ({
  facts: { stage: over.stage ?? "warm", from: over.from ?? "Galatasaray", to: over.to ?? "Bayern Munich", name: "Victor Osimhen", role: "striker", quote: over.quote ?? "" },
  fullName: "Victor Osimhen",
  age: 27,
  nationality: "Nigeria",
  apps: 233,
  goals: 139,
  ...over,
});

const FEE = { fee: { currency: "EUR" as const, millions: 105 } };

test("caption: the approved layout, exactly", () => {
  assert.equal(
    buildCaption(input({ money: FEE })),
    [
      "🚨 Bayern Munich want Victor Osimhen",
      "Reported fee: €105M. Galatasaray have not answered yet.",
      "",
      "Stage: WARM 🟡 (interest reported)",
      "27 · Nigeria · 139 goals in 233 club games",
      "",
      "Would Osimhen fit at Bayern? 👇",
      "Follow @transferpacks for daily transfer packs 📦",
      "",
      "#Osimhen #Galatasaray #FCBayern #Transfer #TransferNews",
    ].join("\n"),
  );
});

test("caption: no amount means no money line; no stats means no stats line", () => {
  const c = buildCaption(input({ age: undefined, nationality: undefined, apps: undefined, goals: undefined }));
  assert.equal(c.split("\n\n")[0], "🚨 Bayern Munich want Victor Osimhen");
  assert.equal(c.split("\n\n")[1], "Stage: WARM 🟡 (interest reported)");
  assert.doesNotMatch(c, /Reported|have not answered/);
  assert.match(buildCaption(input({ goals: undefined })), /27 · Nigeria · 233 club games/);
});

test("caption: verb, stage emoji and money wording follow the stage", () => {
  const first = (c: string) => c.split("\n")[0];
  assert.equal(first(buildCaption(input({ stage: "cold" }))), "🚨 Bayern Munich's move for Victor Osimhen is off");
  assert.equal(first(buildCaption(input({ stage: "warm" }))), "🚨 Bayern Munich want Victor Osimhen");
  assert.equal(first(buildCaption(input({ stage: "hot", quote: "advanced talks" }))), "🚨 Bayern Munich close in on Victor Osimhen");
  assert.equal(first(buildCaption(input({ stage: "hot", quote: "submitted a bid" }))), "🚨 Bayern Munich bid for Victor Osimhen");
  assert.equal(first(buildCaption(input({ stage: "sealed" }))), "🚨 Bayern Munich agree a deal for Victor Osimhen");
  assert.equal(first(buildCaption(input({ stage: "packed" }))), "🚨 Bayern Munich sign Victor Osimhen");
  const emoji = { cold: "🔵", warm: "🟡", hot: "🟠", sealed: "🟢", packed: "✅" } as const;
  for (const st of Object.keys(emoji) as DealStage[]) assert.ok(buildCaption(input({ stage: st })).includes(`Stage: ${st.toUpperCase()} ${emoji[st]} (`), st);
  // the "has not answered" note belongs to open deals only
  assert.match(buildCaption(input({ stage: "hot", money: FEE })), /have not answered yet/);
  assert.doesNotMatch(buildCaption(input({ stage: "sealed", money: FEE })), /have not answered/);
  assert.match(buildCaption(input({ stage: "packed", money: FEE })), /\nFee: €105M\.\n/);
  assert.doesNotMatch(buildCaption(input({ stage: "packed", money: FEE })), /have not answered/);
});

test("caption: no em dash, no source names, no 'here we go'; a Commons photo credit stays the last line", () => {
  for (const st of ["cold", "warm", "hot", "sealed", "packed"] as DealStage[]) assert.doesNotMatch(buildCaption(input({ stage: st, money: FEE })), /—|romano|ornstein|here we go|\bsource\b/i);
  const withPhoto = buildCaption(input({ photo: { author: "Someone", license: "CC BY 4.0" } }));
  assert.equal(withPhoto.split("\n").at(-1), "Photo: Someone / CC BY 4.0");
});

test("hashtags: exactly 5 for a known deal, player / selling club / buying club first, ASCII", () => {
  assert.deepEqual(hashtags(input()), ["#Osimhen", "#Galatasaray", "#FCBayern", "#Transfer", "#TransferNews"]);
  assert.deepEqual(hashtags(input({ fullName: "Vinícius Júnior", from: "Real Madrid", to: "Arsenal" })), ["#ViniJr", "#RealMadrid", "#Arsenal", "#Transfer", "#TransferNews"]);
  assert.deepEqual(hashtags(input({ fullName: "Rafael Leão", to: "Paris Saint-Germain" })), ["#Leao", "#Galatasaray", "#PSG", "#Transfer", "#TransferNews"]);
  assert.equal(playerTag("Some Newplayer"), "#SomeNewplayer");
  assert.equal(clubTag("Örebro SK"), "#OrebroSK");
  for (const t of hashtags(input({ fullName: "Éder Militão", to: "Fenerbahçe" }))) assert.match(t, /^#[A-Za-z0-9]+$/);
});

test("caption: question uses the surname and a short club name", () => {
  assert.match(buildCaption(input({ fullName: "Vinícius Júnior", to: "Arsenal" })), /Would Vinícius fit at Arsenal\? 👇/);
  assert.match(buildCaption(input({ fullName: "Rafael Leão", to: "Paris Saint-Germain" })), /Would Leão fit at PSG\? 👇/);
});

test("threads text: the same text within 500 chars; long input drops optional lines first", () => {
  const t = buildThreadsText(input({ money: FEE }));
  assert.equal(t, buildCaption(input({ money: FEE })), "short enough: identical to the caption");
  const long = buildThreadsText(input({ money: FEE, photo: { author: "A very long photographer name ".repeat(8), license: "CC BY-SA 4.0" } }));
  assert.ok(long.length <= 500);
  assert.match(long, /^🚨 Bayern Munich want Victor Osimhen\nReported fee/);
  assert.match(long, /Follow @transferpacks/);
  assert.match(long, /CC BY-SA 4\.0$/);
});

const pack = (): CaptionInput[] => [
  input({ fullName: "Erling Haaland", from: "Manchester City", to: "Galatasaray", stage: "hot", quote: "bid", money: { bid: { currency: "EUR", millions: 180 } } }),
  input({ fullName: "Lamine Yamal", from: "Barcelona", to: "Galatasaray", stage: "warm" }),
  input({ fullName: "Éder Militão", from: "Real Madrid", to: "Galatasaray", stage: "sealed" }),
];

test("pack caption: hook names the buying club and the count, one line per player, 5 hashtags", () => {
  assert.equal(
    buildPackCaption(pack()),
    [
      "🚨 Galatasaray chase 3 stars",
      "",
      "Erling Haaland (Manchester City) · HOT 🟠 · Reported bid: €180M.",
      "Lamine Yamal (Barcelona) · WARM 🟡",
      "Éder Militão (Real Madrid) · SEALED 🟢",
      "",
      "Which one lands first? 👇",
      "Follow @transferpacks for daily transfer packs 📦",
      "",
      "#Galatasaray #Haaland #Yamal #Transfer #TransferNews",
    ].join("\n"),
  );
  assert.deepEqual(packHashtags(pack()), ["#Galatasaray", "#Haaland", "#Yamal", "#Transfer", "#TransferNews"]);
  const th = buildPackThreadsText(pack());
  assert.ok(th.length <= 500 && th.startsWith("🚨 Galatasaray chase 3 stars"));
});

test("caption: a manual market value is labelled as such, without the 'have not answered' note", () => {
  const value = { value: { currency: "EUR" as const, millions: 220 } };
  assert.match(buildCaption(input({ money: value })), /^🚨 Bayern Munich want Victor Osimhen\nMarket value: €220M\.\n/);
  assert.doesNotMatch(buildCaption(input({ money: value })), /have not answered/);
});
