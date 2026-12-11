import { CLUBS, REPORTERS } from "../data/lexicon.js";
import { fold } from "../util/text.js";

const NOISE = new Set("milyon euro detayi sportif faaliyetler yildiz futbolcu transfer teklif bombasi kulubu baskani karari son dakika flas iste resmen".split(" "));
const STOP = new Set(
  [
    ...CLUBS.flatMap((c) => [c.name, ...c.aliases]),
    ...REPORTERS,
    "Süper Lig", "Trendyol Süper Lig", "Premier Lig", "Premier League", "Teknik Direktör", "Şampiyonlar Ligi", "Champions League", "Europa League",
    "Ligi", "Kulüp Başkanı", "Başkan", "Trendyol", "Sky Sports", "The Athletic", "Here We Go", "Türkiye Kupası", "Avrupa Ligi", "Manchester", "Real", "Bayern",
  ].map(fold),
);

/** Capitalised word pairs that look like a person name, e.g. "Mauro Icardi". A guess: the photo lookup verifies it. */
export function guessPerson(text: string): string | null {
  for (const m of text.matchAll(/\b(\p{Lu}[\p{L}'’.-]+(?:\s\p{Lu}[\p{L}'’.-]+){1,2})/gu)) {
    const cand = m[1].split(/['’]/)[0].trim();
    const words = cand.split(/\s+/);
    if (words.length < 2 || STOP.has(fold(cand))) continue;
    if (words.some((w) => STOP.has(fold(w)) || NOISE.has(fold(w)))) continue;
    return cand;
  }
  return null;
}
