// Turns a candidate into everything the card needs, from free sources only (Wikipedia, Wikidata, Wikimedia Commons, flag-icons). Any
// missing piece skips the candidate: no photo of the player, no post. The club the player is at NOW comes from the Wikipedia infobox and
// overrides the model's "from" club when they differ (unless the infobox already shows the buying club: then the move is in the article
// and the item's own "from" club is used).

import { resolve } from "node:path";
import sharp from "sharp";
import { REPO_ROOT } from "../config.js";
import { fetchPlayerFacts, extractInfobox, fetchWikipediaPage, infoboxParams, plainWikitext, type PlayerFacts } from "../data/playerStats.js";
import { downloadPhoto } from "../photo/commons.js";
import type { Logger } from "../publish/http.js";
import { fetchCrest, type Crest } from "../render/clubCrest.js";
import { ensureCutout } from "../render/cutout.js";
import { reachesNameBand, type CutoutFace } from "../render/transferCardLayers.js";
import { STYLED_ZOOM, cutoutStyleFromEnv, styleCutout, type CutoutStyle } from "../render/cutoutStyle.js";
import { STAGE_THEMES } from "../render/dealStage.js";
import { clubColors, type ClubColors } from "./clubColors.js";
import { findTieredPhotos, type PhotoTier, type TieredPhoto } from "./photo.js";
import { detectFace } from "../render/face.js";
import { findClubs } from "../ingest/score.js";
import type { PhotoCredit } from "../types.js";
import { fold } from "../util/text.js";
import { canonicalClub, roleNoun } from "./classify.js";
import type { Candidate, Position } from "./types.js";

const UA = process.env.WIKI_USER_AGENT || `TransferPacksBot/1.0 (+https://github.com/${process.env.GITHUB_REPOSITORY || "OWNER/REPO"}; transfer card pipeline)`;

/** A candidate that can never work (not a footballer, no free photo): recorded as failed, not retried. */
export class SkipDefinitive extends Error {}

async function getJson(url: string): Promise<any> {
  const res = await fetch(url, { headers: { "User-Agent": UA, "Api-User-Agent": UA }, signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`${new URL(url).host} HTTP ${res.status}`);
  return res.json();
}

const stripDisambig = (title: string) => title.replace(/\s*\(.*?\)\s*$/, "").trim();

/** Same player? Last names equal and the first names agree (one starts with the other: "Rafa" / "Rafael"), or a single name. */
export function sameName(modelName: string, title: string): boolean {
  const a = fold(modelName).split(/[^a-z0-9]+/).filter(Boolean);
  const b = fold(stripDisambig(title)).split(/[^a-z0-9]+/).filter(Boolean);
  if (!a.length || !b.length) return false;
  if (a.length === 1 || b.length === 1) return a[a.length - 1] === b[b.length - 1] || a.join("") === b.join("");
  if (a[a.length - 1] !== b[b.length - 1]) return false;
  return a[0].startsWith(b[0]) || b[0].startsWith(a[0]) || a[0][0] === b[0][0] && (a[0].length <= 2 || b[0].length <= 2);
}

/** TP_MAX_AGE: a player at or over this age gets no card (default 35). Invalid or blank = the default. */
export const maxAgeFromEnv = (env: NodeJS.ProcessEnv = process.env): number => {
  const n = Number(env.TP_MAX_AGE?.trim());
  return env.TP_MAX_AGE?.trim() && Number.isFinite(n) && n > 0 ? n : 35;
};

/** Age rule: an unknown age is allowed; age >= max is over the cap. */
export const overMaxAge = (age: number | undefined, max: number): boolean => age !== undefined && age >= max;

export interface PlayerPage {
  title: string;
  /** Wikipedia infobox `position`, plain text. */
  infoPosition?: string;
}

/** The English Wikipedia article of the footballer: a search hit whose name matches and that has a football infobox. null when none. */
export async function findPlayerPage(name: string): Promise<PlayerPage | null> {
  const qs = new URLSearchParams({ action: "query", format: "json", formatversion: "2", list: "search", srsearch: `${name} footballer`, srlimit: "5" });
  const hits: { title: string }[] = (await getJson(`https://en.wikipedia.org/w/api.php?${qs}`)).query?.search ?? [];
  for (const h of hits.filter((x) => sameName(name, x.title)).slice(0, 3)) {
    try {
      const page = await fetchWikipediaPage(h.title);
      const box = extractInfobox(page.wikitext);
      if (!box) continue;
      const params = infoboxParams(box);
      // coaches use the same infobox: a footballer has a senior career and no "managerclubs"-only article
      if (!/clubs1\s*=/i.test(box) && !params.clubs1) continue;
      return { title: page.title, infoPosition: plainWikitext(params.position ?? "") || undefined };
    } catch {
      /* next hit */
    }
  }
  return null;
}

/** Average daily English Wikipedia views of the article over the last 30 days. 0 when unknown. */
export async function averageViews(title: string, now = new Date()): Promise<number> {
  const d = (t: Date) => t.toISOString().slice(0, 10).replace(/-/g, "");
  const end = new Date(now.getTime() - 86_400_000);
  const start = new Date(end.getTime() - 29 * 86_400_000);
  try {
    const json = await getJson(`https://wikimedia.org/api/rest_v1/metrics/pageviews/per-article/en.wikipedia/all-access/user/${encodeURIComponent(title.replace(/ /g, "_"))}/daily/${d(start)}/${d(end)}`);
    const views: number[] = (json.items ?? []).map((i: { views: number }) => i.views);
    return views.length ? views.reduce((a, b) => a + b, 0) / views.length : 0;
  } catch {
    return 0;
  }
}

/** GK / DEF / MID / FWD from free text ("Right winger", "Centre-back"): the earliest position word wins. */
export function positionGroup(text: string | undefined): Position | null {
  if (!text) return null;
  const t = fold(text);
  const found = (
    [
      ["GK", /goalkeeper|keeper/],
      ["DEF", /back|defender|sweeper|libero/],
      ["MID", /midfield/],
      ["FWD", /forward|winger|striker|attacker/],
    ] as [Position, RegExp][]
  )
    .map(([g, re]) => ({ g, at: t.search(re) }))
    .filter((x) => x.at >= 0)
    .sort((a, b) => a.at - b.at)[0];
  return found?.g ?? null;
}

export interface ResolvedDeal {
  /** Card name: the Wikipedia article title without the disambiguation. */
  fullName: string;
  /** Name as the item says it, for the voice and the caption. */
  spokenName: string;
  from: string;
  to: string;
  position: Position;
  role: string;
  facts: PlayerFacts;
  photo: PhotoCredit;
  /** Which tier of the photo search found the photo (club-category, club-mention, recent, other, national-team) and why. */
  photoTier: { tier: PhotoTier; no: number; why: string; counts: Record<PhotoTier, number>; year?: number; file: string };
  /** The cutout the card uses: the plain one or the styled one (TP_CUTOUT_STYLE). */
  cutoutPath: string;
  /** Face in the cutout, for the card's face slot (same size and place on every card). Absent when none was found. */
  cutoutFace?: CutoutFace;
  cutoutStyle: { style: CutoutStyle | null; zoom: number; colors?: ClubColors };
  crests: { from: Crest | null; to: Crest | null };
  views: number;
}

const crestDir = resolve(REPO_ROOT, ".cache/crests");
/** Head width / figure height of a cutout below this is a full-body shot: the face would be a speck on the card. (Portraits measure 0.22-0.35.) */
const MIN_HEAD_RATIO = 0.14;

/**
 * The face in a cutout (eye midpoint and face height, for the card's face slot) and whether it is a real portrait: the face sits in the
 * upper part and is not tiny (rembg sometimes keeps only a boot or an arm of an action shot).
 */
async function faceInCutout(cutoutPath: string, workDir: string, log: Logger): Promise<{ portrait: boolean; face: CutoutFace | null }> {
  const flat = resolve(workDir, "cutout-flat.jpg");
  const info = await sharp(cutoutPath).flatten({ background: "#808080" }).resize({ width: 900, withoutEnlargement: true }).jpeg({ quality: 90 }).toFile(flat);
  const face = await detectFace(flat, workDir, log);
  if (!face) return { portrait: false, face: null };
  return { portrait: face.w / info.width >= 0.12 && (face.y + face.h / 2) / info.height <= 0.5, face: { eyeX: face.eyeX, eyeY: face.eyeY, h: face.h, srcW: info.width } };
}

/** Head width (median width of the rows at 3-10 % of the figure) divided by the figure height, from the alpha channel of a cutout. */
export async function headRatio(cutoutPath: string): Promise<number> {
  const { data, info } = await sharp(cutoutPath).resize({ width: 400, withoutEnlargement: true }).ensureAlpha().extractChannel(3).raw().toBuffer({ resolveWithObject: true });
  const widths: number[] = [];
  for (let y = 0; y < info.height; y++) {
    let n = 0;
    for (let x = 0; x < info.width; x++) if (data[y * info.width + x] > 128) n++;
    widths.push(n);
  }
  const rows = widths.map((n, y) => (n > 0 ? y : -1)).filter((y) => y >= 0);
  if (!rows.length) return 0;
  const top = rows[0];
  const h = rows[rows.length - 1] - top + 1;
  const band = widths.slice(top + Math.floor(0.03 * h), top + Math.max(Math.floor(0.03 * h) + 1, Math.floor(0.1 * h))).sort((a, b) => a - b);
  return band.length ? band[Math.floor(band.length / 2)] / h : 0;
}

/**
 * Photos in the order to try them (club kit first; national-team kit only when TP_ALLOW_NATIONAL_TEAM_PHOTO allows it, and then last). The first one whose cutout is a head-and-shoulders or half-length
 * figure wins: a full-body action shot would leave the face a speck on the card, so it is passed over.
 */
export interface PickedPhoto {
  found: TieredPhoto;
  photo: PhotoCredit;
  cut: { path: string };
  /** Face in the cutout (null when the detector found none): the card places it in its face slot. */
  face: CutoutFace | null;
}

/**
 * A photo too tight to reach the name band once the face sits in the card's face slot (the chest would stop short of the band) is kept
 * only as a reserve: the next candidate that does reach it wins. Throws SkipDefinitive when no usable free-licence photo exists.
 */
/** National-team photos are off unless TP_ALLOW_NATIONAL_TEAM_PHOTO is "true" or "1". */
export const allowNationalTeamPhoto = (env: NodeJS.ProcessEnv = process.env) => /^(true|1)$/i.test(env.TP_ALLOW_NATIONAL_TEAM_PHOTO ?? "");

export async function pickPhotoAndCutout(names: string[], club: string, nationality: string | undefined, workDir: string, subject: string, log: Logger): Promise<PickedPhoto> {
  let tried = 0;
  let fallback: (PickedPhoto & { ratio: number }) | null = null;
  let tight: PickedPhoto | null = null;
  for (const n of names) {
    for (const t of await findTieredPhotos(n, club, nationality)) {
      // the card shows a club move: a national-team kit is never used unless TP_ALLOW_NATIONAL_TEAM_PHOTO=true (then only as the last resort)
      if (t.tier === "national-team" && !allowNationalTeamPhoto()) {
        log.info(`photo: passed over, national-team kit: ${t.cand.title}`);
        continue;
      }
      if (tried++ >= 10) break;
      log.info(`photo: try tier ${t.tierNo} ${t.tier} (${t.why}): ${t.cand.title} [${t.cand.year ?? "?"}]`);
      const photo = await downloadPhoto(t.cand, resolve(workDir, `photo-${tried}.jpg`), subject);
      const cut = await ensureCutout(photo.localPath, log);
      const ratio = await headRatio(cut.path);
      const { portrait, face } = await faceInCutout(cut.path, workDir, log);
      if (ratio < MIN_HEAD_RATIO || !portrait) {
        log.info(`photo: passed over, not a head-and-shoulders portrait (head/height ${ratio.toFixed(3)}, or no face in the cutout)`);
        if (!fallback || ratio > fallback.ratio) fallback = { found: t, photo, cut, face, ratio };
        continue;
      }
      if (face && !(await reachesNameBand(cut.path, face))) {
        log.info("photo: passed over for now, too tight (the chest stops above the name band); kept in reserve");
        tight ??= { found: t, photo, cut, face };
        continue;
      }
      log.info(`photo: tier ${t.tierNo} ${t.tier}; head/height ${ratio.toFixed(3)}; candidates per tier ${JSON.stringify(t.counts)}`);
      return { found: t, photo, cut, face };
    }
  }
  if (tight) {
    log.warn("photo: only tight head shots found, using the first one (enlarged a little to reach the name band)");
    return tight;
  }
  if (fallback) {
    log.warn("photo: no head-and-shoulders portrait found, using the closest one");
    return { found: fallback.found, photo: fallback.photo, cut: fallback.cut, face: fallback.face };
  }
  throw new SkipDefinitive(`no usable free-licence Commons photo of ${subject}`);
}

export interface ResolveOptions {
  /**
   * k9 theme: does the private FM assets folder hold a portrait of this player (names, current club, age)? The k9 card shows only the FM-based illustration, so
   * the Commons photo and its cutout are never searched (no rembg step, and a player with no free photo can still be posted). A player WITHOUT an FM portrait is
   * skipped for good (SkipDefinitive): there is no other face a k9 card may use. Absent = the classic theme: the photo is required.
   */
  hasFmPortrait?: (names: string[], club: string, age: number | undefined) => boolean;
}

/** Stand-ins for a Commons photo that was not needed (no credit is printed for it, see pipeline: illustrated cards carry none). */
const NO_PHOTO = (subject: string): { photo: PhotoCredit; tier: ResolvedDeal["photoTier"] } => ({
  photo: { pageUrl: "", localPath: "", author: "", license: "", creditLine: "", subject },
  tier: { tier: "other", no: 0, why: "not searched: the FM portrait is used", counts: { "club-category": 0, "club-mention": 0, recent: 0, other: 0, "national-team": 0 }, file: "" },
});

/** Everything except the cheap lookups: facts, photo, cutout, crests. Throws SkipDefinitive for permanent problems, Error for transient ones. */
export async function resolveDeal(c: Candidate, page: PlayerPage, views: number, workDir: string, log: Logger, opts: ResolveOptions = {}): Promise<ResolvedDeal> {
  const facts = await fetchPlayerFacts(page.title);
  // age cap: a definitive skip, so the candidate is recorded as failed and not retried (lead and companion alike)
  const maxAge = maxAgeFromEnv();
  if (overMaxAge(facts.age, maxAge)) throw new SkipDefinitive(`age ${facts.age} is over TP_MAX_AGE ${maxAge}`);
  const to = canonicalClub(c.cls.toClub);
  const modelFrom = c.cls.fromClub ? canonicalClub(c.cls.fromClub) : undefined;
  const sameClub = (a?: string, b?: string) => !!a && !!b && (fold(a) === fold(b) || (findClubs(a)[0] !== undefined && findClubs(a)[0] === findClubs(b)[0]));
  let from = facts.currentClub ? canonicalClub(facts.currentClub) : undefined;
  if (!from || sameClub(from, to)) from = modelFrom;
  if (!from) throw new SkipDefinitive("the current club of the player is unknown");
  if (sameClub(from, to)) throw new SkipDefinitive(`player already at ${to}`);
  if (modelFrom && !sameClub(modelFrom, from)) log.info(`resolve: from-club ${modelFrom} (item) -> ${from} (Wikipedia infobox)`);
  const position = positionGroup(page.infoPosition) ?? positionGroup(facts.wikidataPosition) ?? c.cls.position;

  const names = [...new Set([stripDisambig(page.title), c.cls.player])];
  const noPhoto = !!opts.hasFmPortrait;
  if (opts.hasFmPortrait && !opts.hasFmPortrait([stripDisambig(page.title), c.cls.player], from, facts.age)) throw new SkipDefinitive("no FM face for this player in the assets (a k9 card needs one)");
  if (noPhoto) log.info("photo: not searched, the k9 card uses the FM portrait");
  const picked = noPhoto ? null : await pickPhotoAndCutout(names, from, facts.nationality, workDir, stripDisambig(page.title), log);
  const [fromCrest, toCrest] = await Promise.all([fetchCrest(from, crestDir, log), fetchCrest(to, crestDir, log)]);
  // Look of the cutout (TP_CUTOUT_STYLE, default game: one look for every card; the kit keeps its real colours).
  const style = cutoutStyleFromEnv();
  let cutoutPath = picked?.cut.path ?? "";
  let colors: ClubColors | undefined;
  if (style && picked) {
    colors = await clubColors(to, toCrest);
    log.info(`cutout style: ${style}, club colours ${colors.dark} / ${colors.light} (${colors.via})`);
    cutoutPath = (await styleCutout(picked.cut.path, style, colors, STAGE_THEMES[c.stage].main, log)).path;
  }
  return {
    fullName: stripDisambig(page.title),
    spokenName: c.cls.player,
    from,
    to,
    position,
    role: roleNoun(c.cls.role, position),
    facts,
    photo: picked?.photo ?? NO_PHOTO(stripDisambig(page.title)).photo,
    photoTier: picked ? { tier: picked.found.tier, no: picked.found.tierNo, why: picked.found.why, counts: picked.found.counts, year: picked.found.cand.year, file: picked.found.cand.title } : NO_PHOTO("").tier,
    cutoutPath,
    cutoutFace: picked?.face ?? undefined,
    cutoutStyle: { style: picked ? style : null, zoom: style && picked ? STYLED_ZOOM : 1, colors },
    crests: { from: fromCrest, to: toCrest },
    views,
  };
}
