// Where a post's news came from, as the line the caption ends with: "Source: @FabrizioRomano" for a reporter of the owner's list named in the item (feeds.ts
// REPORTERS, the X handle), else "Source: Sky Sports" for an approved outlet (feeds.ts OUTLETS, the display name), else the reporter whose query found it (see sourceOf). Neither = no known source:
// automatic posts skip the candidate (pipeline.ts REQUIRE_SOURCE) and a manual post without a `source` input has no Source line.
// The label is plain code output (a handle or a name from the lists, or what the operator typed): nothing here is written by a model.

import { fold } from "../util/text.js";
import { OUTLETS, REPORTERS, sourceTiersFromEnv, type Reporter, type SourceTiers } from "./feeds.js";
import type { Candidate, ItemSnapshot } from "./types.js";

/** Folded, "the" and the site suffix dropped, letters and digits only: "The Guardian" / "guardian.com" / "Guardian" -> "guardian". */
export function sourceKey(s: string): string {
  return fold(s)
    .replace(/^www\./, "")
    .replace(/^the\s+/, "")
    .replace(/\.(com|co\.uk|net|es|it|de|fr|pt|nl|be|org)$/, "")
    .replace(/[^a-z0-9]+/g, "");
}

const OUTLET_BY_KEY = new Map<string, string>();
for (const o of OUTLETS) for (const n of [o.name, ...(o.aliases ?? [])]) if (!OUTLET_BY_KEY.has(sourceKey(n))) OUTLET_BY_KEY.set(sourceKey(n), o.name);

/** Display name of the approved outlet a publisher name belongs to ("AS.com" -> "AS", "Sky Sports Football" -> "Sky Sports"), or undefined. Whole-name match only. */
export function outletFromName(publisher: string | undefined): string | undefined {
  const k = publisher ? sourceKey(publisher) : "";
  return k ? OUTLET_BY_KEY.get(k) : undefined;
}

/** The reporter of the list with this name (accents and case ignored). */
export function reporterByName(name: string | undefined): Reporter | undefined {
  const k = name ? fold(name) : "";
  return k ? REPORTERS.find((r) => fold(r.name) === k) : undefined;
}

/** "@FabrizioRomano" for a reporter of the list. */
export const handleOf = (r: Reporter): string => `@${r.handle}`;

/** The reporter is named in the headline or summary: his full name (accents and case ignored) or, from 5 letters, his capitalised surname ("Romano: ..."). */
export function namesReporter(r: Reporter, text: string): boolean {
  const f = fold(text).replace(/[^a-z0-9]+/g, " ");
  const full = fold(r.name).replace(/[^a-z0-9]+/g, " ");
  if (new RegExp(`\\b${full}\\b`).test(f)) return true;
  const sur = r.name.split(/\s+/).at(-1) ?? "";
  return sur.length >= 5 && new RegExp(`(^|[^\\p{L}])${sur}([^\\p{L}]|$)`, "u").test(text);
}

/**
 * The label of an item. Credit precedence:
 *   1. the reporter of the list when his name is in the title or summary ("@FabrizioRomano");
 *   2. else the approved outlet (the feed it was read from, else the publisher name): a reporter query also returns articles that only mention him in the
 *      body, and the outlet verifiably published the item;
 *   3. else, the publisher not being approved and the item coming from that reporter's query, the reporter;
 *   4. else undefined (no known source).
 */
export function sourceOf(item: Pick<ItemSnapshot, "reporter" | "outlet" | "source"> & { title?: string; summary?: string }, tiers: SourceTiers = sourceTiersFromEnv()): string | undefined {
  // TP_SOURCE_TIERS: a reporter of a tier not allowed (default: only tier 1) and an outlet while "outlets" is off give no source at all.
  const r = reporterByName(item.reporter);
  const allowed = (x: Reporter | undefined): x is Reporter => !!x && tiers.reporterTiers.has(x.tier);
  if (allowed(r) && namesReporter(r, `${item.title ?? ""} ${item.summary ?? ""}`)) return handleOf(r);
  const outlet = item.outlet ?? outletFromName(item.source);
  if (outlet && tiers.outlets) return outlet;
  return allowed(r) ? handleOf(r) : undefined;
}

/** The label of a candidate: fixed on it (manual post) or derived from its item. */
export const candidateSource = (c: Pick<Candidate, "source" | "item">): string | undefined => (c.source !== undefined ? c.source || undefined : sourceOf(c.item));

/**
 * What an operator typed as the source of a manual post, as a label: a reporter's name or handle becomes the handle ("Fabrizio Romano" -> "@FabrizioRomano"),
 * an approved outlet gets its display name ("skysports" -> "Sky Sports"), anything else is kept as typed ("Daily Mail"). Empty -> undefined (no Source line).
 * A leading "Source:" is dropped; one line, no hashtags, at most 60 characters.
 */
export function manualSource(typed: string | undefined): string | undefined {
  const t = (typed ?? "").replace(/^\s*source\s*:\s*/i, "").replace(/[\r\n#]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 60).trim();
  if (!t) return undefined;
  const handle = t.replace(/^@/, "");
  const r = reporterByName(t) ?? REPORTERS.find((x) => x.handle.toLowerCase() === handle.toLowerCase());
  if (r) return handleOf(r);
  return outletFromName(t) ?? t;
}

/** The last line of a caption: "Source: @FabrizioRomano". Several labels (a pack of cards from different sources) are listed once each. */
export function sourceLine(labels: (string | undefined)[]): string {
  const list = [...new Set(labels.filter((l): l is string => !!l))];
  return list.length ? `Source: ${list.join(", ")}` : "";
}
