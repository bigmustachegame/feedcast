// Cheap, deterministic fact check of the generated Turkish text against the source text.
// It cannot prove a card is true, but it catches the typical LLM inventions: new numbers and new names.

import { CLUBS } from "../data/lexicon.js";
import { fold } from "../util/text.js";

const MONTHS_DAYS = "ocak subat mart nisan mayis haziran temmuz agustos eylul ekim kasim aralik pazartesi sali carsamba persembe cuma cumartesi pazar";
// Words that may be capitalised mid-sentence without being in the source.
const ALLOWED = new Set(
  (
    `${MONTHS_DAYS} super lig turkiye turk avrupa avrupali ingiltere premier kupa kupasi sampiyonlar uefa fifa tff pfdk instagram ` +
    `londra munih milano roma paris madrid torino napoli dortmund liverpool brezilya arjantin ispanya fransa almanya italya portekiz hollanda ` +
    `suudi arabistan istanbul ankara izmir kaynak foto transfer resmi son dakika here we go`
  ).split(" "),
);
for (const c of CLUBS) for (const t of fold(`${c.name} ${c.aliases.join(" ")}`).split(/[^a-z0-9]+/)) if (t.length > 1) ALLOWED.add(t);

const normNum = (s: string) => s.replace(",", ".");

function corpusSets(corpus: string) {
  const f = fold(corpus);
  const tokens = new Set<string>();
  for (const t of f.split(/[^a-z0-9]+/)) if (t) tokens.add(t);
  const numbers = new Set<string>();
  for (const m of f.matchAll(/\d+(?:[.,]\d+)?/g)) numbers.add(normNum(m[0]));
  return { tokens, numbers };
}

/** Capitalised words that are not the first word of a sentence, base form (suffix after apostrophe removed). */
export function midSentenceCapitals(text: string): string[] {
  const out: string[] = [];
  const re = /[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu;
  for (const m of text.matchAll(re)) {
    const w = m[0];
    if (!/^\p{Lu}/u.test(w) || w.length < 2) continue;
    const before = text.slice(0, m.index).replace(/[\s"'“”‘’(«-]+$/u, "");
    if (before === "" || /[.!?…:]$/.test(before)) continue; // sentence start
    out.push(w.split(/['’]/)[0]);
  }
  return out;
}

export function groundingIssues(texts: string[], corpus: string): string[] {
  const { tokens, numbers } = corpusSets(corpus);
  const issues: string[] = [];
  for (const text of texts) {
    for (const m of text.matchAll(/\d+(?:[.,]\d+)?/g)) {
      if (!numbers.has(normNum(m[0]))) issues.push(`the number "${m[0]}" is not in the source`);
    }
    for (const w of midSentenceCapitals(text)) {
      const t = fold(w).replace(/[^a-z0-9]/g, "");
      if (t.length < 2 || ALLOWED.has(t) || tokens.has(t)) continue;
      const stemOk = t.length >= 5 && [...tokens].some((s) => (s.length >= 4 && t.startsWith(s)) || (t.length >= 5 && s.startsWith(t)));
      if (!stemOk) issues.push(`the name "${w}" is not in the source`);
    }
  }
  return [...new Set(issues)];
}

const EN_WORDS = new Set("the and to of for with his has will says after from that this are was were their they have been".split(" "));

/** True when the text reads like English instead of Turkish. */
export function looksEnglish(text: string): boolean {
  const words = fold(text).split(/[^a-z']+/).filter(Boolean);
  if (words.length < 6) return false;
  return words.filter((w) => EN_WORDS.has(w)).length / words.length > 0.12;
}
