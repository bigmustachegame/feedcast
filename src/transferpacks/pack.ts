// Pack grouping: when one run holds several rumours of the SAME buying club (Galatasaray linked with three players), they become one reel, one
// pack with "N CARDS INSIDE" and one card per player, and one caption that covers all of them. Otherwise a rumour is a single-card reel.

import { findClubs } from "../ingest/score.js";
import { fold } from "../util/text.js";
import type { Candidate } from "./types.js";

/** Cards in one pack (the reel has room for three). */
export const MAX_PACK_CARDS = 3;

/** Same buying club whatever the spelling ("Man Utd", "Manchester United"). */
export const buyerKey = (toClub: string): string => findClubs(toClub)[0] ?? fold(toClub).replace(/[^a-z0-9]+/g, "");

/**
 * The cards of the pack that `lead` opens: the lead first, then the best-scored other rumours of the same buying club, at most `max` in all. One card
 * per player (the same player linked twice to one club is one card). `rest` is in score order.
 */
export function packMates<T extends { c: Candidate }>(lead: T, rest: T[], max = MAX_PACK_CARDS): T[] {
  const club = buyerKey(lead.c.cls.toClub);
  // surname key: "Osimhen" and "Victor Osimhen" are one player (two items named him differently, the pack showed him twice)
  const who = (name: string) => fold(name).replace(/\(.*?\)/g, " ").split(/[^a-z0-9]+/).filter(Boolean).pop() ?? "";
  const players = new Set([who(lead.c.cls.player)]);
  const out = [lead];
  for (const r of rest) {
    if (out.length >= max) break;
    if (r === lead || buyerKey(r.c.cls.toClub) !== club || players.has(who(r.c.cls.player))) continue;
    players.add(who(r.c.cls.player));
    out.push(r);
  }
  return out;
}

/** The deal key of the pack: the same for one card and for a pack, so a single reel keeps its id. */
export const packKeys = (cards: { c: Candidate }[]): string => cards.map((x) => `${x.c.key}:${x.c.stage}`).join("|");
