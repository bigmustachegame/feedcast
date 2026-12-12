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

const isNameWord = (w: string) => {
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
