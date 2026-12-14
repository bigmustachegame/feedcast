// Where a post's news came from, as the line the caption ends with: "Source: @FabrizioRomano" for a reporter of the owner's list (feeds.ts
// REPORTERS, the X handle), else "Source: Sky Sports" for an approved outlet (feeds.ts OUTLETS, the display name). Neither = no known source:
// automatic posts skip the candidate (pipeline.ts REQUIRE_SOURCE) and a manual post without a `source` input has no Source line.
// The label is plain code output (a handle or a name from the lists, or what the operator typed): nothing here is written by a model.

import { fold } from "../util/text.js";
import { OUTLETS, REPORTERS, type Reporter } from "./feeds.js";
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

/** The label of an item: the reporter's handle, else the approved outlet (the feed it came from, else its publisher name). undefined = not a known source. */
export function sourceOf(item: Pick<ItemSnapshot, "reporter" | "outlet" | "source">): string | undefined {
  const r = reporterByName(item.reporter);
  if (r) return handleOf(r);
  return item.outlet ?? outletFromName(item.source);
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
