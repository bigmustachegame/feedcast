// Captions for Instagram, Threads, Facebook and YouTube: a hook line (emoji, buying club, verb, player), the amount, the stage with its emoji, one stats line from
// Wikipedia facts, a question, the follow line, exactly 5 hashtags. No news-source credit anywhere (the owner's rule), no clickbait, no "here we go". The one required attribution is the
// Commons photo licence (CC BY / BY-SA), kept as the small last line.

import { CAPTION_MAX, THREADS_TEXT_MAX } from "../config.js";
import type { DealStage } from "../render/dealStage.js";
import { fold } from "../util/text.js";
import { STAGE_BLURB, hotKind, possessive, type DealFacts } from "./lines.js";
import { captionMoneyLine, shownMoney, type DealMoney } from "./money.js";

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

/** Hashtags people search, by folded name (see foldKey). Anything not listed falls back to the CamelCase ASCII of the name. */
const PLAYER_TAGS: Record<string, string> = {
  "victor osimhen": "Osimhen", "osimhen": "Osimhen", "vinicius junior": "ViniJr", "vinicius jr": "ViniJr", "rafael leao": "Leao", "rafa leao": "Leao", "erling haaland": "Haaland",
  "kylian mbappe": "Mbappe", "lamine yamal": "Yamal", "mohamed salah": "Salah", "harry kane": "Kane", "jude bellingham": "Bellingham", "bukayo saka": "Saka", "florian wirtz": "Wirtz",
  "jamal musiala": "Musiala", "viktor gyokeres": "Gyokeres", "bruno fernandes": "BrunoFernandes", "federico valverde": "Valverde", "kenan yildiz": "Yildiz", "victor boniface": "Boniface",
  "alexander isak": "Isak", "marcus rashford": "Rashford", "declan rice": "Rice", "rodri": "Rodri", "pedri": "Pedri", "gavi": "Gavi", "raphinha": "Raphinha", "lautaro martinez": "Lautaro",
};
const CLUB_TAGS: Record<string, string> = {
  "bayern munich": "FCBayern", "bayern": "FCBayern", "paris saint-germain": "PSG", "paris saint germain": "PSG", "psg": "PSG", "real madrid": "RealMadrid", "barcelona": "FCBarcelona",
  "manchester united": "ManUtd", "manchester city": "ManCity", "arsenal": "Arsenal", "chelsea": "Chelsea", "liverpool": "LFC", "tottenham hotspur": "Spurs", "tottenham": "Spurs",
  "newcastle united": "NUFC", "aston villa": "AVFC", "west ham united": "WestHam", "juventus": "Juventus", "inter milan": "InterMilan", "inter": "InterMilan", "ac milan": "ACMilan", "milan": "ACMilan",
  "napoli": "Napoli", "as roma": "ASRoma", "roma": "ASRoma", "atletico madrid": "Atletico", "borussia dortmund": "BVB", "bayer leverkusen": "Leverkusen", "galatasaray": "Galatasaray",
  "fenerbahce": "Fenerbahce", "besiktas": "Besiktas", "benfica": "Benfica", "porto": "FCPorto", "sporting cp": "Sporting", "ajax": "Ajax", "al-hilal": "AlHilal", "al hilal": "AlHilal", "al-nassr": "AlNassr", "al nassr": "AlNassr",
};
const foldKey = (s: string) => fold(s).replace(/[^a-z0-9]+/g, " ").trim();
const mappedTag = (map: Record<string, string>, name: string): string | null => {
  const hit = map[foldKey(name)] ?? map[foldKey(name).replace(/^fc /, "")];
  return hit ? `#${hit}` : tag(name);
};
/** "#Osimhen" for the players we know, else "#RafaelLeao" style. */
export const playerTag = (fullName: string): string | null => mappedTag(PLAYER_TAGS, fullName);
/** "#FCBayern" for the clubs we know, else the CamelCase ASCII of the name. */
export const clubTag = (club: string): string | null => mappedTag(CLUB_TAGS, club);

const uniqueTags = (list: (string | null)[]): string[] => {
  const out: string[] = [];
  for (const t of list) if (t && !out.some((o) => o.toLowerCase() === t.toLowerCase())) out.push(t);
  return out.slice(0, 5);
};

/** Exactly the 5 hashtags of a single card: the player, the selling club, the buying club, #Transfer, #TransferNews (fewer only when two of them are the same). */
export function hashtags(i: CaptionInput): string[] {
  return uniqueTags([playerTag(i.fullName), clubTag(i.facts.from), clubTag(i.facts.to), "#Transfer", "#TransferNews"]);
}

/** "Photo: <author> / CC BY-SA 4.0". Commons authors may be long: cut, never dropped (the licence needs the attribution). */
export function photoLine(p: { author: string; license: string }, max = 120): string {
  const author = p.author.replace(/\s+/g, " ").replace(/[@#]/g, "").trim() || "Wikimedia Commons";
  const lic = p.license.trim();
  const line = `Photo: ${author} / ${lic}`;
  return line.length <= max ? line : `Photo: ${author.slice(0, Math.max(10, max - lic.length - 11)).trim()}… / ${lic}`;
}

const STAGE_NAME: Record<DealStage, string> = { cold: "COLD", warm: "WARM", hot: "HOT", sealed: "SEALED", packed: "PACKED" };
const STAGE_EMOJI: Record<DealStage, string> = { cold: "🔵", warm: "🟡", hot: "🟠", sealed: "🟢", packed: "✅" };

/** "Stage: WARM 🟡 (interest reported)" */
export const stageLine = (s: DealStage): string => `Stage: ${STAGE_NAME[s]} ${STAGE_EMOJI[s]} (${STAGE_BLURB[s]})`;

/** Line 1: emoji, the buying club, a verb that fits the stage, the player. Built from the classified fields only; no source is named. */
export function hookLine(f: DealFacts, fullName: string): string {
  const who = fullName;
  switch (f.stage) {
    case "cold":
      return `🚨 ${possessive(f.to)} move for ${who} is off`;
    case "warm":
      return `🚨 ${f.to} want ${who}`;
    case "hot":
      return hotKind(f.quote) === "bid" ? `🚨 ${f.to} bid for ${who}` : `🚨 ${f.to} close in on ${who}`;
    case "sealed":
      return `🚨 ${f.to} agree a deal for ${who}`;
    case "packed":
      return `🚨 ${f.to} sign ${who}`;
  }
}

/** The amount line. While the deal is open the selling club has not said anything yet, so warm and hot say that. No amount, no line. */
export function moneyLine(i: CaptionInput): string | null {
  const m = captionMoneyLine(i.money, i.facts.stage);
  if (!m) return null;
  const valueOnly = shownMoney(i.money).every((s) => s.kind === "value");
  return (i.facts.stage === "warm" || i.facts.stage === "hot") && !valueOnly ? `${m} ${i.facts.from} have not answered yet.` : m;
}

/** "27 · Nigeria · 139 goals in 233 club games", only the parts that are known. */
export function statsLine(i: CaptionInput): string | null {
  const rec = i.apps ? `${i.goals ? `${i.goals} goals in ` : ""}${i.apps} club games` : "";
  const parts = [i.age ? `${i.age}` : "", i.nationality ?? "", rec].filter(Boolean);
  return parts.length ? parts.join(" · ") : null;
}

/** Name people use for the player in the question: the surname ("Júnior" and "Jr" take the name before it). */
function shortName(fullName: string): string {
  const words = fullName.trim().split(/\s+/);
  const last = words.at(-1) ?? fullName;
  return /^(jr\.?|j[uú]nior|junior)$/i.test(last) && words.length > 1 ? words.at(-2)! : last;
}

const CLUB_SHORT: Record<string, string> = { "bayern munich": "Bayern", "paris saint-germain": "PSG", "paris saint germain": "PSG", "manchester united": "Man United", "manchester city": "Man City", "tottenham hotspur": "Spurs", "newcastle united": "Newcastle", "atletico madrid": "Atletico" };
const clubShort = (club: string) => CLUB_SHORT[foldKey(club)] ?? club;

/** The question that asks for the comment. */
export const questionLine = (i: CaptionInput): string => `Would ${shortName(i.fullName)} fit at ${clubShort(i.facts.to)}? 👇`;

const FOLLOW = "Follow @transferpacks for daily transfer packs 📦";

/** The parts of a single-card caption, in order. */
function parts(i: CaptionInput) {
  return { hook: hookLine(i.facts, i.fullName), money: moneyLine(i), stage: stageLine(i.facts.stage), stats: statsLine(i), question: questionLine(i), tags: hashtags(i), credit: i.photo ? photoLine(i.photo) : "" };
}

/**
 * Instagram caption (also the Facebook and YouTube text):
 *   🚨 Bayern Munich want Victor Osimhen
 *   Reported fee: €105M. Galatasaray have not answered yet.
 *
 *   Stage: WARM 🟡 (interest reported)
 *   27 · Nigeria · 139 goals in 233 club games
 *
 *   Would Osimhen fit at Bayern? 👇
 *   Follow @transferpacks for daily transfer packs 📦
 *
 *   #Osimhen #Galatasaray #FCBayern #Transfer #TransferNews
 * and, only when the card shows a Commons photo, its licence credit as the last line.
 */
export function buildCaption(i: CaptionInput): string {
  const p = parts(i);
  const text = [[p.hook, p.money].filter(Boolean).join("\n"), [p.stage, p.stats].filter(Boolean).join("\n"), [p.question, FOLLOW].join("\n"), p.tags.join(" "), p.credit].filter(Boolean).join("\n\n");
  if (text.length > CAPTION_MAX) throw new Error(`caption is ${text.length} chars (max ${CAPTION_MAX})`);
  return text;
}

const fits = (variants: string[][], max: number): string | undefined => variants.map((v) => v.filter(Boolean).join("\n\n")).find((t) => t.length <= max);

/** Threads text, at most 500 chars: the same text; the stats line, the question and then hashtags give way first; hook, stage (with the money line), follow line and photo credit stay. */
export function buildThreadsText(i: CaptionInput, max = THREADS_TEXT_MAX): string {
  const p = parts(i);
  const head = [p.hook, p.money].filter(Boolean).join("\n");
  const stage = [p.stage, p.stats].filter(Boolean).join("\n");
  const found = fits(
    [
      [head, stage, [p.question, FOLLOW].join("\n"), p.tags.join(" "), p.credit],
      [head, stage, [p.question, FOLLOW].join("\n"), p.tags.slice(0, 3).join(" "), p.credit],
      [head, p.stage, FOLLOW, p.tags.slice(0, 3).join(" "), p.credit],
      [head, p.stage, FOLLOW, p.tags.slice(0, 1).join(" "), p.credit],
      [head, p.stage, FOLLOW, p.credit],
    ],
    max,
  );
  return found ?? [p.hook, p.stage, FOLLOW, i.photo ? photoLine(i.photo, 60) : ""].filter(Boolean).join("\n\n").slice(0, max);
}

// --- multi-card pack: one buying club, 2-3 players, one caption ---------------------------------------------------------------------------

/** 5 hashtags for a pack: the buying club, up to 2 players, #Transfer, #TransferNews. */
export function packHashtags(cards: CaptionInput[]): string[] {
  return uniqueTags([clubTag(cards[0].facts.to), ...cards.slice(0, 2).map((c) => playerTag(c.fullName)), "#Transfer", "#TransferNews"]);
}

/** The photo credits of the cards whose photo is shown (a card with an illustrated portrait has none). */
const packCredits = (cards: CaptionInput[], max?: number) => [...new Set(cards.flatMap((c) => (c.photo ? [photoLine(c.photo, max)] : [])))];

/** "🚨 Galatasaray chase 3 stars" */
const packHook = (cards: CaptionInput[]): string => `🚨 ${cards[0].facts.to} chase ${cards.length} stars`;

/** One line per player: "Erling Haaland (Manchester City) · HOT 🟠 · Reported bid: €180M." */
const packLine = (c: CaptionInput): string => [`${c.fullName} (${c.facts.from})`, `${STAGE_NAME[c.facts.stage]} ${STAGE_EMOJI[c.facts.stage]}`, captionMoneyLine(c.money, c.facts.stage)].filter(Boolean).join(" · ");

/** Caption of a pack reel ("N CARDS INSIDE"): the hook names the buying club and the count, one line per player, the question, the follow line, the hashtags and the photo credits that apply. */
export function buildPackCaption(cards: CaptionInput[]): string {
  const text = [packHook(cards), cards.map(packLine).join("\n"), `Which one lands first? 👇\n${FOLLOW}`, packHashtags(cards).join(" "), ...packCredits(cards)].join("\n\n");
  if (text.length > CAPTION_MAX) throw new Error(`caption is ${text.length} chars (max ${CAPTION_MAX})`);
  return text;
}

/** Threads text of a pack, at most 500 chars: the money in the player lines gives way first, then the question and the hashtags. */
export function buildPackThreadsText(cards: CaptionInput[], max = THREADS_TEXT_MAX): string {
  const hook = packHook(cards);
  const lines = cards.map(packLine).join("\n");
  const short = cards.map((c) => `${c.fullName} · ${STAGE_NAME[c.facts.stage]} ${STAGE_EMOJI[c.facts.stage]}`).join("\n");
  const tags = packHashtags(cards);
  const credits = packCredits(cards, 60).join("\n");
  const ask = `Which one lands first? 👇\n${FOLLOW}`;
  const found = fits(
    [
      [hook, lines, ask, tags.join(" "), credits],
      [hook, short, ask, tags.join(" "), credits],
      [hook, short, FOLLOW, tags.slice(0, 3).join(" "), credits],
      [hook, short, FOLLOW, credits],
      [hook, short, FOLLOW],
    ],
    max,
  );
  return found ?? [hook, FOLLOW].join("\n\n").slice(0, max);
}
