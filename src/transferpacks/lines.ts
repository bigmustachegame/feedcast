// The one spoken line and the plain headline of a post. Generated from the classified fields only (stage, clubs, name, role), never from
// the reporter's wording, so nothing can be copied and nothing can be invented. The line differs by stage.

import type { DealStage } from "../render/dealStage.js";
import { fold } from "../util/text.js";

export interface DealFacts {
  stage: DealStage;
  /** Club the player is at now. */
  from: string;
  /** Club that wants him. */
  to: string;
  /** Name as people say it ("Rafa Leão"). */
  name: string;
  /** "winger", "striker", "goalkeeper"... from roleNoun(). */
  role: string;
  /** "superstar" | "star" | "" (rank.fameWord). */
  fame?: string;
  /** The words of the evidence quote, to tell a bid from talks. */
  quote?: string;
}

/** Possessive: "Galatasaray's", "Leeds'". */
export const possessive = (club: string): string => (/s$/i.test(club) ? `${club}'` : `${club}'s`);

/** bid = a bid, offer or proposal is mentioned; talks = advanced talks, personal terms, negotiations. */
export function hotKind(quote = ""): "bid" | "talks" {
  return /\b(bid|bids|offer|offers|offered|proposal|submit\w*|lodge\w*|teklif\w*)\b/.test(fold(quote)) ? "bid" : "talks";
}

const descriptor = (f: DealFacts): string => [f.fame, f.role].filter(Boolean).join(" ");

/** "Arsenal interested in Galatasaray's superstar winger, Rafa Leão." */
export function voiceLine(f: DealFacts): string {
  const d = descriptor(f);
  const owned = d ? `${possessive(f.from)} ${d}, ${f.name}` : `${possessive(f.from)} ${f.name}`;
  switch (f.stage) {
    case "cold":
      return `${possessive(f.to)} move for ${owned}${d ? "," : ""} is off.`;
    case "warm":
      return `${f.to} interested in ${owned}.`;
    case "hot":
      return hotKind(f.quote) === "bid" ? `${f.to} have made a bid for ${owned}.` : `${f.to} in advanced talks for ${owned}.`;
    case "sealed":
      return `${f.to} have agreed a deal with ${f.from} for ${d ? `${d}, ${f.name}` : f.name}.`;
    case "packed":
      return `${f.to} announce ${d ? `${d}, ${f.name}` : f.name}, from ${f.from}.`;
  }
}

/** Plain news-app headline: no fame word, no commas, no exclamation. */
export function headlineLine(f: DealFacts): string {
  const who = `${f.role} ${f.name}`.trim();
  switch (f.stage) {
    case "cold":
      return `${possessive(f.to)} move for ${f.from} ${who} is off`;
    case "warm":
      return `${f.to} interested in ${f.from} ${who}`;
    case "hot":
      return hotKind(f.quote) === "bid" ? `${f.to} have made a bid for ${f.from} ${who}` : `${f.to} in advanced talks for ${f.from} ${who}`;
    case "sealed":
      return `${f.to} have agreed a deal with ${f.from} for ${who}`;
    case "packed":
      return `${f.to} announce ${who} from ${f.from}`;
  }
}

/** Short label under the stage name in the caption. */
export const STAGE_BLURB: Record<DealStage, string> = {
  cold: "the move is off",
  warm: "interest reported",
  hot: "bid or advanced talks reported",
  sealed: "agreement reported",
  packed: "officially announced",
};
