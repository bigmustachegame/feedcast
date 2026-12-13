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

type WdClaim = { rank?: string; mainsnak?: { datavalue?: { value?: unknown } } };

/** The claim Wikidata itself would show: preferred rank first, else the first normal one; deprecated values never. */
export function bestClaim(claims: WdClaim[] | undefined): WdClaim | undefined {
  const ok = (claims ?? []).filter((c) => c.rank !== "deprecated" && c.mainsnak?.datavalue?.value !== undefined);
  return ok.find((c) => c.rank === "preferred") ?? ok[0];
}

/** Wikidata height quantity -> cm (metre or centimetre units only; anything else is ignored). */
export function wikidataHeightCm(h: { amount?: string; unit?: string } | undefined): number | undefined {
  if (!h?.amount) return undefined;
  const v = Math.abs(Number(h.amount));
  const unit = String(h.unit ?? "");
  if (unit.endsWith("/Q11573")) return Math.round(v * 100);
  if (unit.endsWith("/Q174728")) return Math.round(v);
  return undefined;
}

const HOME_NATIONS: Record<string, string> = { england: "gb-eng", scotland: "gb-sct", wales: "gb-wls", "northern ireland": "gb-nir" };

/** Date of birth (P569), citizenship (P27) with its ISO code (P297), playing position (P413) and height (P2048) from Wikidata (CC0). */
export async function fetchWikidataFacts(id: string, f: Fetch = fetch): Promise<WikidataFacts> {
  const ent = (await getJson(`https://www.wikidata.org/w/api.php?action=wbgetentities&format=json&props=claims&ids=${id}`, f)).entities?.[id];
  const claims = ent?.claims ?? {};
  const first = (p: string) => bestClaim(claims[p] as WdClaim[] | undefined)?.mainsnak?.datavalue?.value as any;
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
  const heightCm = wikidataHeightCm(first("P2048"));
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

// --- age and height: Wikipedia infobox first, Wikidata as a check ---------------------------------------------------------

/** Ages and heights outside these ranges are data errors (a wrong year, a wrong unit), never shown. */
export const AGE_RANGE = [15, 45] as const;
export const HEIGHT_RANGE_CM = [150, 215] as const;
const inRange = (v: number | undefined, [lo, hi]: readonly [number, number]) => v !== undefined && Number.isFinite(v) && v >= lo && v <= hi;

/** `{{birth date and age|1999|3|7|df=y}}`, `{{bda|1999|03|07}}`, `{{Birth date|df=yes|1999|3|7}}` -> "1999-03-07". */
export function infoboxBirthDate(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const m = /\{\{\s*(?:birth[ _]date(?:[ _]and[ _]age)?|bda|dob)\s*\|([^{}]*)\}\}/i.exec(raw);
  if (!m) return undefined;
  const nums = m[1]
    .split("|")
    .map((x) => x.trim())
    .filter((x) => x && !x.includes("="))
    .map(Number);
  const [y, mo, d] = nums;
  if (!(y > 1900 && y < 2100) || !(mo >= 1 && mo <= 12) || !(d >= 1 && d <= 31)) return undefined;
  return `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** `{{height|m=1.91}}`, `{{height|cm=188}}`, `{{height|ft=6|in=2}}`, `{{convert|1.88|m|ftin}}`, `1.88 m`, `188 cm` -> cm. */
export function infoboxHeightCm(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const v = raw.replace(/<ref[^>]*\/>/gi, "").replace(/<ref[^>]*>[\s\S]*?<\/ref>/gi, "").replace(/<!--[\s\S]*?-->/g, "");
  const tpl = /\{\{\s*height\s*\|([^{}]*)\}\}/i.exec(v);
  if (tpl) {
    const kv: Record<string, number> = {};
    for (const part of tpl[1].split("|")) {
      const m = /^\s*(m|cm|ft|in)\s*=\s*([\d.]+)/i.exec(part);
      if (m) kv[m[1].toLowerCase()] = Number(m[2]);
    }
    if (kv.m) return Math.round(kv.m * 100);
    if (kv.cm) return Math.round(kv.cm);
    if (kv.ft) return Math.round((kv.ft * 12 + (kv.in ?? 0)) * 2.54);
    return undefined;
  }
  const conv = /\{\{\s*convert\s*\|\s*([\d.]+)\s*\|\s*(m|cm)\b/i.exec(v);
  if (conv) return Math.round(Number(conv[1]) * (conv[2].toLowerCase() === "m" ? 100 : 1));
  const plain = /([\d.]+)\s*(m|cm)\b/i.exec(plainWikitext(v));
  if (plain) return Math.round(Number(plain[1]) * (plain[2].toLowerCase() === "m" ? 100 : 1));
  return undefined;
}

export interface Reconciled {
  birthDate?: string;
  age?: number;
  heightCm?: number;
  /** What was compared and what won, for post.json and the log. */
  notes: string[];
}

/**
 * Age and height for the card. The Wikipedia infobox is what readers see and is closely watched, so it wins; Wikidata is the fallback
 * and the check. A value outside AGE_RANGE / HEIGHT_RANGE_CM is a data error and is dropped (the card then leaves that stat out rather
 * than print a wrong number).
 */
export function reconcileAgeHeight(wp: { birthDate?: string; heightCm?: number }, wd: { birthDate?: string; heightCm?: number }, today: Date): Reconciled {
  const notes: string[] = [];
  const age = (b?: string) => (b ? ageOn(b, today) : undefined);
  let birthDate: string | undefined;
  for (const [src, b] of [["wikipedia", wp.birthDate], ["wikidata", wd.birthDate]] as const) {
    if (!b) continue;
    if (!inRange(age(b), AGE_RANGE)) {
      notes.push(`birth date ${b} from ${src} gives age ${age(b)}: out of range, ignored`);
      continue;
    }
    birthDate ??= b;
  }
  if (wp.birthDate && wd.birthDate && wp.birthDate !== wd.birthDate) notes.push(`birth date differs: wikipedia ${wp.birthDate}, wikidata ${wd.birthDate}; using ${birthDate ?? "none"}`);
  let heightCm: number | undefined;
  for (const [src, h] of [["wikipedia", wp.heightCm], ["wikidata", wd.heightCm]] as const) {
    if (h === undefined) continue;
    if (!inRange(h, HEIGHT_RANGE_CM)) {
      notes.push(`height ${h} cm from ${src}: out of range, ignored`);
      continue;
    }
    heightCm ??= h;
  }
  if (wp.heightCm && wd.heightCm && Math.abs(wp.heightCm - wd.heightCm) > 2) notes.push(`height differs: wikipedia ${wp.heightCm} cm, wikidata ${wd.heightCm} cm; using ${heightCm ?? "none"}`);
  return { birthDate, age: age(birthDate), heightCm, notes };
}

/** Club league matches and goals are plausible: some matches, and not more goals than ~1.2 per match. */
export function plausibleCareer(t: { apps: number; goals: number }): boolean {
  return t.apps > 0 && t.apps <= 1500 && t.goals >= 0 && t.goals <= Math.ceil(t.apps * 1.2);
}

/** The stats row of the card, in order: matches and goals (club career, senior rows), age, height. A stat with no trustworthy value is left out. */
export function cardStats(f: Pick<PlayerFacts, "career" | "age" | "heightCm">): { value: number; label: string }[] {
  return [
    ...(plausibleCareer(f.career)
      ? [
          { value: f.career.apps, label: "MATCHES" },
          { value: f.career.goals, label: "GOALS" },
        ]
      : []),
    ...(inRange(f.age, AGE_RANGE) ? [{ value: f.age!, label: "AGE" }] : []),
    ...(inRange(f.heightCm, HEIGHT_RANGE_CM) ? [{ value: f.heightCm!, label: "CM" }] : []),
  ];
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
  /** How age and height were chosen (Wikipedia infobox vs Wikidata), for post.json. */
  checks: string[];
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
  const box = infoboxParams(extractInfobox(page.wikitext));
  const rec = reconcileAgeHeight({ birthDate: infoboxBirthDate(box.birth_date), heightCm: infoboxHeightCm(box.height) }, { birthDate: wd?.birthDate, heightCm: wd?.heightCm }, today);
  return {
    name: page.title,
    career: careerTotals(rows, { throughClub: opts.throughClub }),
    allRows: rows,
    age: rec.age,
    birthDate: rec.birthDate,
    nationality: wd?.nationality,
    countryCode: wd?.countryCode,
    heightCm: rec.heightCm,
    checks: rec.notes,
    currentClub: plainWikitext(box.current_club ?? "") || undefined,
    wikidataPosition: wd?.position,
    source: { wikipedia: page.permalink, wikidata: wd ? `https://www.wikidata.org/wiki/${wd.id}` : undefined, fetchedAt: today.toISOString() },
  };
}
