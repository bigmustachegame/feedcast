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
  // same player = same surname and, when both names have a first name, the same initial ("Osimhen" and "Victor Osimhen" are one card, "A Player" and "B Player" two)
  const toks = (name: string) => fold(name).replace(/\(.*?\)/g, " ").split(/[^a-z0-9]+/).filter(Boolean);
  const same = (a: string, b: string) => {
    const x = toks(a), y = toks(b);
    if (!x.length || !y.length || x[x.length - 1] !== y[y.length - 1]) return false;
    return x.length === 1 || y.length === 1 || x[0][0] === y[0][0];
  };
  const players = [lead.c.cls.player];
  const out = [lead];
  for (const r of rest) {
    if (out.length >= max) break;
    if (r === lead || buyerKey(r.c.cls.toClub) !== club || players.some((p) => same(p, r.c.cls.player))) continue;
    players.push(r.c.cls.player);
    out.push(r);
  }
  return out;
}

/** The deal key of the pack: the same for one card and for a pack, so a single reel keeps its id. */
export const packKeys = (cards: { c: Candidate }[]): string => cards.map((x) => `${x.c.key}:${x.c.stage}`).join("|");
