// Manual post: the workflow_dispatch inputs of tp-run.yml (player, from_club, to_club, fee_m, money_kind, stage, extra) become candidates directly,
// with no news discovery and no classifier. The stage and the amount are what the operator typed, so they skip the evidence rules; everything after
// that (Wikipedia facts, photo, FM face and logos, card, caption, publish) is the normal pipeline. The caption is built from the same fields as for
// a news post. The only source named is the optional `source` input (MANUAL_SOURCE; empty = no Source line): "Fabrizio Romano" / "@FabrizioRomano" become the handle,
// an approved outlet gets its display name, anything else ("Daily Mail") is printed as typed. Several players (up to 3) of the one buying club make a pack.

import { DEAL_STAGES, type DealStage } from "../render/dealStage.js";
import { sha } from "../util/text.js";
import { dealKey } from "./classify.js";
import { MANUAL_MONEY_KINDS, type DealMoney, type MoneyKind } from "./money.js";
import { MAX_PACK_CARDS } from "./pack.js";
import { manualSource } from "./source.js";
import type { Candidate } from "./types.js";

export interface ManualDeal {
  player: string;
  /** Club the player is at now; empty = the Wikipedia infobox decides. */
  fromClub?: string;
  toClub: string;
  stage: DealStage;
  money?: DealMoney;
  /** Source line label (see source.ts manualSource); absent = no Source line. Applies to every player of the run. */
  source?: string;
}

/** Stages an operator may set (a cold, "move is off" post is news, not something to type in). */
export const MANUAL_STAGES: DealStage[] = DEAL_STAGES.filter((s) => s !== "cold");
const MAX_MILLIONS = 500;

const clean = (s: string | undefined) => (s ?? "").replace(/\s+/g, " ").trim();

function parseStage(v: string | undefined, fallback: DealStage | undefined, what: string): DealStage {
  const s = clean(v).toLowerCase();
  if (!s && fallback) return fallback;
  if (!MANUAL_STAGES.includes(s as DealStage)) throw new Error(`${what}: stage must be one of ${MANUAL_STAGES.join(", ")}, got "${s}"`);
  return s as DealStage;
}

function parseMoney(fee: string | undefined, kind: string | undefined, fallbackKind: MoneyKind | undefined, what: string): { money?: DealMoney; kind?: MoneyKind } {
  const f = clean(fee).replace(",", ".");
  const k = clean(kind).toLowerCase();
  if (k && !MANUAL_MONEY_KINDS.includes(k as MoneyKind)) throw new Error(`${what}: money_kind must be one of ${MANUAL_MONEY_KINDS.join(", ")}, got "${k}"`);
  if (!f) return { kind: (k || fallbackKind) as MoneyKind | undefined };
  const millions = Number(f);
  if (!Number.isFinite(millions) || millions <= 0 || millions > MAX_MILLIONS) throw new Error(`${what}: fee_m must be a number of EUR millions between 0 and ${MAX_MILLIONS}, got "${f}"`);
  const kindUsed = ((k || fallbackKind || "fee") as MoneyKind);
  return { money: { [kindUsed]: { currency: "EUR", millions } }, kind: kindUsed };
}

/**
 * The manual deals of the run, or null when no player is set (the normal news run). `extra` lists more players of the same buying club:
 * `Name | From club | stage | fee_m | money_kind` separated by `;` or new lines; only the name is required, the rest default to the main inputs.
 * Throws a clear message for a wrong value (the run fails before anything is rendered).
 */
export function parseManual(env: NodeJS.ProcessEnv = process.env): ManualDeal[] | null {
  const player = clean(env.MANUAL_PLAYER);
  if (!player) return null;
  const toClub = clean(env.MANUAL_TO_CLUB);
  if (!toClub) throw new Error("manual post: to_club is required with player");
  const stage = parseStage(env.MANUAL_STAGE, "warm", "manual post");
  const main = parseMoney(env.MANUAL_FEE_M, env.MANUAL_MONEY_KIND, undefined, "manual post");
  const source = manualSource(env.MANUAL_SOURCE);
  const deals: ManualDeal[] = [{ player, fromClub: clean(env.MANUAL_FROM_CLUB) || undefined, toClub, stage, money: main.money, ...(source ? { source } : {}) }];
  for (const raw of (env.MANUAL_EXTRA ?? "").split(/[;\n]/)) {
    if (!clean(raw)) continue;
    const [name, from, st, fee, kind] = raw.split("|").map(clean);
    const what = `manual post extra "${name}"`;
    if (!name) throw new Error(`${what}: the player name is empty`);
    const m = parseMoney(fee, kind, main.kind, what);
    deals.push({ player: name, fromClub: from || undefined, toClub, stage: parseStage(st, stage, what), money: m.money, ...(source ? { source } : {}) });
  }
  if (deals.length > MAX_PACK_CARDS) throw new Error(`manual post: a pack holds ${MAX_PACK_CARDS} cards, got ${deals.length} players`);
  const seen = new Set<string>();
  for (const d of deals) {
    const k = d.player.toLowerCase();
    if (seen.has(k)) throw new Error(`manual post: ${d.player} is listed twice`);
    seen.add(k);
  }
  return deals;
}

/** Candidates for the pipeline. The "evidence" is a plain marker (internal, never printed); the word "bid" makes a HOT line read as a bid. */
export function manualCandidates(deals: ManualDeal[], now: Date): Candidate[] {
  return deals.map((d, i) => {
    const kind = d.money?.bid ? " bid" : "";
    const quote = `manual ${d.stage}${kind}`;
    return {
      key: dealKey(d.player, d.toClub),
      item: { id: `manual-${sha(`${d.player}:${d.toClub}:${now.toISOString()}`, 8)}`, feedId: "manual", title: `${d.player}: ${d.fromClub ?? "?"} to ${d.toClub}`, summary: "", link: "", source: "manual", publishedAt: now.toISOString(), trust: 10 },
      cls: { index: i, player: d.player, fromClub: d.fromClub ?? null, toClub: d.toClub, position: "MID", role: "", nationality: null, stage: d.stage, quote },
      stage: d.stage,
      money: d.money,
      // "" = typed nothing: no Source line, and the item (feed "manual") is never asked
      source: d.source ?? "",
      firstSeen: now.toISOString(),
    };
  });
}
