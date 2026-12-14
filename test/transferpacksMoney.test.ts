import assert from "node:assert/strict";
import { test } from "node:test";
import sharp from "sharp";
import { STAGE_THEMES } from "../src/render/dealStage.js";
import { buildTransferArgs, transferTimeline, type TcAssets } from "../src/render/transferCard.js";
import { BORDER, CARD, LAY, moneyLayer, type CardContent } from "../src/render/transferCardLayers.js";
import { buildCaption, buildThreadsText, type CaptionInput } from "../src/transferpacks/caption.js";
import { GEMINI_ANSWER_SCHEMA, SYSTEM_PROMPT, classifyItems, validateAnswer } from "../src/transferpacks/classify.js";
import { fixtureClassify, fixtureItems } from "../src/transferpacks/fixtures.js";
import { captionMoneyLine, cardMoney, cardMoneyText, fmtAmount, moneyMentions, verifyMoney, type DealMoney } from "../src/transferpacks/money.js";
import type { ItemSnapshot } from "../src/transferpacks/types.js";

// --- reading amounts out of text ------------------------------------------------------------------------------------------

const mentions = (t: string) => moneyMentions(t).map((m) => `${m.currency} ${m.millions}`);

test("money mentions: symbols, words, Turkish, ranges, grouped digits", () => {
  assert.deepEqual(mentions("PSV Eindhoven bid €3m"), ["EUR 3"]);
  assert.deepEqual(mentions("£50 million"), ["GBP 50"]);
  assert.deepEqual(mentions("a fee of €7.5m"), ["EUR 7.5"]);
  assert.deepEqual(mentions("80M€"), ["EUR 80"]);
  assert.deepEqual(mentions("25 million pounds"), ["GBP 25"]);
  assert.deepEqual(mentions("$1.2bn"), ["USD 1200"]);
  assert.deepEqual(mentions("€500k"), ["EUR 0.5"]);
  assert.deepEqual(mentions("€80,000,000"), ["EUR 80"]);
  assert.deepEqual(mentions("100 milyon euro teklif"), ["EUR 100"]);
  assert.deepEqual(mentions("€7,5 milyon"), ["EUR 7.5"]);
  assert.deepEqual(mentions("50 milyon dolar"), ["USD 50"]);
  assert.deepEqual(mentions("100 milyon sterlin"), ["GBP 100"]);
  assert.deepEqual(mentions("£45m plus £10m add-ons"), ["GBP 45", "GBP 10"]);
});

test("money mentions: 'm-plus', 'up to' and ranges give the numbers written; no currency or no unit is not an amount", () => {
  assert.deepEqual(mentions("€80m-plus"), ["EUR 80"]);
  assert.deepEqual(mentions("up to €100M"), ["EUR 100"]);
  assert.deepEqual(mentions("€80-100m"), ["EUR 80", "EUR 100"]);
  assert.deepEqual(mentions("80m"), [], "no currency");
  assert.deepEqual(mentions("€80"), [], "no unit: not millions");
  assert.deepEqual(mentions("he has 80 members and 3 mins left"), []);
  assert.deepEqual(mentions("Player has 12 goals in 20 matches"), []);
});

// --- verification against the item text -----------------------------------------------------------------------------------

const TEXT = "Chelsea submit €80m bid for Real Madrid midfielder Federico Valverde, club asking €100m. Add-ons of €10m are discussed";

test("verifyMoney: keeps amounts that are in the text, in the same currency, and normalises the model's form", () => {
  const v = verifyMoney({ bid: { amount: 80, currency: "EUR" }, asking: { amount: "100", currency: "€" } }, TEXT, "hot");
  assert.deepEqual(v.money, { bid: { currency: "EUR", millions: 80 }, asking: { currency: "EUR", millions: 100 } });
  assert.deepEqual(v.notes, []);
  // whole units are scaled to millions; currency words are accepted
  assert.deepEqual(verifyMoney({ bid: { amount: 80_000_000, currency: "euros" } }, TEXT, "hot").money, { bid: { currency: "EUR", millions: 80 } });
  assert.deepEqual(verifyMoney({ bid: { amount: 7.5, currency: "GBP" } }, "Leeds bid £7.5 million for the winger", "hot").money, { bid: { currency: "GBP", millions: 7.5 } });
  assert.deepEqual(verifyMoney({ asking: { amount: 100, currency: "EUR" } }, "Madrid want €80-100m", "warm").money, { asking: { currency: "EUR", millions: 100 } });
});

test("verifyMoney: an amount that is not in the item text is dropped, with the reason", () => {
  const miss = verifyMoney({ bid: { amount: 90, currency: "EUR" } }, TEXT, "hot");
  assert.equal(miss.money, undefined);
  assert.match(miss.notes[0], /bid €90M: not in the item text/);
  const cur = verifyMoney({ bid: { amount: 80, currency: "GBP" } }, TEXT, "hot");
  assert.equal(cur.money, undefined, "same number, other currency: not the same amount");
  assert.match(cur.notes[0], /not in the item text/);
  // a number that only appears as something else (no currency) does not count
  assert.equal(verifyMoney({ bid: { amount: 80, currency: "EUR" } }, "Chelsea bid for the 80m sprinter", "hot").money, undefined);
  // one bad amount does not cost the good one
  const mixed = verifyMoney({ bid: { amount: 80, currency: "EUR" }, asking: { amount: 150, currency: "EUR" } }, TEXT, "hot");
  assert.deepEqual(mixed.money, { bid: { currency: "EUR", millions: 80 } });
  assert.equal(mixed.notes.length, 1);
});

test("verifyMoney: malformed, implausible and out-of-stage amounts are dropped", () => {
  assert.match(verifyMoney({ bid: { amount: "lots", currency: "EUR" } }, TEXT, "hot").notes[0], /malformed/);
  assert.match(verifyMoney({ bid: { amount: 80, currency: "CHF" } }, TEXT, "hot").notes[0], /unknown currency/);
  assert.match(verifyMoney({ bid: "€80m" }, TEXT, "hot").notes[0], /malformed/);
  assert.match(verifyMoney({ bid: { amount: 0, currency: "EUR" } }, TEXT, "hot").notes[0], /plausible/);
  assert.match(verifyMoney({ bid: { amount: 900, currency: "EUR" } }, "bid of €900m", "hot").notes[0], /plausible/);
  // a fee is an agreed or official fee: not before SEALED
  const fee = verifyMoney({ fee: { amount: 80, currency: "EUR" } }, TEXT, "hot");
  assert.equal(fee.money, undefined);
  assert.match(fee.notes[0], /fee .* the stage is HOT/);
  assert.deepEqual(verifyMoney({ fee: { amount: 80, currency: "EUR" } }, "Chelsea agree €80m deal", "sealed").money, { fee: { currency: "EUR", millions: 80 } });
  assert.equal(verifyMoney(undefined, TEXT, "hot").money, undefined);
  assert.equal(verifyMoney({ bid: null, asking: null, fee: null }, TEXT, "hot").money, undefined);
});

test("verifyMoney: add-ons are kept only when their number is in the text, and never cost the main amount", () => {
  const ok = verifyMoney({ fee: { amount: 80, currency: "EUR", addOns: 10 } }, "Official: Chelsea sign Araújo for €80m plus €10m in add-ons", "packed");
  assert.deepEqual(ok.money, { fee: { currency: "EUR", millions: 80, addOns: 10 } });
  const bad = verifyMoney({ fee: { amount: 80, currency: "EUR", addOns: 15 } }, "Official: Chelsea sign Araújo for €80m plus €10m in add-ons", "packed");
  assert.deepEqual(bad.money, { fee: { currency: "EUR", millions: 80 } });
  assert.match(bad.notes[0], /add-ons €15M dropped/);
  assert.deepEqual(verifyMoney({ fee: { amount: 80, currency: "EUR", addOns: null } }, "agreed €80m fee", "sealed").money, { fee: { currency: "EUR", millions: 80 } });
});

// --- formatting -----------------------------------------------------------------------------------------------------------

test("format: €80M, £45M, €7.5M, $50M, €500K", () => {
  assert.equal(fmtAmount({ currency: "EUR", millions: 80 }), "€80M");
  assert.equal(fmtAmount({ currency: "GBP", millions: 45 }), "£45M");
  assert.equal(fmtAmount({ currency: "EUR", millions: 7.5 }), "€7.5M");
  assert.equal(fmtAmount({ currency: "USD", millions: 50 }), "$50M");
  assert.equal(fmtAmount({ currency: "EUR", millions: 0.5 }), "€500K");
  assert.equal(fmtAmount({ currency: "EUR", millions: 7.25 }), "€7.25M");
});

const BID_ASK: DealMoney = { bid: { currency: "EUR", millions: 80 }, asking: { currency: "EUR", millions: 100 } };
const FEE: DealMoney = { fee: { currency: "EUR", millions: 80, addOns: 10 } };

test("card line: bid and asking, or the fee with add-ons (the fee supersedes the rest); nothing when there is no amount", () => {
  assert.equal(cardMoneyText(BID_ASK), "BID €80M  ·  ASKING €100M");
  assert.equal(cardMoneyText(FEE), "FEE €80M (+€10M)");
  assert.equal(cardMoneyText({ ...BID_ASK, ...FEE }), "FEE €80M (+€10M)");
  assert.equal(cardMoneyText({ asking: { currency: "GBP", millions: 45 } }), "ASKING £45M");
  assert.deepEqual(cardMoney(undefined), []);
  assert.deepEqual(cardMoney({}), []);
});

test("caption line: reported bid, asking price, fee; no source named", () => {
  assert.equal(captionMoneyLine(BID_ASK, "hot"), "Reported bid: €80M. Asking price: €100M.");
  assert.equal(captionMoneyLine(FEE, "packed"), "Fee: €80M (+€10M add-ons).");
  assert.equal(captionMoneyLine(FEE, "sealed"), "Reported fee: €80M (+€10M add-ons).");
  assert.equal(captionMoneyLine({ bid: { currency: "GBP", millions: 45 } }, "hot"), "Reported bid: £45M.");
  assert.equal(captionMoneyLine(undefined, "hot"), null);
});

const capIn = (money?: DealMoney, stage: "hot" | "packed" = "hot"): CaptionInput => ({
  facts: { stage, from: "Real Madrid", to: "Chelsea", name: "Fede Valverde", role: "midfielder", quote: "submit a bid" },
  fullName: "Federico Valverde",
  age: 28,
  nationality: "Uruguay",
  apps: 300,
  goals: 30,
  money,
  photo: { author: "A. Photographer", license: "CC BY-SA 4.0" },
  seed: "m1",
});

test("caption and Threads text carry the money line under the hook, and nothing is added without an amount", () => {
  for (const text of [buildCaption(capIn(BID_ASK)), buildThreadsText(capIn(BID_ASK))]) {
    const lines = text.split("\n");
    assert.equal(lines[0], "🔥 Chelsea has bid for Real Madrid midfielder Federico Valverde");
    assert.equal(lines[1], "Reported bid: €80M. Asking price: €100M. Real Madrid hasn't replied yet.");
    assert.doesNotMatch(text, /romano|ornstein|sky sports|\bsource\b/i);
  }
  assert.match(buildCaption(capIn(FEE, "packed")), /^✅ (?=.*Chelsea)(?=.*Federico Valverde).*\nFee: €80M \(\+€10M add-ons\)\.\n\nStage: PACKED ✅ \(officially announced\)/);
  for (const text of [buildCaption(capIn()), buildThreadsText(capIn())]) assert.doesNotMatch(text, /Reported|Asking|Fee:|answered|respond|replied/);
  assert.equal(buildCaption(capIn()).split("\n").filter(Boolean).length, buildCaption(capIn(BID_ASK)).split("\n").filter(Boolean).length - 1, "exactly one extra line");
  assert.ok(buildThreadsText(capIn(BID_ASK)).length <= 500);
});

// --- the classify call ----------------------------------------------------------------------------------------------------

const item = (over: Partial<ItemSnapshot> = {}): ItemSnapshot => ({ id: "m1", feedId: "tp-romano", title: "Chelsea submit €80m bid for Real Madrid midfielder Federico Valverde, club asking €100m", summary: "", link: "", source: "Google News", publishedAt: new Date().toISOString(), trust: 7, ...over });
const row = (over: Record<string, unknown> = {}) => ({ index: 0, player: "Federico Valverde", fromClub: "Real Madrid", toClub: "Chelsea", position: "MID", role: "midfielder", nationality: "Uruguay", stage: "HOT", quote: "Chelsea submit €80m bid for Real Madrid midfielder", ...over });

test("the one Gemini call asks for bid, asking and fee (prompt and response schema); no second call is added", () => {
  assert.match(SYSTEM_PROMPT, /bid, asking, fee/);
  assert.match(SYSTEM_PROMPT, /Never estimate, convert or infer/);
  const props = (GEMINI_ANSWER_SCHEMA.properties.items.items as { properties: Record<string, { nullable?: boolean }> }).properties;
  for (const k of ["bid", "asking", "fee"]) assert.equal(props[k].nullable, true, k);
});

test("validateAnswer: verified amounts land on the candidate, invented ones are dropped and logged, the row stays", () => {
  const ok = validateAnswer({ items: [row({ bid: { amount: 80, currency: "EUR" }, asking: { amount: 100, currency: "EUR" } })] }, [item()]);
  assert.deepEqual(ok.candidates[0].money, BID_ASK);
  assert.deepEqual(ok.moneyNotes, []);
  const bad = validateAnswer({ items: [row({ bid: { amount: 85, currency: "EUR" }, asking: { amount: 100, currency: "EUR" }, fee: { amount: 100, currency: "EUR" } })] }, [item()]);
  assert.equal(bad.candidates.length, 1);
  assert.deepEqual(bad.candidates[0].money, { asking: { currency: "EUR", millions: 100 } });
  assert.equal(bad.moneyNotes.length, 2);
  assert.match(bad.moneyNotes.map((n) => n.why).join("|"), /bid €85M: not in the item text.*fee €100M: a fee needs an agreed or official deal/);
  const none = validateAnswer({ items: [row()] }, [item()]);
  assert.equal(none.candidates[0].money, undefined);
  assert.equal("money" in none.candidates[0], false, "no empty money key is stored");
  // a malformed money field never costs the row
  const junk = validateAnswer({ items: [row({ bid: "eighty", fee: 12 })] }, [item()]);
  assert.equal(junk.candidates.length, 1);
  assert.equal(junk.candidates[0].money, undefined);
  assert.equal(junk.moneyNotes.length, 2);
});

test("validateAnswer: a fee needs the stage to stand as SEALED or PACKED after the evidence rules", () => {
  const it = item({ title: "Official: Chelsea announce signing of Ronald Araújo for €80m plus €10m in add-ons" });
  const r = row({ player: "Ronald Araújo", fromClub: "Barcelona", stage: "PACKED", quote: "Official: Chelsea announce signing of Ronald Araújo", fee: { amount: 80, currency: "EUR", addOns: 10 } });
  assert.deepEqual(validateAnswer({ items: [r] }, [it]).candidates[0].money, FEE);
  // the model claims PACKED but the words only support HOT: the stage goes down and the fee goes with it
  const weak = item({ title: "Chelsea lodge bid worth €80m plus €10m in add-ons for Ronald Araújo" });
  const down = validateAnswer({ items: [{ ...r, quote: "Chelsea lodge bid worth €80m plus €10m in add-ons" }] }, [weak]);
  assert.equal(down.candidates[0].stage, "hot");
  assert.equal(down.candidates[0].money, undefined);
});

test("fixtures: bid+asking, a PACKED fee and items without any amount all survive the real validation", async () => {
  const now = new Date();
  const res = await classifyItems(fixtureItems(now), fixtureClassify, now);
  const by = (name: string, to?: string) => res.candidates.find((c) => c.cls.player === name && (!to || c.cls.toClub === to))!;
  assert.deepEqual(by("Victor Osimhen", "Real Madrid").money, BID_ASK);
  assert.deepEqual(by("Ronald Araújo").money, FEE);
  assert.equal(by("Ronald Araújo").stage, "packed");
  assert.deepEqual(by("Kevin De Bruyne").money, { bid: { currency: "EUR", millions: 3 } });
  assert.equal(by("David Raum").money, undefined);
  assert.equal(by("Victor Osimhen", "Manchester United").money, undefined);
  // the invented fee on the bid row is dropped and logged
  assert.ok(res.moneyNotes.some((n) => /fee €100M/.test(n.why)));
});

// --- the card -------------------------------------------------------------------------------------------------------------

const content = (money: CardContent["money"]): CardContent => ({ name: "Ronald Araújo", position: "DEF", from: { name: "Barcelona" }, to: { name: "Chelsea" }, stage: "packed", stats: [], money, headline: "", brand: {} as never });

test("moneyLayer: nothing when there is no amount; a plate inside the photo area and the card border otherwise", async () => {
  assert.equal(await moneyLayer(content(undefined), STAGE_THEMES.hot), null);
  assert.equal(await moneyLayer(content([]), STAGE_THEMES.hot), null);
  for (const money of [cardMoney(FEE), cardMoney(BID_ASK), cardMoney({ bid: { currency: "GBP", millions: 45, addOns: 7.5 }, asking: { currency: "GBP", millions: 120, addOns: 20 } })]) {
    const l = (await moneyLayer(content(money), STAGE_THEMES.hot))!;
    assert.ok(l, "a layer is drawn");
    const { info } = await sharp(l.buf).trim({ threshold: 140 }).toBuffer({ resolveWithObject: true });
    const left = l.x + Math.abs(info.trimOffsetLeft ?? 0);
    const top = l.y + Math.abs(info.trimOffsetTop ?? 0);
    assert.ok(left >= CARD.x + BORDER && left + info.width <= CARD.x + CARD.w - BORDER, `inside the card border: ${left}..${left + info.width}`);
    assert.ok(top >= CARD.y + 400 && top + info.height <= CARD.y + LAY.band.top, `in the photo area above the name band: ${top - CARD.y}..${top - CARD.y + info.height}`);
    const centre = left + info.width / 2;
    assert.ok(Math.abs(centre - (CARD.x + CARD.w / 2)) <= 2, `centred on the card axis: ${centre}`);
  }
});

test("filter graph: the money plate is an extra still input only when present, used once, and no counter is involved", () => {
  const layer = (name: string) => ({ path: `/x/${name}.png`, x: 0, y: 0, w: 10, h: 10 });
  const base: TcAssets = {
    stage: "hot", bg: "/x/bg.png", beams: "/x/beams.png", aura: layer("aura"), packBody: layer("pb"), packStrip: layer("ps"), packGlarePattern: "/x/glare/%03d.png", packGlareFrames: 18, card: layer("card"), back: layer("back"),
    flash: "/x/flash.png", rays: "/x/rays.png", shimmerPattern: "/x/sh/%03d.png", shimmerFrames: 22, backShimmerPattern: "/x/shb/%03d.png", fxPattern: "/x/fx/%03d.png", fxFrames: 16, cutout: layer("cutout"), pill: layer("pill"),
    flag: layer("flag"), name: layer("name"), stamp: layer("stamp"), meterBase: layer("mb"), meterLit: { 0: layer("l0"), 1: layer("l1"), 2: layer("l2") }, clubFrom: layer("cf"), clubTo: layer("ct"), arrowPattern: "/x/arrow/%03d.png", statsPattern: "/x/stats/%03d.png",
  };
  const run = (a: TcAssets) => {
    const args = buildTransferArgs({ assets: a, tl: transferTimeline(4)!, audio: "/x/mix.wav", out: "/x/out.mp4" });
    return { args, graph: args[args.indexOf("-filter_complex") + 1] };
  };
  const without = run(base);
  const withMoney = run({ ...base, money: layer("money") });
  assert.equal(without.args.filter((x) => x === "-i").length + 1, withMoney.args.filter((x) => x === "-i").length);
  assert.ok(!without.args.includes("/x/money.png"));
  assert.ok(withMoney.args.includes("/x/money.png"));
  const inputs = withMoney.args.filter((x) => x === "-i").length;
  for (let i = 0; i < inputs - 1; i++) assert.ok((withMoney.graph.match(new RegExp(`\\[${i}:v\\]`, "g")) ?? []).length <= 1, `input ${i} used once`);
  assert.equal((withMoney.graph.match(/perspective=/g) ?? []).length, 3);
});

test("money: a manual market value shows as MARKET VALUE and never beats a news amount", () => {
  const v = { currency: "EUR" as const, millions: 220 };
  assert.deepEqual(cardMoney({ value: v }, "warm").map((s) => `${s.label} ${s.value}`), ["MARKET VALUE €220M"]);
  assert.equal(captionMoneyLine({ value: v }, "warm"), "Market value: €220M.");
  assert.equal(captionMoneyLine({ value: v }, "warm", 1), "Valued at €220M by Transfermarkt.");
  assert.equal(captionMoneyLine({ value: v }, "warm", 2), "Transfermarkt value: €220M.");
  assert.equal(captionMoneyLine({ fee: { currency: "EUR", millions: 80 } }, "sealed", 2), "Reported fee: €80M.", "only the market value varies");
  assert.deepEqual(cardMoney({ value: v, fee: { currency: "EUR", millions: 105 } }, "warm").map((s) => s.label), ["REPORTED FEE"]);
});
