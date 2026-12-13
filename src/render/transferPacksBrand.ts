// Brand of the @transferpacks page: black and gold, Bebas Neue + Figtree (same fonts as the news pages), text wordmark for now.
// Deliberately no lime: that is the @swapsfootball accent.

import type { Brand } from "./card.js";

export const TP = {
  black: "#0A0A0A",
  gold: "#D4AF37",
  goldLight: "#F5D77A",
  goldDeep: "#8C6D1F",
};

export const TRANSFERPACKS: Brand = {
  name: "Transfer Packs",
  handle: "@transferpacks",
  accent: TP.gold,
  background: TP.black,
  tagLabels: { transfer: "TRANSFER", official: "OFFICIAL", report: "REPORT", injury: "INJURY", match: "MATCH", news: "NEWS" },
};

/** What the voice says: the brand name as people say it ("Transfer Packs", two words). */
export const SPOKEN_NAME = "Transfer Packs";
