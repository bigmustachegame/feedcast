// The money of a deal as the news states it: a bid (an offer made), the asking price (the selling club's valuation, asking price or
// release clause) and the fee (agreed or official transfer fee), each with the currency as reported (EUR, GBP or USD; no conversion)
// and optional add-ons. The model only proposes these in the classify call; nothing it says is kept unless the number really is in
// the item's own text (verifyMoney), so a hallucinated figure never reaches a card or a caption. Amounts are kept in millions.

import { z } from "zod";
import type { DealStage } from "../render/dealStage.js";

export type Currency = "EUR" | "GBP" | "USD";

export interface Amount {
  currency: Currency;
  /** Millions of `currency` (7.5 = 7.5M). */
  millions: number;
  /** Add-ons in millions of the same currency, only when the text states them. */
  addOns?: number;
}

export interface DealMoney {
  bid?: Amount;
  asking?: Amount;
  fee?: Amount;
  /** Current market value (Transfermarkt), only from a manual post when the news names no amount; never read from news text. */
  value?: Amount;
}

/** Amounts the news text can carry (classifier + verifyMoney). */
export const MONEY_KINDS = ["bid", "asking", "fee"] as const;
/** A manual post can also give the market value. */
export const MANUAL_MONEY_KINDS = [...MONEY_KINDS, "value"] as const;
export type MoneyKind = (typeof MANUAL_MONEY_KINDS)[number];

const SYMBOL: Record<Currency, string> = { EUR: "€", GBP: "£", USD: "$" };
/** Plausible range of one amount, in millions: below it is wages or noise, above it is a misread. */
const MIN_MILLIONS = 0.1;
const MAX_MILLIONS = 500;

// --- reading the text ---------------------------------------------------------------------------------------------------

export interface Mention {
  currency: Currency;
  millions: number;
}

const NUM = String.raw`\d{1,3}(?:[.,]\d{3})+(?:[.,]\d+)?|\d+(?:[.,]\d+)?`;
const UNIT = String.raw`(billion|bn|milyar|millions?|mln|mn|milyon|m|thousand|k|bin)(?![a-z])`;
const CUR = String.raw`(€|£|\$|\beur(?![a-z])|\bgbp(?![a-z])|\busd(?![a-z])|\beuros?(?![a-z])|\bavro(?![a-z])|\bpounds?(?![a-z])|\bsterlin(?![a-z])|\bdollars?(?![a-z])|\bdolar(?![a-z]))`;
const RANGE = String.raw`(?:\s*[-–]\s*(${NUM}))?`;
/** "€80m", "€80 million", "€80-100m", "EUR 80m", "€80,000,000" */
const BEFORE = new RegExp(`${CUR}\\s*(${NUM})${RANGE}(?:\\s*${UNIT})?`, "gi");
/** "80M€", "80 million euros", "80 milyon euro", "100 milyon sterlin" */
const AFTER = new RegExp(`(${NUM})${RANGE}(?:\\s*${UNIT})?\\s*${CUR}`, "gi");

const currencyOf = (s: string): Currency => {
  const t = s.toLowerCase();
  if (t === "£" || t === "gbp" || t.startsWith("pound") || t === "sterlin") return "GBP";
  if (t === "$" || t === "usd" || t.startsWith("dollar") || t === "dolar") return "USD";
  return "EUR";
};

/** "7.5" -> 7.5, "7,5" -> 7.5, "80,000,000" -> 80000000, "1.250" -> 1250. */
function parseNum(s: string): number {
  if (/^\d{1,3}([.,]\d{3})+$/.test(s)) return Number(s.replace(/[.,]/g, ""));
  return Number(s.replace(",", "."));
}

const FACTOR: Record<string, number> = { billion: 1000, bn: 1000, milyar: 1000, million: 1, millions: 1, mln: 1, mn: 1, milyon: 1, m: 1, thousand: 0.001, k: 0.001, bin: 0.001 };

/** Every amount of money the text states, in millions, with its currency. A number with no currency, or with no unit, is not an amount. */
export function moneyMentions(text: string): Mention[] {
  const t = text.normalize("NFKC").replace(/\s+/g, " ");
  const out: Mention[] = [];
  const add = (cur: string, nums: (string | undefined)[], unit: string | undefined) => {
    for (const n of nums) {
      if (!n) continue;
      const v = parseNum(n);
      if (!Number.isFinite(v)) continue;
      const millions = unit ? v * FACTOR[unit.toLowerCase()] : v >= 100_000 ? v / 1e6 : NaN;
      if (Number.isFinite(millions)) out.push({ currency: currencyOf(cur), millions: +millions.toFixed(4) });
    }
  };
  for (const m of t.matchAll(BEFORE)) add(m[1], [m[2], m[3]], m[4]);
  for (const m of t.matchAll(AFTER)) add(m[4], [m[1], m[2]], m[3]);
  return out;
}

const close = (a: number, b: number) => Math.abs(a - b) <= Math.max(1e-6, Math.abs(b) * 1e-3);
const inText = (ms: Mention[], currency: Currency, millions: number) => ms.some((m) => m.currency === currency && close(m.millions, millions));

// --- the model's answer -------------------------------------------------------------------------------------------------

const CURRENCY_WORDS: Record<string, Currency> = { eur: "EUR", "€": "EUR", euro: "EUR", euros: "EUR", gbp: "GBP", "£": "GBP", pound: "GBP", pounds: "GBP", sterling: "GBP", usd: "USD", $: "USD", dollar: "USD", dollars: "USD" };

const RawAmount = z.object({
  amount: z.coerce.number(),
  currency: z.string(),
  addOns: z.coerce.number().nullable().optional(),
});

/** The model is asked for millions; a figure in whole units (80000000) is scaled down, so both ways of writing it can be checked. */
const toMillions = (n: number): number => (n >= 10_000 ? n / 1e6 : n);
const round = (n: number) => +n.toFixed(4);

export interface MoneyCheck {
  money?: DealMoney;
  /** Why an amount (or its add-ons) was not kept; logged by the pipeline. */
  notes: string[];
}

/**
 * Keeps an amount only when it is well formed, plausible, for a stage that can have it (a fee is agreed or official: SEALED / PACKED)
 * and when the same number in the same currency really appears in `text` (the item's own title and summary). Add-ons are checked the
 * same way and dropped alone when they are not in the text.
 */
export function verifyMoney(raw: Partial<Record<MoneyKind, unknown>> | undefined, text: string, stage: DealStage): MoneyCheck {
  const notes: string[] = [];
  const money: DealMoney = {};
  const mentions = moneyMentions(text);
  for (const kind of MONEY_KINDS) {
    const r = raw?.[kind];
    if (r === null || r === undefined) continue;
    const p = RawAmount.safeParse(r);
    const cur = p.success ? CURRENCY_WORDS[p.data.currency.trim().toLowerCase()] : undefined;
    if (!p.success || !cur) {
      notes.push(`${kind}: malformed amount or unknown currency`);
      continue;
    }
    const millions = round(toMillions(p.data.amount));
    const label = `${kind} ${fmtAmount({ currency: cur, millions })}`;
    if (!(millions >= MIN_MILLIONS && millions <= MAX_MILLIONS)) {
      notes.push(`${label}: outside the plausible range`);
      continue;
    }
    if (kind === "fee" && stage !== "sealed" && stage !== "packed") {
      notes.push(`${label}: a fee needs an agreed or official deal, the stage is ${stage.toUpperCase()}`);
      continue;
    }
    if (!inText(mentions, cur, millions)) {
      notes.push(`${label}: not in the item text`);
      continue;
    }
    const amount: Amount = { currency: cur, millions };
    const add = p.data.addOns == null ? 0 : round(toMillions(p.data.addOns));
    if (add > 0) {
      if (add >= MIN_MILLIONS && add <= MAX_MILLIONS && inText(mentions, cur, add)) amount.addOns = add;
      else notes.push(`${label}: add-ons ${fmtAmount({ currency: cur, millions: add })} dropped (not in the item text)`);
    }
    money[kind] = amount;
  }
  return { money: money.bid || money.asking || money.fee ? money : undefined, notes };
}

// --- showing it ---------------------------------------------------------------------------------------------------------

/** "€80M", "£45M", "€7.5M", "€500K". Never rounds a figure up or down beyond two decimals. */
export function fmtAmount(a: Pick<Amount, "currency" | "millions">): string {
  const sym = SYMBOL[a.currency];
  if (a.millions < 1) return `${sym}${+(a.millions * 1000).toFixed(0)}K`;
  return `${sym}${+a.millions.toFixed(2)}M`;
}

export interface MoneyPart {
  kind: MoneyKind;
  amount: Amount;
}

/** What is shown: the fee when there is one (it supersedes the bid and the asking price), else the bid and the asking price. */
export function shownMoney(m: DealMoney | undefined): MoneyPart[] {
  if (!m) return [];
  if (m.fee) return [{ kind: "fee", amount: m.fee }];
  const out: MoneyPart[] = [];
  if (m.bid) out.push({ kind: "bid", amount: m.bid });
  if (m.asking) out.push({ kind: "asking", amount: m.asking });
  if (!out.length && m.value) out.push({ kind: "value", amount: m.value });
  return out;
}

/** One segment of the card line: "BID", "€80M", "(+€10M)". */
export interface CardMoneySegment {
  label: string;
  value: string;
  addOns?: string;
}

/**
 * Label of a card amount. With the stage given (the k9 card) a fee or a bid on a warm / hot / cold rumour is "REPORTED FEE" / "REPORTED BID": a number in a
 * rumour must not look confirmed. Plain "FEE" only on sealed / packed; "ASKING" and a bid on a sealed / packed deal keep their own word.
 */
export function moneyLabel(kind: MoneyKind, stage?: DealStage): string {
  if (kind === "value") return "MARKET VALUE";
  const rumour = stage === "warm" || stage === "hot" || stage === "cold";
  return rumour && (kind === "fee" || kind === "bid") ? `REPORTED ${kind.toUpperCase()}` : kind.toUpperCase();
}

export function cardMoney(m: DealMoney | undefined, stage?: DealStage): CardMoneySegment[] {
  return shownMoney(m).map(({ kind, amount }) => ({
    label: moneyLabel(kind, stage),
    value: fmtAmount(amount),
    addOns: amount.addOns ? `(+${fmtAmount({ currency: amount.currency, millions: amount.addOns })})` : undefined,
  }));
}

/** Plain text of the card line, for logs and tests: "BID €80M  ·  ASKING €100M". */
export const cardMoneyText = (m: DealMoney | undefined): string => cardMoney(m).map((s) => [s.label, s.value, s.addOns].filter(Boolean).join(" ")).join("  ·  ");

/** How many wordings a market value has in the caption (see captionMoneyLine). */
export const VALUE_WORDINGS = 3;

/**
 * The caption line: "Reported bid: €80M. Asking price: €100M." / "Fee: €80M (+€10M add-ons)." No source is named. A market value has three wordings,
 * picked by `variant`: "Market value: €200M." / "Valued at €200M by Transfermarkt." / "Transfermarkt value: €200M." (fbRepost.moneyFromCaption reads all of them back).
 */
export function captionMoneyLine(m: DealMoney | undefined, stage: DealStage, variant = 0): string | null {
  const parts = shownMoney(m).map(({ kind, amount }) => {
    const add = amount.addOns ? ` (+${fmtAmount({ currency: amount.currency, millions: amount.addOns })} add-ons)` : "";
    if (kind === "value") {
      const v = fmtAmount(amount);
      return [`Market value: ${v}.`, `Valued at ${v} by Transfermarkt.`, `Transfermarkt value: ${v}.`][((variant % VALUE_WORDINGS) + VALUE_WORDINGS) % VALUE_WORDINGS];
    }
    const label = kind === "bid" ? "Reported bid" : kind === "asking" ? "Asking price" : stage === "packed" ? "Fee" : "Reported fee";
    return `${label}: ${fmtAmount(amount)}${add}.`;
  });
  return parts.length ? parts.join(" ") : null;
}
