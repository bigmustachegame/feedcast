// Captions for Instagram, Threads, Facebook and YouTube: a hook line (emoji, buying club, singular verb, player), the amount, the stage with its emoji, one stats line from
// Wikipedia facts, a question, the follow line, exactly 5 hashtags. The hook, the "has not answered" note, the stats line and the question each have several wordings; one is
// picked by a hash of the seed (deal key + UTC date), so two posts rarely read alike and the same post always reads the same. The caption ends with one source line,
// "Source: @FabrizioRomano" (a reporter of the owner's list) or "Source: Sky Sports" (an approved outlet), appended by this file from the data of the item (source.ts), never written by a model; the
// editorial body itself still names no source. No clickbait, no "here we go". The Commons photo licence (CC BY / BY-SA), when the card shows a photo, is the line just above the source line.

import { CAPTION_MAX, THREADS_TEXT_MAX } from "../config.js";
import type { DealStage } from "../render/dealStage.js";
import { fold } from "../util/text.js";
import { STAGE_BLURB, hotKind, possessive, type DealFacts } from "./lines.js";
import type { Editorial } from "./editorial.js";
import { sourceLine } from "./source.js";
import { captionMoneyLine, fmtAmount, shownMoney, VALUE_WORDINGS, type Currency, type DealMoney } from "./money.js";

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
  /** The source label ("@FabrizioRomano", "Sky Sports", see source.ts): the caption's very last line is "Source: <label>". Absent: no source line. */
  source?: string;
  /** Picks the wording of the variable lines (hook, money note, stats, question). Pipeline: deal key + UTC date. Absent: player + buying club + today's UTC date. */
  seed?: string;
  /**
   * The editorially written headline + body (editorial.ts, already checked against the facts). Present: it replaces the hook, the stats line and the question
   * of the templates. Absent: the templates. For a pack only the first card carries it (one text for the whole pack).
   */
  editorial?: Editorial;
  /** A headline typed for a manual post: the first line when the editorial writer fell back to the templates (with an editorial it is already the headline). */
  headline?: string;
}

/** FNV-1a, 32 bit: small, stable across runs and platforms. */
function hash32(s: string): number {
  let h = 0x811c9dc5;
  for (let k = 0; k < s.length; k++) h = Math.imul(h ^ s.charCodeAt(k), 0x01000193);
  return h >>> 0;
}

/** The seed of a caption: the given one, else player + buying club + today (UTC). */
export const seedOf = (i: CaptionInput): string => i.seed ?? `${i.fullName}|${i.facts.to}|${new Date().toISOString().slice(0, 10)}`;

/** Index in [0, n) for this seed and line (`salt`); the same input always gives the same index. */
export const pickIndex = (seed: string, salt: string, n: number): number => (n > 0 ? hash32(`${seed}|${salt}`) % n : 0);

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
/** One plain word people search for each club (owner rule: no FC / AC / CF prefixes): #Barcelona, #Besiktas, #Madrid, #Bayern, #PSG. */
const CLUB_TAGS: Record<string, string> = {
  "bayern munich": "Bayern", "fc bayern munchen": "Bayern", "bayern munchen": "Bayern", "bayern": "Bayern", "paris saint-germain": "PSG", "paris saint germain": "PSG", "psg": "PSG",
  "real madrid": "Madrid", "barcelona": "Barcelona", "manchester united": "ManUtd", "manchester city": "ManCity", "arsenal": "Arsenal", "chelsea": "Chelsea", "liverpool": "Liverpool",
  "tottenham hotspur": "Tottenham", "tottenham": "Tottenham", "newcastle united": "Newcastle", "aston villa": "Villa", "west ham united": "WestHam", "juventus": "Juventus",
  "inter milan": "Inter", "internazionale": "Inter", "inter": "Inter", "ac milan": "Milan", "milan": "Milan", "napoli": "Napoli", "ssc napoli": "Napoli", "as roma": "Roma", "roma": "Roma",
  "atletico madrid": "Atletico", "borussia dortmund": "Dortmund", "bayer leverkusen": "Leverkusen", "galatasaray": "Galatasaray", "fenerbahce": "Fenerbahce", "besiktas": "Besiktas",
  "besiktas a s": "Besiktas", "besiktas jk": "Besiktas", "trabzonspor": "Trabzonspor", "benfica": "Benfica", "sl benfica": "Benfica", "porto": "Porto", "fc porto": "Porto", "sporting cp": "Sporting",
  "cska moscow": "CSKA", "cska moskva": "CSKA", "spartak moscow": "Spartak", "zenit": "Zenit", "zenit st petersburg": "Zenit", "lokomotiv moscow": "Lokomotiv", "dynamo moscow": "Dynamo",
  "ajax": "Ajax", "al-hilal": "AlHilal", "al hilal": "AlHilal", "al-nassr": "AlNassr", "al nassr": "AlNassr", "real betis": "Betis", "real hispalis": "Betis", "sevilla": "Sevilla",
  "villarreal": "Villarreal", "real sociedad": "RealSociedad", "athletic club": "Athletic", "rb leipzig": "Leipzig", "eintracht frankfurt": "Frankfurt", "olympique de marseille": "Marseille",
  "marseille": "Marseille", "olympique lyonnais": "Lyon", "lyon": "Lyon", "as monaco": "Monaco", "monaco": "Monaco", "lille": "Lille", "losc": "Lille", "psv": "PSV", "psv eindhoven": "PSV",
  "celtic": "Celtic", "rangers": "Rangers", "brighton": "Brighton", "brighton & hove albion": "Brighton", "brighton hove albion": "Brighton", "crystal palace": "Palace", "everton": "Everton",
};
/** Words that never go into a club hashtag: "AC Milan" -> "Milan", "Sevilla FC" -> "Sevilla". */
const CLUB_NOISE = /\b(fc|ac|cf|sc|afc|ssc|as|ss|sl|cd|ud|rc|rcd|sv|vfb|vfl|tsg|bv|jk|sk|a s|a\.s\.|club|calcio|futbol|football)\b/gi;
const foldKey = (s: string) => fold(s).replace(/[^a-z0-9]+/g, " ").trim();
const mappedTag = (map: Record<string, string>, name: string): string | null => {
  const hit = map[foldKey(name)] ?? map[foldKey(name).replace(/^fc /, "")];
  return hit ? `#${hit}` : tag(name);
};
/** "#Osimhen" for the players we know, else "#RafaelLeao" style. */
export const playerTag = (fullName: string): string | null => mappedTag(PLAYER_TAGS, fullName);
/** "#Bayern" for the clubs we know, else the CamelCase ASCII of the name. */
export const clubTag = (club: string): string | null => {
  const hit = CLUB_TAGS[foldKey(club)] ?? CLUB_TAGS[foldKey(club.replace(CLUB_NOISE, " "))];
  return hit ? `#${hit}` : tag(club.replace(CLUB_NOISE, " ").replace(/\s+/g, " ").trim() || club);
};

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

/** Hooks stay short: the YouTube title is the first line plus " #Shorts". */
const HOOK_MAX = 90;

/** Millions at which a market value or a fee makes a player a "star" in the hook (about EUR 50M in each currency). */
export const STAR_MILLIONS: Record<Currency, number> = { EUR: 50, GBP: 43, USD: 55 };
const isStar = (m: DealMoney | undefined): boolean => [m?.value, m?.fee].some((a) => a && a.millions >= STAR_MILLIONS[a.currency]);

interface HookCtx {
  to: string;
  toShort: string;
  from: string;
  fromShort: string;
  name: string;
  role: string;
  age: number | undefined;
  /** "Bayern star winger Michael Olise", or "Bayern's Michael Olise" when there is nothing to describe him with. Only what the data supports: "star" needs a market value or fee of about EUR 50M. */
  fromDesc: string;
  /** "Bayern's star winger Michael Olise" / "Bayern's Michael Olise". */
  owned: string;
}
type Tpl = (c: HookCtx) => string | null;
/** A template that needs the selling club. */
const withFrom = (f: Tpl): Tpl => (c) => (c.from ? f(c) : null);

const HOOKS: Record<"cold" | "warm" | "hotTalks" | "hotBid" | "sealed" | "packed", Tpl[]> = {
  warm: [
    (c) => (c.from ? `🚨 ${c.to} wants to sign ${c.owned}` : `🚨 ${c.to} wants ${c.name}`),
    (c) => `👀 ${c.to} is eyeing ${c.fromDesc}`,
    (c) => `🚨 ${c.name} is on ${possessive(c.toShort)} radar`,
    (c) => (c.age ? `🚨 ${c.to} wants ${c.age}-year-old ${c.name}` : null),
    withFrom((c) => `👀 ${c.to} is interested in ${c.owned}`),
    withFrom((c) => `🚨 ${c.to} wants ${c.name} from ${c.fromShort}`),
    (c) => (c.age && c.role ? `👀 ${c.to} is eyeing ${c.age}-year-old ${c.role} ${c.name}` : null),
  ],
  hotTalks: [
    (c) => `🔥 ${c.to} is closing in on ${c.name}`,
    withFrom((c) => `🔥 ${c.to} is pushing hard for ${c.fromShort}'s ${c.name}`),
    (c) => `🔥 ${c.to} is closing in on ${c.fromDesc}`,
    (c) => `🔥 ${c.to} is in advanced talks for ${c.fromDesc}`,
    (c) => `🔥 ${c.to} is moving fast for ${c.name}`,
  ],
  hotBid: [
    (c) => `🔥 ${c.to} has made a bid for ${c.name}`,
    withFrom((c) => `🔥 ${c.to} is pushing hard for ${c.fromShort}'s ${c.name}`),
    (c) => `🔥 ${c.to} has bid for ${c.fromDesc}`,
    (c) => `🔥 ${c.to} puts in a bid for ${c.name}`,
    (c) => `🔥 ${c.to} has made a bid for ${c.fromDesc}`,
  ],
  sealed: [
    (c) => `🤝 ${c.to} agrees a deal for ${c.name}`,
    (c) => `🤝 ${c.name} is set to join ${c.to}`,
    withFrom((c) => `🤝 ${c.to} agrees a deal with ${c.fromShort} for ${c.name}`),
    (c) => `🤝 ${c.to} is set to land ${c.fromDesc}`,
  ],
  packed: [
    (c) => `✅ ${c.to} signs ${c.name}`,
    (c) => `✅ Official: ${c.name} joins ${c.to}`,
    withFrom((c) => `✅ ${c.name} joins ${c.to} from ${c.fromShort}`),
    (c) => `✅ Official: ${c.to} signs ${c.fromDesc}`,
  ],
  cold: [
    (c) => `❄️ ${possessive(c.to)} move for ${c.name} is off`,
    (c) => `❄️ ${c.to} pulls out of the race for ${c.name}`,
    (c) => `❄️ ${c.to} backs away from ${c.fromDesc}`,
    (c) => `❄️ ${possessive(c.to)} move for ${c.fromDesc} is off`,
  ],
};

function hookCtx(i: CaptionInput): HookCtx {
  const f = i.facts;
  const desc = [isStar(i.money) ? "star" : "", f.role].filter(Boolean).join(" ");
  const fromShort = f.from ? clubShort(f.from) : "";
  const name = i.fullName;
  return {
    to: f.to,
    toShort: clubShort(f.to),
    from: f.from,
    fromShort,
    name,
    role: f.role,
    age: i.age ? Number(i.age) : undefined,
    fromDesc: !fromShort ? (desc ? `${desc} ${name}` : name) : desc ? `${fromShort} ${desc} ${name}` : `${possessive(fromShort)} ${name}`,
    owned: !fromShort ? name : desc ? `${possessive(fromShort)} ${desc} ${name}` : `${possessive(fromShort)} ${name}`,
  };
}

/** Every hook wording that fits this deal (needed facts known, at most HOOK_MAX chars); never empty. */
export function hookCandidates(i: CaptionInput): string[] {
  const f = i.facts;
  const set = f.stage === "hot" ? (hotKind(f.quote) === "bid" ? HOOKS.hotBid : HOOKS.hotTalks) : HOOKS[f.stage];
  const c = hookCtx(i);
  const all = [...new Set(set.map((t) => t(c)).filter((t): t is string => !!t))];
  const fits = all.filter((t) => [...t].length <= HOOK_MAX);
  if (fits.length) return fits;
  // a very long club or player name: the plainest wording with the short club name
  const verb = { cold: "", warm: "wants", hot: "is closing in on", sealed: "agrees a deal for", packed: "signs" }[f.stage];
  return [f.stage === "cold" ? `❄️ ${possessive(c.toShort)} move for ${c.name} is off` : `${all[0]?.split(" ")[0] ?? "🚨"} ${c.toShort} ${verb} ${c.name}`];
}

/** Line 1: emoji, the buying club, a singular verb that fits the stage, the player (and, when known, the selling club, the role and the age). Built from the classified fields only; no source is named. */
export function hookLine(i: CaptionInput): string {
  const list = hookCandidates(i);
  return list[pickIndex(seedOf(i), "hook", list.length)];
}

/** "Galatasaray hasn't answered yet." in three wordings. */
const NOT_ANSWERED: ((club: string) => string)[] = [(c) => `${c} hasn't answered yet.`, (c) => `${c} has yet to respond.`, (c) => `${c} hasn't replied yet.`];

/** The amount line. While the deal is open the selling club has not said anything yet, so warm and hot say that. No amount, no line. */
export function moneyLine(i: CaptionInput): string | null {
  const seed = seedOf(i);
  const valueOnly = shownMoney(i.money).every((s) => s.kind === "value");
  const m = captionMoneyLine(i.money, i.facts.stage, valueOnly ? pickIndex(seed, "value", VALUE_WORDINGS) : 0);
  if (!m) return null;
  const note = NOT_ANSWERED[pickIndex(seed, "note", NOT_ANSWERED.length)];
  return (i.facts.stage === "warm" || i.facts.stage === "hot") && !valueOnly && i.facts.from ? `${m} ${note(i.facts.from)}` : m;
}

const plural = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;
const upFirst = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** One factual sentence: "26-year-old Norway striker, 238 goals in 307 club games." / "238 goals in 307 club games at 26." / "Only 18 and already 30 goals in 90 club games." Only the parts that are known; nothing known, no line. */
export function statsLine(i: CaptionInput): string | null {
  const age = i.age ? Number(i.age) : 0;
  const apps = i.apps ? Number(i.apps) : 0;
  const goals = i.goals ? Number(i.goals) : 0;
  const rec = apps ? `${goals ? `${plural(goals, "goal")} in ` : ""}${plural(apps, "club game")}` : "";
  const who = [age ? `${age}-year-old` : "", i.nationality ?? "", i.facts.role].filter(Boolean).join(" ");
  if (!age && !i.nationality && !rec) return null; // the role alone is not a stats line
  if (!rec) return `${upFirst(who)}.`;
  const pool: string[] = [];
  if (age && age <= 21 && goals) pool.push(`Only ${age} and already ${rec}.`);
  if (who) pool.push(`${upFirst(who)}, ${rec}.`);
  if (age) pool.push(`${upFirst(rec)} at ${age}.`);
  if (!pool.length) pool.push(`${upFirst(rec)}.`);
  return pool[pickIndex(seedOf(i), "stats", pool.length)];
}

/** Name people use for the player in the question: the surname ("Júnior" and "Jr" take the name before it). */
function shortName(fullName: string, nationality?: string): string {
  const words = fullName.trim().split(/\s+/);
  // Korean and Chinese names put the family name first ("Kim Min-jae" -> "Kim")
  if (words.length > 1 && /\b(korea|china)\b/i.test(nationality ?? "")) return words[0];
  const last = words.at(-1) ?? fullName;
  return /^(jr\.?|j[uú]nior|junior)$/i.test(last) && words.length > 1 ? words.at(-2)! : last;
}

const CLUB_SHORT: Record<string, string> = { "bayern munich": "Bayern", "paris saint-germain": "PSG", "paris saint germain": "PSG", "manchester united": "Man United", "manchester city": "Man City", "tottenham hotspur": "Spurs", "newcastle united": "Newcastle", "atletico madrid": "Atletico" };
export const clubShort = (club: string) => CLUB_SHORT[foldKey(club)] ?? club;

/** The question that asks for the comment, in a wording that fits the stage ("Should Galatasaray sell?" only while the deal is open; the amount when there is one). */
export function questionLine(i: CaptionInput): string {
  const f = i.facts;
  const short = shortName(i.fullName, i.nationality);
  const toShort = clubShort(f.to);
  const open = f.stage === "warm" || f.stage === "hot";
  const pool: string[] = [];
  if (f.stage === "cold") {
    pool.push(`Who ends up signing ${short}? 👇`, `Was ${toShort} right to walk away? 👇`);
    if (f.from) pool.push(`Does ${short} stay at ${clubShort(f.from)}? 👇`);
  } else {
    pool.push(`Would ${short} fit at ${toShort}? 👇`, `Good move for ${short}? 👇`);
    if (open && f.from) pool.push(`Should ${clubShort(f.from)} sell? 👇`);
    const first = shownMoney(i.money)[0];
    if (first) pool.push(`Is ${fmtAmount(first.amount)} worth it for ${short}? 👇`);
  }
  return pool[pickIndex(seedOf(i), "question", pool.length)];
}

const FOLLOW = "Follow @transferpacks for daily transfer packs 📦";

/** Emoji in front of an editorial headline: by stage ("🚨" or "👀" for a rumour, picked by the seed). */
function editorialEmoji(i: CaptionInput): string {
  const st = i.facts.stage;
  return st === "warm" ? ["🚨", "👀"][pickIndex(seedOf(i), "emoji", 2)] : { cold: "❄️", hot: "🔥", sealed: "🤝", packed: "✅" }[st];
}

/** True when the text already says the amount ("€200M", "200 million"): the money line would repeat it. */
const statesAmount = (text: string, money: DealMoney | undefined): boolean => shownMoney(money).some(({ amount }) => new RegExp(`(^|[^\\d.])${amount.millions < 1 ? +(amount.millions * 1000).toFixed(0) : +amount.millions.toFixed(2)}(?![\\d])`).test(text));

/**
 * The parts of a single-card caption, in order. `head` is the hook (or the editorial headline + body) with the money line; `bare` the same without the money line;
 * `ask` is the question (templates) or the editorial engagement line, empty when there is none.
 */
function parts(i: CaptionInput) {
  const ed = i.editorial;
  const hook = ed ? `${editorialEmoji(i)} ${ed.headline}` : i.headline ? `${editorialEmoji(i)} ${i.headline}` : hookLine(i);
  const money = ed && statesAmount(`${ed.headline} ${ed.body}`, i.money) ? null : moneyLine(i);
  const bare = ed ? `${hook}\n\n${ed.body}` : hook;
  const head = ed ? `${hook}\n\n${[ed.body, money].filter(Boolean).join("\n")}` : [hook, money].filter(Boolean).join("\n");
  return { hook, money, head, bare, stage: stageLine(i.facts.stage), stats: ed ? null : statsLine(i), ask: ed ? ed.engagement : questionLine(i), tags: hashtags(i), credit: i.photo ? photoLine(i.photo) : "", source: sourceLine([i.source]) };
}

/**
 * Instagram caption (also the Facebook and YouTube text), the template layout:
 *   🚨 Bayern Munich wants to sign Galatasaray's striker Victor Osimhen
 *   Reported fee: €105M. Galatasaray hasn't answered yet.
 *
 *   Stage: WARM 🟡 (interest reported)
 *   27-year-old Nigeria striker, 139 goals in 233 club games.
 *
 *   Would Osimhen fit at Bayern? 👇
 *   Follow @transferpacks for daily transfer packs 📦
 *
 *   #Osimhen #Galatasaray #Bayern #Transfer #TransferNews
 *
 *   Source: @FabrizioRomano
 * The editorial layout: the headline, a blank line, the body (and the money line unless the body states the amount), the stage line, the engagement line when
 * there is one, the follow line, the hashtags. In both, only when the card shows a Commons photo, its licence credit; and, as the very last line, the source
 * ("Source: @FabrizioRomano" / "Source: Sky Sports"), when the post has one.
 */
export function buildCaption(i: CaptionInput): string {
  const p = parts(i);
  const text = [p.head, [p.stage, p.stats].filter(Boolean).join("\n"), [p.ask, FOLLOW].filter(Boolean).join("\n"), p.tags.join(" "), p.credit, p.source].filter(Boolean).join("\n\n");
  if (text.length > CAPTION_MAX) throw new Error(`caption is ${text.length} chars (max ${CAPTION_MAX})`);
  return text;
}

/** `text` cut so that `text` + the source line (always kept whole, as the last line) fit in `max`. */
const clip = (text: string, source: string, max: number): string => (source ? `${text.slice(0, Math.max(0, max - source.length - 2)).trimEnd()}\n\n${source}` : text.slice(0, max));

const fits = (variants: string[][], max: number): string | undefined => variants.map((v) => v.filter(Boolean).join("\n\n")).find((t) => t.length <= max);

/** Threads text, at most 500 chars: the same text; the stats line, the question and then hashtags give way first, then the money line; hook (and body), stage, follow line, photo credit and the source line stay. */
export function buildThreadsText(i: CaptionInput, max = THREADS_TEXT_MAX): string {
  const p = parts(i);
  // Threads makes the first hashtag the post's topic: the buying club's topic is where its fans are (owner decision), so its tag goes first
  const tags = threadsTags(i);
  const head = p.head;
  const stage = [p.stage, p.stats].filter(Boolean).join("\n");
  const ask = [p.ask, FOLLOW].filter(Boolean).join("\n");
  const found = fits(
    [
      [head, stage, ask, tags.join(" "), p.credit, p.source],
      [head, stage, ask, tags.slice(0, 3).join(" "), p.credit, p.source],
      [head, p.stage, FOLLOW, tags.slice(0, 3).join(" "), p.credit, p.source],
      [head, p.stage, FOLLOW, tags.slice(0, 1).join(" "), p.credit, p.source],
      [head, p.stage, FOLLOW, p.credit, p.source],
      [p.bare, p.stage, FOLLOW, tags.slice(0, 1).join(" "), p.credit, p.source],
      [p.bare, p.stage, FOLLOW, p.credit, p.source],
    ],
    max,
  );
  return found ?? clip([p.hook, p.stage, FOLLOW, i.photo ? photoLine(i.photo, 60) : ""].filter(Boolean).join("\n\n"), p.source, max);
}

// --- multi-card pack: one buying club, 2-3 players, one caption ---------------------------------------------------------------------------

/** 5 hashtags for a pack: the buying club, up to 2 players, #Transfer, #TransferNews. */
/** Hashtags of a Threads post: the buying club first (it becomes the post's topic), then the Instagram ones. */
export const threadsTags = (i: CaptionInput): string[] => uniqueTags([clubTag(i.facts.to), ...hashtags(i)]);

export function packHashtags(cards: CaptionInput[]): string[] {
  return uniqueTags([clubTag(cards[0].facts.to), ...cards.slice(0, 2).map((c) => playerTag(c.fullName)), "#Transfer", "#TransferNews"]);
}

/** The source line of a pack: every distinct source of its cards, once. */
const packSource = (cards: CaptionInput[]): string => sourceLine(cards.map((c) => c.source));

/** The photo credits of the cards whose photo is shown (a card with an illustrated portrait has none). */
const packCredits = (cards: CaptionInput[], max?: number) => [...new Set(cards.flatMap((c) => (c.photo ? [photoLine(c.photo, max)] : [])))];

/** Seed of a pack: the first card's seed. */
const packSeed = (cards: CaptionInput[]): string => seedOf(cards[0]);

/** "🚨 Galatasaray chases 3 stars": "stars" only when every card has a market value or fee of about EUR 50M or more, else "targets". */
function packHook(cards: CaptionInput[]): string {
  const to = cards[0].facts.to;
  const n = cards.length;
  const noun = cards.every((c) => isStar(c.money)) ? "stars" : "targets";
  const pool = [`🚨 ${to} chases ${n} ${noun}`, `🚨 ${to} is chasing ${n} ${noun}`, `🔥 ${to} has ${n} ${noun} on the list`, `👀 ${to} is eyeing ${n} ${noun}`];
  const fit = pool.filter((t) => [...t].length <= HOOK_MAX);
  const list = fit.length ? fit : [`🚨 ${clubShort(to)} chases ${n} ${noun}`];
  return list[pickIndex(packSeed(cards), "hook", list.length)];
}

/** "Which one lands first? 👇" and two other ways to ask. */
const packQuestion = (cards: CaptionInput[]): string => {
  const pool = ["Which one lands first? 👇", "Who signs first? 👇", "Which deal gets done first? 👇"];
  return pool[pickIndex(packSeed(cards), "question", pool.length)];
};

/** The hook, the body and the closing line of a pack: the editorial text of the first card, else the templates ("🚨 Galatasaray chases 3 stars", the pack question). */
function packText(cards: CaptionInput[]): { hook: string; body: string; ask: string } {
  const ed = cards[0].editorial;
  return ed ? { hook: `🚨 ${ed.headline}`, body: ed.body, ask: ed.engagement } : { hook: packHook(cards), body: "", ask: packQuestion(cards) };
}

/** One line per player: "Erling Haaland (Manchester City) · HOT 🟠 · Reported bid: €180M." */
const packLine = (c: CaptionInput): string => [`${c.fullName} (${c.facts.from})`, `${STAGE_NAME[c.facts.stage]} ${STAGE_EMOJI[c.facts.stage]}`, captionMoneyLine(c.money, c.facts.stage)].filter(Boolean).join(" · ");

/** Caption of a pack reel ("N CARDS INSIDE"): the hook names the buying club and the count, one line per player, the question, the follow line, the hashtags and the photo credits that apply. */
export function buildPackCaption(cards: CaptionInput[]): string {
  const { hook, body, ask } = packText(cards);
  const text = [hook, body, cards.map(packLine).join("\n"), [ask, FOLLOW].filter(Boolean).join("\n"), packHashtags(cards).join(" "), ...packCredits(cards), packSource(cards)].filter(Boolean).join("\n\n");
  if (text.length > CAPTION_MAX) throw new Error(`caption is ${text.length} chars (max ${CAPTION_MAX})`);
  return text;
}

/** Threads text of a pack, at most 500 chars: the money in the player lines gives way first, then the question and the hashtags. */
export function buildPackThreadsText(cards: CaptionInput[], max = THREADS_TEXT_MAX): string {
  const { hook, body, ask: closing } = packText(cards);
  const lines = cards.map(packLine).join("\n");
  const short = cards.map((c) => `${c.fullName} · ${STAGE_NAME[c.facts.stage]} ${STAGE_EMOJI[c.facts.stage]}`).join("\n");
  const tags = packHashtags(cards);
  const credits = [...packCredits(cards, 60), packSource(cards)].filter(Boolean).join("\n\n");
  const ask = [closing, FOLLOW].filter(Boolean).join("\n");
  const found = fits(
    [
      [hook, body, lines, ask, tags.join(" "), credits],
      [hook, body, short, ask, tags.join(" "), credits],
      [hook, body, short, FOLLOW, tags.slice(0, 3).join(" "), credits],
      [hook, short, FOLLOW, tags.slice(0, 3).join(" "), credits],
      [hook, short, FOLLOW, credits],
      [hook, short, FOLLOW],
    ],
    max,
  );
  return found ?? clip([hook, FOLLOW].join("\n\n"), packSource(cards), max);
}
