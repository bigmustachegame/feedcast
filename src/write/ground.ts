// Cheap, deterministic fact check of the generated text against the source text.
// It cannot prove a card is true, but it catches the typical LLM inventions: new numbers and new names.

import { CLUBS, NATIONS } from "../data/lexicon.js";
import { findClubs } from "../ingest/score.js";
import { fold } from "../util/text.js";

const MONTHS_DAYS = "january february march april may june july august september october november december monday tuesday wednesday thursday friday saturday sunday";
// Capitalised words that may appear without being in the source: competitions, months, demonyms. NOT names of people or clubs.
const ALLOWED = new Set(
  (
    `${MONTHS_DAYS} premier league champions europa conference la liga serie bundesliga ligue uefa fifa world cup euro euros nations ` +
    `copa america africa afcon cup super fa carabao instagram source photo ` +
    `english british spanish french german italian portuguese dutch belgian brazilian argentine argentinian croatian moroccan ` +
    `scottish welsh irish norwegian swedish danish turkish american mexican japanese`
  ).split(" "),
);
for (const n of NATIONS) ALLOWED.add(n);

/** Common English words that may start a sentence (or headline). Any other capitalised first word must be in the source. */
const INITIAL_OK = new Set(
  (
    "the a an according this that these those there it its he she they we his her their our after before with without as in on at for from by to of and but or " +
    "is are was were has have had will would could should can may might do does did how what why who when where which whether if now new latest full " +
    "report reports reported reportedly official officially confirmed confirms confirm agree agrees agreed set close ruled out talks bid bids offer offers " +
    "interest interested open opens sign signs signed join joins joined extend extends leave leaves leaving injury injured transfer deal fee contract " +
    "club clubs manager coach head striker midfielder defender goalkeeper winger forward player players team side squad no not one two three four five six " +
    "former young veteran teenage suspended banned fit ready free more another second first last next also still yet only just both all each every some any many most"
  ).split(" "),
);

/**
 * Capitalised words that are names (people, places, clubs), lower-cased: common English words, competitions and months
 * are left out. With `clubs: false` the clubs named in `text` are left out too, which leaves people (and places).
 */
export function namedWords(text: string, opts: { clubs: boolean }): string[] {
  const clubs = opts.clubs ? new Set<string>() : clubTokens(text);
  const out = capitalTokens(text)
    .map((t) => fold(t.word).replace(/[^a-z0-9]/g, ""))
    .filter((f) => f.length >= 2 && !ALLOWED.has(f) && !INITIAL_OK.has(f) && !clubs.has(f));
  return [...new Set(out)];
}

/** Name parts of every club the corpus mentions (so "Manchester City" is fine when the source says "Man City"). */
function clubTokens(corpus: string): Set<string> {
  const out = new Set<string>();
  for (const id of findClubs(corpus)) {
    const c = CLUBS.find((x) => x.id === id);
    if (c) for (const t of fold(`${c.name} ${c.aliases.join(" ")}`).split(/[^a-z0-9]+/)) if (t.length > 1) out.add(t);
  }
  return out;
}

const normNum = (s: string) => s.replace(",", ".");

function corpusSets(corpus: string) {
  const f = fold(corpus);
  const tokens = new Set<string>();
  for (const t of f.split(/[^a-z0-9]+/)) if (t) tokens.add(t);
  const numbers = new Set<string>();
  for (const m of f.matchAll(/\d+(?:[.,]\d+)?/g)) numbers.add(normNum(m[0]));
  return { tokens, numbers };
}

/**
 * Capitalised tokens of a text, in order, with whether each starts a sentence. Possessives and hyphenated names are split
 * ("Alexander-Arnold" gives two tokens, "Arsenal's" gives "Arsenal") so every name part is checked on its own.
 */
function capitalTokens(text: string): { word: string; initial: boolean }[] {
  const out: { word: string; initial: boolean }[] = [];
  const re = /[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu;
  for (const m of text.matchAll(re)) {
    const w = m[0];
    if (!/^\p{Lu}/u.test(w) || w.length < 2) continue;
    const before = text.slice(0, m.index).replace(/[\s"'“”‘’(«-]+$/u, "");
    const initial = before === "" || /[.!?…:]$/.test(before);
    for (const part of w.split(/['’]/)[0].split("-")) if (/^\p{Lu}/u.test(part) && part.length >= 2) out.push({ word: part, initial });
  }
  return out;
}

/** Capitalised words, base form. Sentence-initial words are skipped unless `includeFirst`. */
export function capitalWords(text: string, includeFirst = false): string[] {
  return capitalTokens(text)
    .filter((t) => includeFirst || !t.initial)
    .map((t) => t.word);
}

export type GroundText = string | { text: string; includeFirst?: boolean };

/**
 * Numbers and capitalised names that are not in the source. EVERY capitalised token is checked, the first word of a
 * sentence included, unless it is a common English word ("The", "According", ...). That is what catches an invented
 * "Gabriel" in front of a real "Jesus".
 */
export function groundingIssues(texts: GroundText[], corpus: string): string[] {
  const { tokens, numbers } = corpusSets(corpus);
  for (const t of clubTokens(corpus)) tokens.add(t);
  const issues: string[] = [];
  for (const t of texts) {
    const text = typeof t === "string" ? t : t.text;
    for (const m of text.matchAll(/\d+(?:[.,]\d+)?/g)) {
      if (!numbers.has(normNum(m[0]))) issues.push(`the number "${m[0]}" is not in the source`);
    }
    for (const { word, initial } of capitalTokens(text)) {
      const f = fold(word).replace(/[^a-z0-9]/g, "");
      if (f.length < 2 || ALLOWED.has(f) || tokens.has(f)) continue;
      if (initial && INITIAL_OK.has(f)) continue;
      // Plural and possessive forms of a source word are fine ("Gunners" is not: it is not in the source).
      if ([...tokens].some((s) => s.length >= 3 && (f === `${s}s` || s === `${f}s`))) continue;
      issues.push(`the name "${word}" is not in the source`);
    }
  }
  return [...new Set(issues)];
}

/** Proper names (capitalised words found in the source, not generic starters) present in `text`. */
export function properNames(text: string, corpus: string): string[] {
  const { tokens } = corpusSets(corpus);
  for (const t of clubTokens(corpus)) tokens.add(t);
  const generic = new Set(["official", "report", "injury", "transfer", "match", "news", "latest", "new", "full", "the", "a", "an", "why", "how", "what", "when", "who", "will", "could", "is", "are", "after", "before"]);
  return capitalWords(text, true).filter((w) => {
    const f = fold(w).replace(/[^a-z0-9]/g, "");
    return f.length >= 3 && !generic.has(f) && !MONTHS_DAYS.split(" ").includes(f) && tokens.has(f);
  });
}
