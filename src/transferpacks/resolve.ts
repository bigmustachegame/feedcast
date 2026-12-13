// Turns a candidate into everything the card needs, from free sources only (Wikipedia, Wikidata, Wikimedia Commons, flag-icons). Any
// missing piece skips the candidate: no photo of the player, no post. The club the player is at NOW comes from the Wikipedia infobox and
// overrides the model's "from" club when they differ (unless the infobox already shows the buying club: then the move is in the article
// and the item's own "from" club is used).

import { resolve } from "node:path";
import { REPO_ROOT } from "../config.js";
import { fetchPlayerFacts, extractInfobox, fetchWikipediaPage, infoboxParams, plainWikitext, type PlayerFacts } from "../data/playerStats.js";
import { downloadPhoto, findPersonPhoto } from "../photo/commons.js";
import type { Logger } from "../publish/http.js";
import { fetchCrest, type Crest } from "../render/clubCrest.js";
import { ensureCutout } from "../render/cutout.js";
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
  cutoutPath: string;
  crests: { from: Crest | null; to: Crest | null };
  views: number;
}

const crestDir = resolve(REPO_ROOT, ".cache/crests");

/** Everything except the cheap lookups: facts, photo, cutout, crests. Throws SkipDefinitive for permanent problems, Error for transient ones. */
export async function resolveDeal(c: Candidate, page: PlayerPage, views: number, workDir: string, log: Logger): Promise<ResolvedDeal> {
  const facts = await fetchPlayerFacts(page.title);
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
  let cand = null;
  for (const n of names) {
    cand = await findPersonPhoto(n, fetch, { clubTerms: [from] });
    if (cand) break;
  }
  if (!cand) throw new SkipDefinitive(`no free-licence Commons photo of ${stripDisambig(page.title)}`);
  const photo = await downloadPhoto(cand, resolve(workDir, "photo.jpg"), stripDisambig(page.title));
  const cut = await ensureCutout(photo.localPath, log);
  const [fromCrest, toCrest] = await Promise.all([fetchCrest(from, crestDir, log), fetchCrest(to, crestDir, log)]);
  return {
    fullName: stripDisambig(page.title),
    spokenName: c.cls.player,
    from,
    to,
    position,
    role: roleNoun(c.cls.role, position),
    facts,
    photo,
    cutoutPath: cut.path,
    crests: { from: fromCrest, to: toCrest },
    views,
  };
}
