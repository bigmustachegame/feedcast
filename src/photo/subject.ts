import { CLUBS, REPORTERS } from "../data/lexicon.js";
import { fold } from "../util/text.js";

const NOISE = new Set(
  (
    "the a an in on at for to of and with from by as after over into about is are was has have will could would new latest reported report reports " +
    "agree agrees agreed deal fee bid offer talks target targets set close open opens sign signs signed join joins joined move transfer official " +
    "confirm confirms confirmed injury injured ruled out update news sources source according exclusive interested interest contract extension " +
    "loan boss manager coach head sack sacked appoint appointed leave leaves leaving return returns says say claim claims want wants eye eyes " +
    "monitor monitoring race battle swap free agent medical million premier league champions europa conference cup final semi quarter group stage " +
    "first second third season club clubs football soccer man men women player players star striker winger midfielder defender goalkeeper keeper"
  ).split(" "),
);
const STOP = new Set(
  [
    ...CLUBS.flatMap((c) => [c.name, ...c.aliases]),
    ...REPORTERS,
    "Premier League", "La Liga", "Serie A", "Champions League", "Europa League", "Conference League", "World Cup", "Sky Sports", "The Athletic",
    "Manchester", "Real", "Bayern", "Atletico", "Inter", "Man",
  ].map(fold),
);

export const isNameWord = (w: string) => {
  const f = fold(w).replace(/[^a-z]/g, "");
  return f.length >= 2 && !NOISE.has(f) && !STOP.has(f);
};

/**
 * Two or three consecutive capitalised words that look like a person's name, e.g. "Mauro Icardi".
 * A guess for the mock writer: the photo lookup and the validator still verify it against the source.
 */
export function guessPerson(text: string): string | null {
  for (const run of text.matchAll(/\p{Lu}[\p{L}'’.-]*(?:\s+\p{Lu}[\p{L}'’.-]*)*/gu)) {
    const words = run[0].split(/\s+/).map((w) => w.split(/['’]/)[0]);
    for (let i = 0; i + 1 < words.length; i++) {
      const pair = words.slice(i, i + 2);
      const pairKey = fold(pair.join(" "));
      if (STOP.has(pairKey) || !pair.every(isNameWord)) continue;
      return pair.join(" ");
    }
  }
  return null;
}

/**
 * A surname-only subject ("Haaland") expanded to the full name the SOURCE writes in front of it ("Erling Haaland").
 * Returns null when the source never writes one, or writes two different ones (ambiguous): then no photo is looked up.
 */
export function expandName(person: string, corpus: string): string | null {
  const parts = person.trim().split(/\s+/);
  if (parts.length !== 1) return person.trim();
  const surname = parts[0].replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const found = new Set<string>();
  for (const m of corpus.matchAll(new RegExp(`(\\p{Lu}[\\p{L}'’-]+) (${surname})(?![\\p{L}])`, "gu"))) {
    if (isNameWord(m[1]) && fold(m[1]) !== fold(parts[0])) found.add(`${m[1]} ${m[2]}`);
  }
  return found.size === 1 ? [...found][0] : null;
}
