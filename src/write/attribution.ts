import { cleanSource, isDomain, KNOWN_OUTLETS, outletKey } from "../ingest/source.js";
import type { Story } from "../types.js";

/** "according to Metro.co.uk", "reported by Sky Sports", "a BBC report": the outlet phrases of a summary. */
const PHRASES = [
  /\b(?:[Aa]ccording to|[Rr]eported by|[Rr]eports? from|[Cc]iting|[Vv]ia|[Pp]er|[Tt]old|as reported by)\s+((?:the\s+)?[A-Z0-9][\w.'’&-]*(?:\s+[A-Z0-9][\w.'’&-]*){0,3})/g,
  /\b(?:[Aa]n?|[Tt]he)\s+((?:The\s+)?[A-Z0-9][\w.'’&-]*(?:\s+[A-Z0-9][\w.'’&-]*){0,2})\s+(?:report|story|article)\b/g,
  /\b((?:The\s+)?[A-Z0-9][\w.'’&-]*(?:\s+[A-Z0-9][\w.'’&-]*){0,2})\s+(?:reports?|reported|reporting)\b/g,
];

const same = (a: string, b: string) => !!a && !!b && (a === b || (Math.min(a.length, b.length) >= 3 && (a.startsWith(b) || b.startsWith(a))));

/**
 * The outlet a summary credits must be the one the source line prints (the lead item's publisher), or the named reporter.
 * Only phrases that name an outlet are checked (a known outlet, a domain, or a publisher of this story), so "according to
 * the club" or "Arteta said" are not affected.
 */
export function attributionIssues(summary: string, story: Pick<Story, "lead" | "items" | "reporter">): string[] {
  const leadKey = outletKey(story.lead.source);
  const lead = cleanSource(story.lead.source);
  const known = new Set([...KNOWN_OUTLETS, ...story.items.map((i) => cleanSource(i.source))].map(outletKey));
  const out: string[] = [];
  for (const re of PHRASES) {
    for (const m of summary.matchAll(re)) {
      const name = m[1].replace(/[.'’&-]+$/, "").trim();
      const key = outletKey(name);
      if (!key || !(isDomain(name) || known.has(key) || [...known].some((k) => same(k, key)))) continue;
      if (same(key, leadKey) || (story.reporter && same(key, outletKey(story.reporter)))) continue;
      out.push(`the summary credits "${name}", but the source line says "${lead}": credit "${lead}"${story.reporter ? ` or ${story.reporter}` : ""}, or name no outlet`);
    }
  }
  return [...new Set(out)];
}
