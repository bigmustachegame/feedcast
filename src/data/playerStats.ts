// Career facts for the transfer card, from free sources only: the English Wikipedia infobox ("Senior career", MediaWiki API,
// text under CC BY-SA) and Wikidata (CC0). Nothing is scraped from Transfermarkt or any other site whose terms forbid it.
// Assists are not shown: no free, legal source is assumed for them.

import { decodeEntities } from "../util/text.js";

const UA = process.env.WIKI_USER_AGENT || `SwapsFootballBot/1.0 (+https://github.com/${process.env.GITHUB_REPOSITORY || "OWNER/REPO"}; news card pipeline)`;

export interface CareerRow {
  years: string;
  club: string;
  apps: number | null;
  goals: number | null;
  /** Row is a loan spell ("→ Club (loan)"). */
  loan: boolean;
}

export interface CareerTotals {
  apps: number;
  goals: number;
  /** The rows that were summed, for the notes file. */
  rows: CareerRow[];
  /** Rows left out (and why), for the notes file. */
  skipped: { row: CareerRow; why: string }[];
}

/** Text of the first `{{Infobox football biography ...}}` template (brace-matched), or "". */
export function extractInfobox(wikitext: string): string {
  const start = wikitext.search(/\{\{\s*Infobox football biography/i);
  if (start < 0) return "";
  let depth = 0;
  for (let i = start; i < wikitext.length - 1; i++) {
    const two = wikitext.slice(i, i + 2);
    if (two === "{{") {
      depth++;
      i++;
    } else if (two === "}}") {
      depth--;
      i++;
      if (depth === 0) return wikitext.slice(start, i + 1);
    }
  }
  return "";
}

/** `| key = value` pairs at the top level of the template (pipes inside [[links]] and {{templates}} do not split). */
export function infoboxParams(infobox: string): Record<string, string> {
  const body = infobox.replace(/^\{\{[^|]*/, "").replace(/\}\}\s*$/, "");
  const params: Record<string, string> = {};
  let depth = 0;
  let cur = "";
  const flush = () => {
    const m = /^\s*([a-z0-9_ ]+?)\s*=\s*([\s\S]*)$/i.exec(cur);
    if (m) params[m[1].toLowerCase()] = m[2].trim();
    cur = "";
  };
  for (let i = 0; i < body.length; i++) {
    const two = body.slice(i, i + 2);
    if (two === "{{" || two === "[[") {
      depth++;
      cur += two;
      i++;
    } else if (two === "}}" || two === "]]") {
      depth--;
      cur += two;
      i++;
    } else if (body[i] === "|" && depth === 0) {
      flush();
    } else cur += body[i];
  }
  flush();
  return params;
}

/** Wikitext value -> plain text: refs, comments, templates and link markup removed. */
export function plainWikitext(v: string): string {
  return decodeEntities(
    v
      .replace(/<!--[\s\S]*?-->/g, "")
      .replace(/<ref[^>]*\/>/gi, "")
      .replace(/<ref[^>]*>[\s\S]*?<\/ref>/gi, "")
      .replace(/\{\{[^{}]*\}\}/g, "")
      .replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, "$1")
      .replace(/<[^>]+>/g, ""),
  )
    .replace(/\s+/g, " ")
    .trim();
}

const toNum = (v: string | undefined): number | null => {
  if (v === undefined) return null;
  const m = /^\d+/.exec(plainWikitext(v).replace(/[,\s]/g, ""));
  return m ? Number(m[0]) : null;
};

/** Senior career rows (years1/clubs1/caps1/goals1 ...), in order. */
export function parseSeniorCareer(wikitext: string): CareerRow[] {
  const p = infoboxParams(extractInfobox(wikitext));
  const rows: CareerRow[] = [];
  for (let i = 1; i <= 40; i++) {
    const clubRaw = p[`clubs${i}`];
    if (clubRaw === undefined) continue;
    const club = plainWikitext(clubRaw);
    rows.push({
      years: plainWikitext(p[`years${i}`] ?? ""),
      club: club.replace(/^→\s*/, "").trim(),
      apps: toNum(p[`caps${i}`]),
      goals: toNum(p[`goals${i}`]),
      loan: /^→/.test(club) || /\(loan\)/i.test(club),
    });
  }
  return rows;
}

const norm = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/\(loan\)/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

/**
 * Club totals of the senior rows. Rules (documented because infoboxes differ):
 *  - a row without appearances (blank, "?" or a dash) is skipped;
 *  - an exact duplicate (same club, years, apps and goals) is skipped once, so a loan listed twice is not counted twice;
 *  - a loan row IS counted: by the WikiProject Football convention it holds only the loan spell and the parent club's row
 *    holds only the spells at the parent club, so the two never overlap;
 *  - `throughClub`: rows after the last row of that club are ignored, i.e. "his career as it stood while he was at X".
 *    Used when a story describes a player who has not moved yet but the article already lists the new club.
 */
export function careerTotals(rows: CareerRow[], opts: { throughClub?: string } = {}): CareerTotals {
  let usable = rows;
  const skipped: CareerTotals["skipped"] = [];
  if (opts.throughClub) {
    const want = norm(opts.throughClub);
    let last = -1;
    rows.forEach((r, i) => {
      if (norm(r.club) === want) last = i;
    });
    if (last >= 0) {
      for (const r of rows.slice(last + 1)) skipped.push({ row: r, why: `after ${opts.throughClub}` });
      usable = rows.slice(0, last + 1);
    }
  }
  const seen = new Set<string>();
  const used: CareerRow[] = [];
  for (const r of usable) {
    if (r.apps === null) {
      skipped.push({ row: r, why: "no appearances listed" });
      continue;
    }
    const key = `${norm(r.club)}|${r.years}|${r.apps}|${r.goals}`;
    if (seen.has(key)) {
      skipped.push({ row: r, why: "duplicate row" });
      continue;
    }
    seen.add(key);
    used.push(r);
  }
  return { apps: used.reduce((n, r) => n + (r.apps ?? 0), 0), goals: used.reduce((n, r) => n + (r.goals ?? 0), 0), rows: used, skipped };
}

// --- network ------------------------------------------------------------------------------------------------------------

type Fetch = typeof fetch;

async function getJson(url: string, f: Fetch): Promise<any> {
  const res = await f(url, { headers: { "User-Agent": UA, "Api-User-Agent": UA }, signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`${new URL(url).host} HTTP ${res.status}`);
  return res.json();
}

export interface WikipediaPage {
  title: string;
  wikitext: string;
  revisionId: number;
  wikibaseItem?: string;
  /** Permanent link to the exact revision that was read. */
  permalink: string;
}

export async function fetchWikipediaPage(title: string, f: Fetch = fetch): Promise<WikipediaPage> {
  const qs = new URLSearchParams({ action: "query", format: "json", formatversion: "2", redirects: "1", prop: "revisions|pageprops", rvprop: "content|ids", rvslots: "main", ppprop: "wikibase_item", titles: title });
  const json = await getJson(`https://en.wikipedia.org/w/api.php?${qs}`, f);
  const page = json.query?.pages?.[0];
  const rev = page?.revisions?.[0];
  if (!page || page.missing || !rev) throw new Error(`Wikipedia page "${title}" not found`);
  return {
    title: page.title,
    wikitext: rev.slots.main.content,
    revisionId: rev.revid,
    wikibaseItem: page.pageprops?.wikibase_item,
    permalink: `https://en.wikipedia.org/w/index.php?title=${encodeURIComponent(String(page.title).replace(/ /g, "_"))}&oldid=${rev.revid}`,
  };
}

export interface WikidataFacts {
  id: string;
  birthDate?: string;
  nationality?: string;
  /** ISO 3166-1 alpha-2 of the nationality, lower case ("pt"), or "gb-eng" / "gb-sct" / "gb-wls" / "gb-nir" (flag-icons names). */
  countryCode?: string;
  position?: string;
  heightCm?: number;
}

const HOME_NATIONS: Record<string, string> = { england: "gb-eng", scotland: "gb-sct", wales: "gb-wls", "northern ireland": "gb-nir" };

/** Date of birth (P569), citizenship (P27) with its ISO code (P297), playing position (P413) and height (P2048) from Wikidata (CC0). */
export async function fetchWikidataFacts(id: string, f: Fetch = fetch): Promise<WikidataFacts> {
  const ent = (await getJson(`https://www.wikidata.org/w/api.php?action=wbgetentities&format=json&props=claims&ids=${id}`, f)).entities?.[id];
  const claims = ent?.claims ?? {};
  const first = (p: string) => (claims[p] as any[] | undefined)?.find((c) => c.rank !== "deprecated")?.mainsnak?.datavalue?.value;
  const birth: string | undefined = first("P569")?.time;
  const countryId: string | undefined = first("P27")?.id;
  const posId: string | undefined = first("P413")?.id;
  const refs = [countryId, posId].filter(Boolean) as string[];
  const labels: Record<string, string> = {};
  const codes: Record<string, string> = {};
  if (refs.length) {
    const l = (await getJson(`https://www.wikidata.org/w/api.php?action=wbgetentities&format=json&props=labels|claims&languages=en&ids=${refs.join("|")}`, f)).entities ?? {};
    for (const k of Object.keys(l)) {
      labels[k] = l[k]?.labels?.en?.value;
      const c = l[k]?.claims?.P297?.[0]?.mainsnak?.datavalue?.value;
      if (typeof c === "string") codes[k] = c.toLowerCase();
    }
  }
  const nationality = countryId ? labels[countryId] : undefined;
  const h = first("P2048");
  let heightCm: number | undefined;
  if (h?.amount) {
    const v = Math.abs(Number(h.amount));
    heightCm = String(h.unit ?? "").endsWith("Q11573") ? Math.round(v * 100) : String(h.unit ?? "").endsWith("Q174728") ? Math.round(v) : undefined;
  }
  return {
    id,
    birthDate: birth ? /^\+?(\d{4}-\d{2}-\d{2})/.exec(birth)?.[1] : undefined,
    nationality,
    countryCode: (nationality && HOME_NATIONS[nationality.toLowerCase()]) || (countryId ? codes[countryId] : undefined),
    position: posId ? labels[posId] : undefined,
    heightCm,
  };
}

export function ageOn(birthDate: string, today = new Date()): number {
  const [y, m, d] = birthDate.split("-").map(Number);
  let age = today.getUTCFullYear() - y;
  if (today.getUTCMonth() + 1 < m || (today.getUTCMonth() + 1 === m && today.getUTCDate() < d)) age--;
  return age;
}

export interface PlayerFacts {
  name: string;
  career: CareerTotals;
  allRows: CareerRow[];
  age?: number;
  birthDate?: string;
  nationality?: string;
  countryCode?: string;
  heightCm?: number;
  /** The club the player is at now per the Wikipedia infobox (`current_club`), e.g. "Galatasaray". */
  currentClub?: string;
  wikidataPosition?: string;
  source: { wikipedia: string; wikidata?: string; fetchedAt: string };
}

export async function fetchPlayerFacts(wikipediaTitle: string, opts: { throughClub?: string; today?: Date } = {}, f: Fetch = fetch): Promise<PlayerFacts> {
  const page = await fetchWikipediaPage(wikipediaTitle, f);
  const rows = parseSeniorCareer(page.wikitext);
  if (!rows.length) throw new Error(`no "Senior career" rows in the infobox of ${page.title}`);
  let wd: WikidataFacts | undefined;
  if (page.wikibaseItem) {
    try {
      wd = await fetchWikidataFacts(page.wikibaseItem, f);
    } catch {
      /* Wikidata is optional: the card then shows no age or nationality */
    }
  }
  const today = opts.today ?? new Date();
  return {
    name: page.title,
    career: careerTotals(rows, { throughClub: opts.throughClub }),
    allRows: rows,
    age: wd?.birthDate ? ageOn(wd.birthDate, today) : undefined,
    birthDate: wd?.birthDate,
    nationality: wd?.nationality,
    countryCode: wd?.countryCode,
    heightCm: wd?.heightCm,
    currentClub: plainWikitext(infoboxParams(extractInfobox(page.wikitext)).current_club ?? "") || undefined,
    wikidataPosition: wd?.position,
    source: { wikipedia: page.permalink, wikidata: wd ? `https://www.wikidata.org/wiki/${wd.id}` : undefined, fetchedAt: today.toISOString() },
  };
}
