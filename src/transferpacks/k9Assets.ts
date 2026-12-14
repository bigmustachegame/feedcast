// FM27 assets of the k9 card (private repo bigmustachegame/transferpacks-assets, checked out by tp-run.yml at TP_ASSETS_DIR):
//   faces/face_<uid>.png   logos/<uid>_club.png
//   data/fm27_players_uid.csv   uid,name,club,birth_year,nat,has_face
//   data/fm27_clubs_uid.csv     uid,name,short_name,has_logo
//   data/fm27_players_extra.csv uid,foot,height_cm,position,club_uid[,reputation]   (optional: missing file or column = that fact is left off the card)
// The pictures are copyrighted: they are only READ here (a face goes to Cloudflare as the model input, a logo goes onto the card). Nothing in this
// module writes them anywhere. Every lookup answers null instead of throwing: a missing face, logo or uid never stops a run.

import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { findClubs } from "../ingest/score.js";
import { fold } from "../util/text.js";
import { sameName } from "./resolve.js";

export interface FmPlayer {
  uid: string;
  name: string;
  club: string;
  birthYear: number;
  hasFace: boolean;
}
export interface FmClub {
  uid: string;
  name: string;
  shortName: string;
  hasLogo: boolean;
}
export interface FmExtra {
  foot?: "right" | "left" | "both";
  heightCm?: number;
  /** Short FM position code as stored ("DC", "ST", "GK"). */
  position?: string;
  clubUid?: string;
  /** FM world reputation: the tie-breaker between namesakes at equal evidence. */
  reputation?: number;
}

export interface K9Assets {
  dir: string;
  players: FmPlayer[];
  clubs: FmClub[];
  extra: Map<string, FmExtra>;
  /** Players by the last word of their folded name. */
  byLast: Map<string, FmPlayer[]>;
  clubByUid: Map<string, FmClub>;
}

/** The checkout folder of the assets repo (env TP_ASSETS_DIR), or null when it is not set. */
export const assetsDirFromEnv = (env: NodeJS.ProcessEnv = process.env): string | null => (env.TP_ASSETS_DIR?.trim() ? resolve(env.TP_ASSETS_DIR.trim()) : null);

/** Minimal CSV reader (quoted fields, doubled quotes, CRLF, BOM). Rows are arrays of strings. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cur = "";
  let quoted = false;
  const src = text.replace(/^﻿/, "");
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') (cur += '"', i++);
        else quoted = false;
      } else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") (row.push(cur), (cur = ""));
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i++;
      row.push(cur);
      cur = "";
      if (row.length > 1 || row[0] !== "") rows.push(row);
      row = [];
    } else cur += ch;
  }
  if (cur !== "" || row.length) {
    row.push(cur);
    rows.push(row);
  }
  return rows;
}

/** Rows as objects keyed by the header names (extra columns kept, missing ones undefined). */
export function csvRecords(text: string): Record<string, string>[] {
  const [head, ...rows] = parseCsv(text);
  if (!head) return [];
  const cols = head.map((h) => h.trim());
  return rows.map((r) => Object.fromEntries(cols.map((c, i) => [c, r[i] ?? ""])));
}

const FOOT: Record<string, "right" | "left" | "both"> = { r: "right", rechts: "right", right: "right", l: "left", links: "left", left: "left", rl: "both", lr: "both", beide: "both", both: "both" };

function readCsv(dir: string, file: string): Record<string, string>[] | null {
  const p = join(dir, "data", file);
  return existsSync(p) ? csvRecords(readFileSync(p, "utf8")) : null;
}

/** Reads the data files of an assets folder. null when the folder or the two uid files are missing (the run then uses the classic cutout). */
export function loadK9Assets(dir: string | null = assetsDirFromEnv()): K9Assets | null {
  if (!dir || !existsSync(dir)) return null;
  try {
    const p = readCsv(dir, "fm27_players_uid.csv");
    const c = readCsv(dir, "fm27_clubs_uid.csv");
    if (!p || !c) return null;
    const players: FmPlayer[] = p.filter((r) => r.uid).map((r) => ({ uid: r.uid, name: r.name ?? "", club: r.club ?? "", birthYear: Number(r.birth_year) || 0, hasFace: r.has_face === "1" }));
    const clubs: FmClub[] = c.filter((r) => r.uid).map((r) => ({ uid: r.uid, name: r.name ?? "", shortName: r.short_name ?? "", hasLogo: r.has_logo === "1" }));
    const extra = new Map<string, FmExtra>();
    for (const r of readCsv(dir, "fm27_players_extra.csv") ?? []) {
      if (!r.uid) continue;
      const h = Number(r.height_cm);
      extra.set(r.uid, { foot: FOOT[(r.foot ?? "").trim().toLowerCase()], heightCm: h >= 140 && h <= 215 ? h : undefined, position: r.position?.trim() || undefined, clubUid: r.club_uid?.trim() || undefined, reputation: Number(r.reputation) > 0 ? Number(r.reputation) : undefined });
    }
    const byLast = new Map<string, FmPlayer[]>();
    for (const pl of players) {
      const last = lastWord(pl.name);
      if (!last) continue;
      const l = byLast.get(last);
      if (l) l.push(pl);
      else byLast.set(last, [pl]);
    }
    return { dir, players, clubs, extra, byLast, clubByUid: new Map(clubs.map((x) => [x.uid, x])) };
  } catch {
    return null;
  }
}

const words = (s: string) => fold(s).split(/[^a-z0-9]+/).filter(Boolean);
const lastWord = (s: string) => words(s).at(-1) ?? "";

/** Do two club names mean the same club? Equal, one inside the other (4+ letters), or the same canonical club of the pipeline. */
export function sameClubName(a: string, b: string): boolean {
  const x = fold(a).replace(/[^a-z0-9]+/g, " ").trim();
  const y = fold(b).replace(/[^a-z0-9]+/g, " ").trim();
  if (!x || !y) return false;
  if (x === y) return true;
  if (x.length >= 4 && y.length >= 4 && (` ${x} `.includes(` ${y} `) || ` ${y} `.includes(` ${x} `))) return true;
  const ca = findClubs(a)[0];
  return !!ca && ca === findClubs(b)[0];
}

export interface PlayerQuery {
  /** Names to try: the full name (Wikipedia title) and the name the news uses. */
  names: string[];
  /** The club the player is at now (Wikipedia infobox). */
  club?: string;
  age?: number;
  /** Current year, to turn FM birth years into ages. */
  year?: number;
}

export interface PlayerMatch {
  player: FmPlayer;
  extra?: FmExtra;
  /** Why this one: for the log. */
  why: string;
}

/**
 * The FM player behind a deal. Name collisions are settled by the current club (FM club name, or the club of the extra table), then by the age
 * (FM birth year within 1 year), then by a face being present. A namesake that matches neither club nor age is only taken when it is the one and
 * only candidate with exactly that full name: a wrong face is worse than no face. Players without a face file entry are never returned.
 */
export function findPlayer(a: K9Assets, q: PlayerQuery): PlayerMatch | null {
  const year = q.year ?? new Date().getUTCFullYear();
  const seen = new Set<string>();
  const cands: { p: FmPlayer; exact: boolean }[] = [];
  for (const n of q.names) {
    const last = lastWord(n);
    const exactKey = words(n).join(" ");
    for (const p of a.byLast.get(last) ?? []) {
      if (seen.has(p.uid) || !p.hasFace) continue;
      const exact = words(p.name).join(" ") === exactKey;
      if (exact || sameName(n, p.name)) {
        seen.add(p.uid);
        cands.push({ p, exact });
      }
    }
  }
  if (!cands.length) return null;
  const scored = cands.map(({ p, exact }) => {
    const ex = a.extra.get(p.uid);
    const clubNames = [p.club, ...(ex?.clubUid ? [a.clubByUid.get(ex.clubUid)?.name ?? "", a.clubByUid.get(ex.clubUid)?.shortName ?? ""] : [])].filter(Boolean);
    const club = !!q.club && clubNames.some((c) => sameClubName(c, q.club!));
    const age = q.age !== undefined && p.birthYear > 0 && Math.abs(year - p.birthYear - q.age) <= 1;
    const known = clubNames.some((c) => findClubs(c).length > 0);
    return { p, ex, exact, club, age, score: (club ? 100 : 0) + (age ? 40 : 0) + (exact ? 10 : 0) + (known ? 5 : 0) + Math.min(4, (ex?.reputation ?? 0) / 2500) };
  });
  scored.sort((x, y) => y.score - x.score || Number(x.p.uid) - Number(y.p.uid));
  const top = scored[0];
  const exactOnly = scored.filter((s) => s.exact);
  if (!top.club && !top.age && !(exactOnly.length === 1 && exactOnly[0] === top)) return null;
  return { player: top.p, extra: top.ex, why: `${top.club ? "club" : ""}${top.club && top.age ? "+" : ""}${top.age ? "age" : ""}${!top.club && !top.age ? "unique exact name" : ""} (${scored.length} candidate${scored.length === 1 ? "" : "s"})` };
}

/** The club uid for a logo: exact name, then short name, then the same canonical club; a club with a logo first, then the lowest uid (big clubs have small uids). */
export function findClubUid(a: K9Assets, name: string): string | null {
  const f = fold(name).replace(/[^a-z0-9]+/g, " ").trim();
  if (!f) return null;
  const norm = (s: string) => fold(s).replace(/[^a-z0-9]+/g, " ").trim();
  const canon = findClubs(name)[0];
  const first = f.split(" ")[0];
  const ranked: { c: FmClub; rank: number }[] = [];
  for (const c of a.clubs) {
    const n = norm(c.name);
    const s = norm(c.shortName);
    let rank = 9;
    if (n === f) rank = 0;
    else if (s === f) rank = 1;
    else if (canon && n.includes(first) && findClubs(c.name)[0] === canon) rank = 2;
    else if (canon && s.includes(first) && findClubs(c.shortName)[0] === canon) rank = 3;
    if (rank < 9) ranked.push({ c, rank });
  }
  ranked.sort((x, y) => x.rank - y.rank || Number(y.c.hasLogo) - Number(x.c.hasLogo) || Number(x.c.uid) - Number(y.c.uid));
  return ranked[0]?.c.uid ?? null;
}

/** The FM face PNG of a player, or null when the file is not in the assets folder. */
export function facePathOf(a: K9Assets, uid: string): string | null {
  const f = join(a.dir, "faces", `face_${uid}.png`);
  return existsSync(f) ? f : null;
}

/** The FM club logo PNG, or null (the card then draws its text crest). */
export function logoPathOf(a: K9Assets, name: string): string | null {
  const uid = findClubUid(a, name);
  if (!uid) return null;
  const f = join(a.dir, "logos", `${uid}_club.png`);
  return existsSync(f) ? f : null;
}

/** FM position codes to the short names on the card. */
const POSITION_NAME: Record<string, string> = { GK: "GK", DC: "CB", DR: "RB", DL: "LB", WBR: "RWB", WBL: "LWB", DM: "DM", DMC: "DM", MC: "CM", MR: "RM", ML: "LM", AMC: "AM", AMR: "RW", AML: "LW", ST: "ST", SC: "ST" };
export const positionName = (code: string | undefined, group: string): string => (code && POSITION_NAME[code.toUpperCase()]) || { GK: "GK", DEF: "DEF", MID: "MID", FWD: "FWD" }[group] || group;
