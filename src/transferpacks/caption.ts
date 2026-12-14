// Captions for Instagram and Threads. Plain news-app style: headline, stage, one line of context from Wikipedia facts, hashtags, the
// follow line. No news-source credit anywhere (the owner's rule), no clickbait, no "here we go". The one required attribution is the
// Commons photo licence (CC BY / BY-SA), kept as the small last line.

import { CAPTION_MAX, THREADS_TEXT_MAX } from "../config.js";
import type { DealStage } from "../render/dealStage.js";
import { fold } from "../util/text.js";
import { STAGE_BLURB, headlineLine, type DealFacts } from "./lines.js";
import { captionMoneyLine, type DealMoney } from "./money.js";

export interface CaptionInput {
  facts: DealFacts;
  /** Player's full name for the tag ("Rafael Leão"). */
  fullName: string;
  age?: number;
  nationality?: string;
  apps?: number;
  goals?: number;
  /** Bid / asking price / fee the news states (checked against the item text); the caption gets one line for it. */
  money?: DealMoney;
  /** Commons photo credit. Absent when the card shows an illustration instead of the photo (k9 theme with an FM-based portrait): nothing to credit. */
  photo?: { author: string; license: string };
}

/** "Rafael Leão" -> "#RafaelLeao" (accents dropped, searchable). */
export function tag(words: string): string | null {
  const t = words
    .replace(/\(.*?\)/g, " ")
    .split(/\s+/)
    .map((w) => {
      const f = fold(w).replace(/[^a-z0-9]/g, "");
      // short all-caps names stay capitals (PSV, AEK), everything else is Capitalised
      return f ? (w === w.toUpperCase() && f.length <= 4 ? f.toUpperCase() : f[0].toUpperCase() + f.slice(1)) : "";
    })
    .join("");
  return t.length >= 3 && t.length <= 30 ? `#${t}` : null;
}

/** Up to 5 hashtags (the Instagram limit): #transfers, #transfernews, the player, the buying club, the selling club. */
export function hashtags(i: CaptionInput): string[] {
  const out: string[] = [];
  for (const t of ["#transfers", "#transfernews", tag(i.fullName), tag(i.facts.to), tag(i.facts.from)]) if (t && !out.some((o) => o.toLowerCase() === t.toLowerCase())) out.push(t);
  return out.slice(0, 5);
}

/** "Photo: <author> / CC BY-SA 4.0". Commons authors may be long: cut, never dropped (the licence needs the attribution). */
export function photoLine(p: { author: string; license: string }, max = 120): string {
  const author = p.author.replace(/\s+/g, " ").replace(/[@#]/g, "").trim() || "Wikimedia Commons";
  const lic = p.license.trim();
  const line = `Photo: ${author} / ${lic}`;
  return line.length <= max ? line : `Photo: ${author.slice(0, Math.max(10, max - lic.length - 11)).trim()}… / ${lic}`;
}

const STAGE_NAME: Record<DealStage, string> = { cold: "COLD", warm: "WARM", hot: "HOT", sealed: "SEALED", packed: "PACKED" };

export const stageLine = (s: DealStage): string => `Stage: ${STAGE_NAME[s]} (${STAGE_BLURB[s]})`;

/** One line about the player from the Wikipedia facts the card shows. */
export function contextLine(i: CaptionInput): string | null {
  const who = [i.age ? `${i.age}` : "", i.nationality ?? ""].filter(Boolean).join(", ");
  const rec = i.apps ? `${i.apps} club games${i.goals ? ` and ${i.goals} goals` : ""}` : "";
  if (!who && !rec) return null;
  return `${i.fullName}${who ? ` (${who})` : ""}${rec ? ` has ${rec}` : ""}.`;
}

const FOLLOW = "Follow @transferpacks";

export function buildCaption(i: CaptionInput): string {
  const money = captionMoneyLine(i.money, i.facts.stage);
  const parts = [headlineLine(i.facts), [stageLine(i.facts.stage), money, contextLine(i)].filter(Boolean).join("\n"), hashtags(i).join(" "), FOLLOW, i.photo ? photoLine(i.photo) : ""].filter(Boolean);
  const text = parts.join("\n\n");
  if (text.length > CAPTION_MAX) throw new Error(`caption is ${text.length} chars (max ${CAPTION_MAX})`);
  return text;
}

/** Threads text, at most 500 chars: the context line and then the hashtags give way first; headline, stage (with the money line), follow line and photo credit stay. */
export function buildThreadsText(i: CaptionInput, max = THREADS_TEXT_MAX): string {
  const head = headlineLine(i.facts);
  const stage = [stageLine(i.facts.stage), captionMoneyLine(i.money, i.facts.stage)].filter(Boolean).join("\n");
  const ctx = contextLine(i);
  const tags = hashtags(i);
  const credit = i.photo ? photoLine(i.photo) : "";
  const variants = [
    [head, [stage, ctx].filter(Boolean).join("\n"), tags.slice(0, 3).join(" "), FOLLOW, credit],
    [head, stage, tags.slice(0, 3).join(" "), FOLLOW, credit],
    [head, stage, tags.slice(0, 1).join(" "), FOLLOW, credit],
    [head, stage, FOLLOW, credit],
  ];
  for (const v of variants) {
    const t = v.filter(Boolean).join("\n\n");
    if (t.length <= max) return t;
  }
  return [head, stage, FOLLOW, i.photo ? photoLine(i.photo, 60) : ""].filter(Boolean).join("\n\n").slice(0, max);
}

// --- multi-card pack: one buying club, 2-3 players, one caption ---------------------------------------------------------------------------

const COUNT_WORD = ["", "one", "two", "three"];
const joinNames = (names: string[]): string => (names.length <= 1 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`);

/** Up to 5 hashtags for a pack: #transfers, #transfernews, the buying club, then the players. */
export function packHashtags(cards: CaptionInput[]): string[] {
  const out: string[] = [];
  for (const t of ["#transfers", "#transfernews", tag(cards[0].facts.to), ...cards.map((c) => tag(c.fullName))]) if (t && !out.some((o) => o.toLowerCase() === t.toLowerCase())) out.push(t);
  return out.slice(0, 5);
}

/** The photo credits of the cards whose photo is shown (a card with an illustrated portrait has none). */
const packCredits = (cards: CaptionInput[], max?: number) => [...new Set(cards.flatMap((c) => (c.photo ? [photoLine(c.photo, max)] : [])))];

/**
 * Caption of a pack reel ("N CARDS INSIDE"): one line that names the buying club and the players, then each card's headline, stage and amount, the
 * hashtags, the follow line and the photo credits that apply. Built from the same line builders as a single card, so the wording is the same.
 */
export function buildPackCaption(cards: CaptionInput[]): string {
  const to = cards[0].facts.to;
  const hook = `${to} are linked with ${COUNT_WORD[cards.length] ?? cards.length} players: ${joinNames(cards.map((c) => c.fullName))}. One pack, ${COUNT_WORD[cards.length] ?? cards.length} cards.`;
  const blocks = cards.map((c) => [headlineLine(c.facts), [stageLine(c.facts.stage), captionMoneyLine(c.money, c.facts.stage)].filter(Boolean).join("\n")].join("\n"));
  const text = [hook, ...blocks, packHashtags(cards).join(" "), FOLLOW, ...packCredits(cards)].join("\n\n");
  if (text.length > CAPTION_MAX) throw new Error(`caption is ${text.length} chars (max ${CAPTION_MAX})`);
  return text;
}

/** Threads text of a pack, at most 500 chars: the per-card stage lines give way first, then the hashtags. */
export function buildPackThreadsText(cards: CaptionInput[], max = THREADS_TEXT_MAX): string {
  const to = cards[0].facts.to;
  const hook = `${to} are linked with ${COUNT_WORD[cards.length] ?? cards.length} players: ${joinNames(cards.map((c) => c.fullName))}.`;
  const heads = cards.map((c) => headlineLine(c.facts)).join("\n");
  const stages = cards.map((c) => `${c.fullName.split(" ").at(-1)}: ${STAGE_NAME[c.facts.stage]}`).join(", ");
  const tags = packHashtags(cards);
  const credits = packCredits(cards, 60).join("\n");
  const variants = [
    [hook, heads, tags.slice(0, 3).join(" "), FOLLOW, credits],
    [hook, stages, tags.slice(0, 3).join(" "), FOLLOW, credits],
    [hook, stages, tags.slice(0, 1).join(" "), FOLLOW, credits],
    [hook, stages, FOLLOW, credits],
    [hook, FOLLOW],
  ];
  for (const v of variants) {
    const t = v.filter(Boolean).join("\n\n");
    if (t.length <= max) return t;
  }
  return [hook, FOLLOW].join("\n\n").slice(0, max);
}
