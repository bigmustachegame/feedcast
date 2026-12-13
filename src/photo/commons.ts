// Wikimedia Commons photo lookup. Only files under a free license are eligible:
// CC BY, CC BY-SA, CC0 and public domain. NC/ND, GFDL-only, "fair use" and unknown licenses are rejected.
// Only people are looked up: stadium photos on Commons proved unreliable (construction shots, shop interiors), so stories without a
// photographable person get a typographic card in the club colors instead.
// We record author + license and print "Photo: <author> (<license>)" in the caption and on the card.

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import sharp from "sharp";
import { photoLicenses, type LicenseKind } from "../config.js";
import { REPORTERS } from "../data/lexicon.js";
import type { PhotoCredit } from "../types.js";
import { fold, stripHtml } from "../util/text.js";

const API = "https://commons.wikimedia.org/w/api.php";
const UA = process.env.WIKI_USER_AGENT || `SwapsFootballBot/1.0 (+https://github.com/${process.env.GITHUB_REPOSITORY || "OWNER/REPO"}; news card pipeline)`;

export interface Candidate {
  title: string;
  pageUrl: string;
  thumbUrl: string;
  width: number;
  height: number;
  author: string;
  license: string;
  licenseUrl?: string;
  date?: string;
  description: string;
  score: number;
  /** Year the photo was taken (Commons DateTimeOriginal, else a year in the file name, else the upload year). */
  year?: number;
  /** True when `year` is only the upload year (the photo can be older). */
  yearFromUpload?: boolean;
  categories: string[];
}

const ALLOWED_LICENSE = /^(CC[- ]BY(-SA)?[- ]\d(\.\d)?(\s[a-z]{2,3})?|CC[- ]?0([- ]1\.0)?|Public domain|PD-(?!.*logo).*)$/i;
const BAD_LICENSE = /\b(NC|ND|fair use|GFDL|non-?commercial|no[- ]derivs?)\b/i;
const BAD_TITLE = /\b(logo|crest|badge|escudo|emblem|flag|bandera|kit|jersey|shirt|signature|autograph|poster|banner|coat of arms|stamp|caricature|cartoon|drawing|illustration|wallpaper|statue|graffiti|mural|ticket|map|fan ?art|portret|painting|schilderij|engraving|etching|lithograph|woodcut|print|oil on|museum|rijksmuseum|admiral|statue|bust|monument|memorial)\b/i;

export function licenseKind(shortName: string | undefined): LicenseKind | null {
  const s = (shortName ?? "").trim();
  if (!s || !ALLOWED_LICENSE.test(s) || BAD_LICENSE.test(s)) return null;
  if (/^CC[- ]?0/i.test(s)) return "CC0";
  if (/^CC[- ]BY-SA/i.test(s)) return "CC-BY-SA";
  if (/^CC[- ]BY/i.test(s)) return "CC-BY";
  return "PD";
}

/** A licence is usable when it is on the allowlist AND enabled by PHOTO_LICENSES (default: all four). */
export function licenseOk(shortName: string | undefined, allowed: Set<LicenseKind> = photoLicenses()): boolean {
  const k = licenseKind(shortName);
  return !!k && allowed.has(k);
}

/** Cleans the Commons "Artist" HTML into a plain credit name. */
export function cleanAuthor(html: string | undefined): string {
  let a = stripHtml(html ?? "")
    .replace(/\buser:\s*/i, "")
    .replace(/\s*\(\s*(talk|page).*$/i, "")
    .replace(/\s+/g, " ")
    .trim();
  if (a.length > 60) a = a.slice(0, 60).replace(/\s+\S*$/, "");
  return /^(unknown|anonymous|n\/?a|not specified|see below|\?)/i.test(a) ? "" : a;
}

interface Page {
  title: string;
  categories?: { title: string }[];
  imageinfo?: {
    timestamp?: string;
    url: string;
    thumburl?: string;
    descriptionurl: string;
    width: number;
    height: number;
    mime: string;
    extmetadata?: Record<string, { value: string }>;
  }[];
}

export function toCandidate(p: Page): Candidate | null {
  const ii = p.imageinfo?.[0];
  if (!ii) return null;
  if (!/^image\/(jpeg|png)$/.test(ii.mime)) return null;
  if (BAD_TITLE.test(p.title)) return null;
  const m = ii.extmetadata ?? {};
  const license = (m.LicenseShortName?.value ?? "").trim();
  if (!licenseOk(license)) return null;
  const isPd = /^(Public domain|PD-|CC0|CC-0)/i.test(license);
  const author = cleanAuthor(m.Artist?.value);
  // CC BY / BY-SA need attribution, so a named author is mandatory. PD and CC0 may fall back to "Wikimedia Commons".
  if (!author && !isPd) return null;
  if (m.Copyrighted?.value === "True" && isPd && !/CC0/i.test(license)) return null;
  if (ii.width < 1000 || ii.height < 700) return null;
  const description = stripHtml(m.ImageDescription?.value ?? "") + " " + stripHtml(m.ObjectName?.value ?? "");
  const dateText = m.DateTimeOriginal?.value ? stripHtml(m.DateTimeOriginal.value) : undefined;
  const taken = /\b(19\d\d|20\d\d)\b/.exec(dateText ?? "") ?? /\b(20[0-3]\d)\b/.exec(p.title);
  const uploaded = /^(\d{4})/.exec(ii.timestamp ?? "");
  return {
    year: taken ? Number(taken[1]) : uploaded ? Number(uploaded[1]) : undefined,
    yearFromUpload: !taken && !!uploaded,
    categories: (p.categories ?? []).map((c) => c.title.replace(/^Category:/, "")),
    title: p.title.replace(/^File:/, ""),
    pageUrl: ii.descriptionurl,
    thumbUrl: ii.thumburl ?? ii.url,
    width: ii.width,
    height: ii.height,
    author: author || "Wikimedia Commons",
    license,
    licenseUrl: m.LicenseUrl?.value,
    date: m.DateTimeOriginal?.value ? stripHtml(m.DateTimeOriginal.value) : undefined,
    description,
    score: 0,
  };
}

/** Photos from this year on look current. Older ones are used only when nothing newer is suitable. */
export const RECENT_FROM_YEAR = 2021;

function yearOf(c: Candidate): number {
  return c.year ?? 2012;
}

const clubMentioned = (c: Pick<Candidate, "title" | "description" | "categories">, clubTerms: string[]): boolean => {
  const hay = fold(`${c.title} ${c.description} ${c.categories.join(" ")}`);
  return clubTerms.some((t) => t.length >= 3 && hay.includes(t));
};

/** Higher is better. Portraits and recent photos win, wide group shots lose. */
export function rankCandidate(c: Candidate, clubTerms: string[] = []): number {
  const ratio = c.height / c.width;
  let s = Math.min(c.width, 3000) / 400;
  s += ratio >= 0.95 ? 8 : ratio >= 0.7 ? 5 : ratio >= 0.55 ? 1 : -6;
  // Newer is better, strongly: the user wants current-looking photos (current kit).
  s += Math.max(-8, Math.min(14, (yearOf(c) - 2016) * 1.5));
  if (clubMentioned(c, clubTerms)) s += 8; // file name, description or categories name the player's current club
  if (/cropped|portrait/i.test(c.title)) s += 4;
  if (/\b(vs|v)\b|\bmatch\b|\bteam\b|\band\b|\bwith\b|\bsquad\b|\btrio\b|\bduo\b|\bgroup\b|\bcelebrat\w*/i.test(c.title)) s -= 6;
  return s;
}

const FOOTBALL_CONTEXT = /\b(football|footballer|soccer|fc|cf|club|match|cup|league|uefa|fifa|stadium|training|national team|world cup|euro|friendly|champions|usmnt|international|premier|bundesliga|la liga|serie a|ligue)\b/i;

/**
 * Name-search results are fuzzy ("De Winter" finds an 1800s admiral and a Dutch novelist). A photo of a footballer is recent AND
 * its title or description says football: reject a known year before 2000, and always demand football words.
 */
export function plausibleFootballPhoto(c: Pick<Candidate, "title" | "description" | "date">): boolean {
  const y = /\b(19\d\d|20\d\d)\b/.exec(c.date ?? "") ?? /\b(19\d\d|20\d\d)\b/.exec(c.title);
  if (y && Number(y[1]) < 2000) return false;
  return FOOTBALL_CONTEXT.test(`${c.title} ${c.description}`);
}

/**
 * A news card crops the photo to a wide band behind a big headline, so a distant action shot leaves the player as a speck.
 * Accept only portrait-oriented files or ones a Commons editor cropped to the person ("(cropped)", "portrait").
 * Full-body verticals (taller than 1.65:1) are out too: the crop is taken from the top and would hit empty background.
 */
export function goodFraming(c: Pick<Candidate, "title" | "width" | "height">): boolean {
  const ratio = c.height / c.width;
  return ratio <= 1.65 && (/cropped|portrait|headshot/i.test(c.title) || ratio >= 0.9);
}

type Fetch = typeof fetch;

export async function query(params: Record<string, string>, f: Fetch): Promise<Page[]> {
  const qs = new URLSearchParams({
    action: "query",
    format: "json",
    formatversion: "2",
    prop: "imageinfo|categories",
    cllimit: "max",
    iiprop: "url|size|mime|extmetadata|timestamp",
    iiurlwidth: "1600",
    iiextmetadatafilter: "LicenseShortName|LicenseUrl|Artist|ImageDescription|ObjectName|DateTimeOriginal|Copyrighted",
    ...params,
  });
  const res = await f(`${API}?${qs}`, { headers: { "User-Agent": UA, "Api-User-Agent": UA }, signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`Commons API HTTP ${res.status}`);
  const json: any = await res.json();
  return (json.query?.pages ?? []) as Page[];
}

const nameTokens = (name: string) => fold(name).split(/[^a-z0-9]+/).filter((t) => t.length > 1);

/** Person photo: the person's own Commons category first (precise), then a text search that must name them. */
export async function findPersonPhoto(name: string, f: Fetch = fetch, opts: { categoryOnly?: boolean; clubTerms?: string[] } = {}): Promise<Candidate | null> {
  const clean = name.trim().replace(/\s+/g, " ");
  const toks = nameTokens(clean);
  if (toks.length < 2) return null; // surname only is too ambiguous to label a photo
  if (REPORTERS.some((r) => fold(r) === fold(clean))) return null;
  const club = opts.clubTerms ?? [];

  let cands: Candidate[] = [];
  try {
    const pages = await query({ generator: "categorymembers", gcmtitle: `Category:${clean}`, gcmtype: "file", gcmlimit: "60" }, f);
    cands = pages.map(toCandidate).filter((c): c is Candidate => !!c && goodFraming(c));
  } catch {
    /* fall through to search */
  }
  // The person's category often holds only older photos: when nothing recent is in it, search too and merge.
  const hasRecent = () => cands.some((c) => (c.year ?? 0) >= RECENT_FROM_YEAR && !c.yearFromUpload);
  if (!hasRecent() && !opts.categoryOnly) {
    const pages = await query({ generator: "search", gsrsearch: `"${clean}" filetype:bitmap`, gsrnamespace: "6", gsrlimit: "40" }, f);
    const found = pages
      .map(toCandidate)
      .filter((c): c is Candidate => !!c && goodFraming(c) && plausibleFootballPhoto(c))
      // Search is fuzzy: the file name or description must contain every name part.
      .filter((c) => {
        const hay = fold(`${c.title} ${c.description}`);
        return toks.every((t) => hay.includes(t));
      });
    for (const c of found) if (!cands.some((x) => x.pageUrl === c.pageUrl)) cands.push(c);
  }
  // Recent photos win outright; old ones (before RECENT_FROM_YEAR) are used only when nothing newer is suitable.
  const recent = cands.filter((c) => (c.year ?? 0) >= RECENT_FROM_YEAR);
  if (recent.length) cands = recent;
  for (const c of cands) c.score = rankCandidate(c, club);
  return cands.sort((a, b) => b.score - a.score)[0] ?? null;
}

/**
 * "Photo: Author (CC BY-SA 4.0)". Empty when PHOTO_LICENSES allows no licence that needs attribution
 * (only CC0 / PD), because then no credit is owed and the line is left out.
 */
export function creditLine(c: Pick<Candidate, "author" | "license">, allowed: Set<LicenseKind> = photoLicenses()): string {
  if (!allowed.has("CC-BY") && !allowed.has("CC-BY-SA")) return "";
  return `Photo: ${c.author} (${c.license})`;
}

/** Downloads the chosen photo (1600px thumbnail) and verifies it decodes. */
export async function downloadPhoto(c: Candidate, dest: string, subject: string, f: Fetch = fetch): Promise<PhotoCredit> {
  const res = await f(c.thumbUrl, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`photo download HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  const meta = await sharp(buf).metadata();
  if (!meta.width || meta.width < 800) throw new Error("downloaded photo too small");
  mkdirSync(dirname(dest), { recursive: true });
  writeFileSync(dest, buf);
  return { pageUrl: c.pageUrl, localPath: dest, author: c.author, license: c.license, licenseUrl: c.licenseUrl, creditLine: creditLine(c), subject };
}
