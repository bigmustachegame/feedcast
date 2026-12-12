// Cheap, deterministic fact check of the generated text against the source text.
// It cannot prove a card is true, but it catches the typical LLM inventions: new numbers and new names.

import { CLUBS, NATIONS } from "../data/lexicon.js";
import { findClubs } from "../ingest/score.js";
import { fold } from "../util/text.js";

const MONTHS_DAYS = "january february march april may june july august september october november december monday tuesday wednesday thursday friday saturday sunday";
// Words that may be capitalised without being in the source (leagues, generic starters, months).
const ALLOWED = new Set(
  (
    `${MONTHS_DAYS} premier league champions europa conference la liga serie bundesliga ligue uefa fifa world cup euro euros nations ` +
    `copa america africa afcon club cup super fa carabao instagram source photo official report injury transfer match news ` +
    `latest new full reported reports according confirmed confirms agree agrees agreed set close ruled out talks bid offer ` +
    `interest interested open opens sign signs signed join joins joined extend extends leave leaves the a an in on at for to of and`
  ).split(" "),
);
for (const n of NATIONS) ALLOWED.add(n);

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

/** Capitalised words, base form (possessive/suffix removed). Sentence-initial words are skipped unless `includeFirst`. */
export function capitalWords(text: string, includeFirst = false): string[] {
  const out: string[] = [];
  const re = /[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu;
  for (const m of text.matchAll(re)) {
    const w = m[0];
    if (!/^\p{Lu}/u.test(w) || w.length < 2) continue;
    const before = text.slice(0, m.index).replace(/[\s"'“”‘’(«-]+$/u, "");
    if (!includeFirst && (before === "" || /[.!?…:]$/.test(before))) continue; // sentence start
    out.push(w.split(/['’]/)[0]);
  }
  return out;
}

export type GroundText = string | { text: string; includeFirst?: boolean };

export function groundingIssues(texts: GroundText[], corpus: string): string[] {
  const { tokens, numbers } = corpusSets(corpus);
  for (const t of clubTokens(corpus)) tokens.add(t);
  const issues: string[] = [];
  for (const t of texts) {
    const text = typeof t === "string" ? t : t.text;
    const includeFirst = typeof t === "string" ? false : !!t.includeFirst;
    for (const m of text.matchAll(/\d+(?:[.,]\d+)?/g)) {
      if (!numbers.has(normNum(m[0]))) issues.push(`the number "${m[0]}" is not in the source`);
    }
    for (const w of capitalWords(text, includeFirst)) {
      const f = fold(w).replace(/[^a-z0-9]/g, "");
      if (f.length < 2 || ALLOWED.has(f) || tokens.has(f)) continue;
      const stemOk = f.length >= 5 && [...tokens].some((s) => (s.length >= 4 && f.startsWith(s)) || s.startsWith(f));
      if (!stemOk) issues.push(`the name "${w}" is not in the source`);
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
