// Photo choice for the transfer card. The card is a series, so the photo should show the player in the kit of the club he plays for NOW
// (never the national team). Candidates come from Wikimedia Commons (free licences only, via the shared helpers in photo/commons.ts) and
// are ranked in tiers; the first tier that has a usable photo wins and the tier is logged and stored in post.json:
//   1 club-category   file sits in a sub-category of the player's category that names the club ("<Player> with <Club>", "<Player> in <Club>")
//   2 club-mention    title, description or categories of the file mention the club
//   3 recent          the newest photo by EXIF date (else upload year), from RECENT_FROM_YEAR on
//   4 other           anything else that is not a national-team photo
//   5 national-team   category / title / description is about the national team: used only when nothing else exists
import { CLUBS, NATIONS } from "../data/lexicon.js";
import { findClubs } from "../ingest/score.js";
import { RECENT_FROM_YEAR, goodFraming, plausibleFootballPhoto, query, rankCandidate, toCandidate, type Candidate } from "../photo/commons.js";
import { fold } from "../util/text.js";

export type PhotoTier = "club-category" | "club-mention" | "recent" | "other" | "national-team";
export const TIER_NO: Record<PhotoTier, number> = { "club-category": 1, "club-mention": 2, recent: 3, other: 4, "national-team": 5 };

export interface TieredPhoto {
  cand: Candidate;
  tier: PhotoTier;
  tierNo: number;
  /** One line for the log: why this photo. */
  why: string;
  /** How many usable candidates were looked at, per tier. */
  counts: Record<PhotoTier, number>;
}

const CLUB_SUFFIX = new Set(["fc", "sk", "cf", "ac", "afc", "sc", "fk", "bk", "cd", "ud", "if", "as", "us", "ss", "rc"]);
const TOO_LOOSE = new Set(["borussia", "real", "union", "inter", "city", "united", "athletic", "sporting", "club", "olympique", "atletico"]);

/** Folded names the club is known by on Commons: the lexicon aliases plus the name without FC / SK style words. */
export function clubTerms(club: string): string[] {
  const out = new Set<string>();
  const words = fold(club).split(/[^a-z0-9]+/).filter((w) => w && !CLUB_SUFFIX.has(w));
  if (words.length) out.add(words.join(" "));
  const known = CLUBS.find((c) => c.id === findClubs(club)[0]);
  if (known) {
    for (const a of known.aliases) out.add(a);
    out.add(fold(known.name));
  }
  return [...out].filter((t) => t.length >= 4 && !TOO_LOOSE.has(t));
}

const reEsc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const hayOf = (c: Pick<Candidate, "title" | "description" | "categories">) => fold(`${c.title} ${c.description} ${c.categories.join(" ")}`);
const mentions = (hay: string, terms: string[]) => terms.some((t) => new RegExp(`\\b${reEsc(t)}`).test(hay));

const NATIONAL_RE = /\b(national (football |soccer )?(team|squad)|selecao|seleccion|nationalmannschaft|super eagles|three lions|les bleus|azzurri|la roja|oranje|nations league|world cup|fifa|uefa euro|euro 20\d\d|afcon|africa cup|copa america|olympic\w*|u-?(17|19|20|21|23)\b|qualif\w*|international (match|friendly))\b/;
const COUNTRIES = [...NATIONS, "ecuador", "nigeria", "ghana", "ivory coast", "algeria", "turkey", "turkiye", "scotland", "wales", "poland", "denmark", "sweden", "norway", "switzerland", "austria", "serbia", "colombia", "chile", "usa", "canada", "korea", "australia", "egypt", "cameroon", "tunisia"];

/** Photo of a national-team match or squad: the category, title or description says so, or two countries play each other. */
export function isNationalTeamPhoto(c: Pick<Candidate, "title" | "description" | "categories">, nationality?: string): boolean {
  if (NATIONAL_RE.test(hayOf(c))) return true;
  const nat = nationality ? fold(nationality) : "";
  const td = fold(`${c.title} ${c.description}`);
  if (nat && new RegExp(`\\b${reEsc(nat)}\\b.{0,24}\\b(v|vs|national|team|squad)\\b|\\b(v|vs)\\b.{0,24}\\b${reEsc(nat)}\\b`).test(td)) return true;
  // "Guinea v Nigeria, 8 January 2024" as a title or as a category: two countries in one phrase
  return [c.title, ...c.categories].some((phrase) => {
    const t = fold(phrase);
    return COUNTRIES.filter((n) => new RegExp(`\\b${reEsc(n)}\\b`).test(t)).length >= 2;
  });
}

interface Pool {
  cand: Candidate;
  viaClubCategory: boolean;
}

const CLOSE_UP = /cropped|portrait|headshot|close-?up/i;

/** Pure ranking: every candidate in the order to try them: by tier, then close-ups first, then newest (EXIF date, else upload year), then portrait quality. */
export function rankTiered(pool: Pool[], club: string, nationality?: string): TieredPhoto[] {
  const terms = clubTerms(club);
  const counts: Record<PhotoTier, number> = { "club-category": 0, "club-mention": 0, recent: 0, other: 0, "national-team": 0 };
  const tierOf = (p: Pool): PhotoTier => {
    if (p.viaClubCategory) return "club-category";
    if (isNationalTeamPhoto(p.cand, nationality)) return "national-team";
    if (mentions(hayOf(p.cand), terms)) return "club-mention";
    return (p.cand.year ?? 0) >= RECENT_FROM_YEAR ? "recent" : "other";
  };
  const items = pool.map((p) => ({ cand: p.cand, tier: tierOf(p) }));
  for (const i of items) counts[i.tier]++;
  const year = (c: Candidate) => c.year ?? 0;
  const close = (c: Candidate) => (CLOSE_UP.test(c.title) ? 1 : 0);
  const out: TieredPhoto[] = [];
  for (const tier of (Object.keys(TIER_NO) as PhotoTier[]).sort((a, b) => TIER_NO[a] - TIER_NO[b])) {
    const here = items.filter((i) => i.tier === tier).map((i) => i.cand);
    here.sort((a, b) => close(b) - close(a) || year(b) - year(a) || rankCandidate(b, terms) - rankCandidate(a, terms));
    for (const cand of here) {
      const why: Record<PhotoTier, string> = {
        "club-category": `file is in a Commons category naming ${club}`,
        "club-mention": `title, description or categories mention ${club}`,
        recent: `newest close-up (${cand.year ?? "?"}${cand.yearFromUpload ? ", upload year" : ""}); none names ${club}`,
        other: `no recent or club-specific photo, best remaining (${cand.year ?? "year unknown"})`,
        "national-team": "only national-team photos exist",
      };
      out.push({ cand, tier, tierNo: TIER_NO[tier], why: why[tier], counts });
    }
  }
  return out;
}

export function chooseTiered(pool: Pool[], club: string, nationality?: string): TieredPhoto | null {
  return rankTiered(pool, club, nationality)[0] ?? null;
}

const nameTokens = (name: string) => fold(name).split(/[^a-z0-9]+/).filter((t) => t.length > 1);

/** Looks the player up on Commons in the ways above and returns the best tiered photo (null: no free photo at all). */
export async function findTieredPhoto(name: string, club: string, nationality: string | undefined, f: typeof fetch = fetch): Promise<TieredPhoto | null> {
  return (await findTieredPhotos(name, club, nationality, f))[0] ?? null;
}

/** All usable photos in the order to try them (see rankTiered). */
export async function findTieredPhotos(name: string, club: string, nationality: string | undefined, f: typeof fetch = fetch): Promise<TieredPhoto[]> {
  const clean = name.trim().replace(/\s+/g, " ");
  const toks = nameTokens(clean);
  if (toks.length < 2) return [];
  const terms = clubTerms(club);
  const pool = new Map<string, Pool>();
  const add = (pages: Parameters<typeof toCandidate>[0][], viaClubCategory: boolean, search: boolean) => {
    for (const p of pages) {
      const c = toCandidate(p);
      if (!c || !goodFraming(c)) continue;
      if (search) {
        if (!plausibleFootballPhoto(c)) continue;
        const hay = fold(`${c.title} ${c.description}`);
        if (!toks.every((t) => hay.includes(t))) continue;
      }
      const old = pool.get(c.pageUrl);
      if (old) old.viaClubCategory ||= viaClubCategory;
      else pool.set(c.pageUrl, { cand: c, viaClubCategory });
    }
  };
  const tryQ = async (params: Record<string, string>) => {
    try {
      return await query(params, f);
    } catch {
      return [];
    }
  };
  // 1. the player's own category, and its sub-categories that name the club
  add(await tryQ({ generator: "categorymembers", gcmtitle: `Category:${clean}`, gcmtype: "file", gcmlimit: "100" }), false, false);
  const subs = await tryQ({ generator: "categorymembers", gcmtitle: `Category:${clean}`, gcmtype: "subcat", gcmlimit: "100", prop: "info" });
  // year categories often sit one level deeper, under "<name> by year" ("Vinícius Júnior by year" > "Vinícius Júnior in 2025")
  for (const byYear of subs.filter((s) => /\bby year$/i.test(s.title)).slice(0, 1)) subs.push(...(await tryQ({ generator: "categorymembers", gcmtitle: byYear.title, gcmtype: "subcat", gcmlimit: "100", prop: "info" })));
  const clubSubs = subs.map((s) => s.title).filter((t) => mentions(fold(t), terms));
  // year sub-categories ("Kevin De Bruyne in 2025") hold the newest photos: the 5 newest years join the pool, ranked by date like the rest
  const yearOf = (t: string) => Number(/\b(20(?:2[1-9]|3\d))\b/.exec(t)?.[1] ?? 0);
  const yearSubs = subs.map((s) => s.title).filter((t) => yearOf(t) > 0).sort((a, b) => yearOf(b) - yearOf(a));
  for (const t of [...new Set(yearSubs)].slice(0, 5)) add(await tryQ({ generator: "categorymembers", gcmtitle: t, gcmtype: "file", gcmlimit: "60" }), false, false);
  for (const c of terms.slice(0, 3)) for (const pat of ["with", "in", "at"]) clubSubs.push(`Category:${clean} ${pat} ${c.replace(/\b\w/g, (m) => m.toUpperCase())}`);
  for (const t of [...new Set(clubSubs)].slice(0, 12)) add(await tryQ({ generator: "categorymembers", gcmtitle: t, gcmtype: "file", gcmlimit: "60" }), true, false);
  // 2. file search naming the club, 3. file search by name only (the newest wins in the ranking)
  for (const term of terms.slice(0, 2)) add(await tryQ({ generator: "search", gsrsearch: `"${clean}" ${term} filetype:bitmap`, gsrnamespace: "6", gsrlimit: "40" }), false, true);
  add(await tryQ({ generator: "search", gsrsearch: `"${clean}" filetype:bitmap`, gsrnamespace: "6", gsrlimit: "40" }), false, true);
  // the face on the card must be this player's: a file whose title does not name him can be a group shot where the only visible face is
  // someone else's (a "Copa del Rey final" celebration showed Militão's face, Vinícius had his back to the camera). Such files are out.
  return rankTiered([...pool.values()].filter((p) => titleNamesPlayer(p.cand.title, clean)), club, nationality);
}

const SUFFIX = new Set(["junior", "jr", "filho", "neto", "sobrinho"]);

/** The file title names the player: his surname (last name token), or for one-name and compound names any name token of 4+ letters. */
export function titleNamesPlayer(title: string, name: string): boolean {
  const t = fold(title);
  // "Júnior", "Filho", "Neto" are suffixes shared by many players: they never count as the name on their own
  const toks = nameTokens(name).filter((x) => x.length >= 3 && !SUFFIX.has(x));
  if (!toks.length) return false;
  const last = toks[toks.length - 1];
  return new RegExp(`\\b${last}\\b`).test(t) || toks.some((x) => x.length >= 4 && new RegExp(`\\b${x}\\b`).test(t));
}
