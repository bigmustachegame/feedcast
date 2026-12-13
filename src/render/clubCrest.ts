// Club crest images for the transfer card, fetched from Wikimedia and cached on disk. Order of tries:
//   1. Wikidata: the football-club item for the name, its "logo image" (P154) file on Commons, rendered to PNG by the Commons thumbnailer;
//   2. the English Wikipedia article of that item: the image of its club infobox (the crest), else its page image.
// Crests are trademarks. Using the real ones is the page owner's decision; the source of every file (file page, licence text as Wikimedia
// states it) is returned so it can be listed in the notes. No crest found: the caller keeps the original shield badge (clubBadge.ts).

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";
import { BADGE } from "./clubBadge.js";
import { fold, stripHtml } from "../util/text.js";
import type { Logger } from "../publish/http.js";

const UA = process.env.WIKI_USER_AGENT || `SwapsFootballBot/1.0 (+https://github.com/${process.env.GITHUB_REPOSITORY || "OWNER/REPO"}; news card pipeline)`;
const WD = "https://www.wikidata.org/w/api.php";
const COMMONS = "https://commons.wikimedia.org/w/api.php";
const ENWIKI = "https://en.wikipedia.org/w/api.php";
/** PNG width asked from the thumbnailer (crests are drawn at most ~90 px, so this is plenty). */
const THUMB_W = 360;

export interface Crest {
  club: string;
  /** Cached PNG. */
  path: string;
  source: {
    via: "wikidata-P154" | "enwiki-infobox-image" | "enwiki-page-image";
    wikidata: string;
    article?: string;
    file: string;
    pageUrl: string;
    /** Licence as Wikimedia states it (short name), e.g. "Public domain" or "Non-free logo". */
    license: string;
  };
}

async function api<T = any>(base: string, params: Record<string, string>): Promise<T> {
  const url = `${base}?${new URLSearchParams({ format: "json", formatversion: "2", origin: "*", ...params })}`;
  const res = await fetch(url, { headers: { "User-Agent": UA } });
  if (!res.ok) throw new Error(`${base}: HTTP ${res.status}`);
  return (await res.json()) as T;
}

const slug = (club: string) => fold(club).replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "club";

/** Wikidata item of the football club called `club`: the first search hit whose description says football/soccer club. */
async function findClubItem(club: string): Promise<{ id: string; label: string; description: string } | null> {
  const r = await api<{ search?: { id: string; label?: string; description?: string }[] }>(WD, { action: "wbsearchentities", search: club, language: "en", type: "item", limit: "10" });
  const hits = (r.search ?? []).filter((x) => /football|soccer/i.test(x.description ?? "") && /club|team/i.test(x.description ?? "") && !/women|u-?\d\d|youth|academy|reserves?|basketball|volleyball|beach|futsal|handball|rugby|hockey|esports|e-sports/i.test(`${x.label} ${x.description}`));
  const f = fold(club);
  const exact = hits.find((x) => fold(x.label ?? "") === f || fold(x.label ?? "").replace(/\b(fc|cf|sk|s k|afc|a s)\b|\./g, "").trim() === f);
  // multi-sport clubs are described as "sports club": accept those only as a last resort
  const sports = (r.search ?? []).filter((x) => /sports? club/i.test(x.description ?? "") && fold(x.label ?? "").includes(f));
  const pick = exact ?? hits[0] ?? sports[0];
  return pick ? { id: pick.id, label: pick.label ?? club, description: pick.description ?? "" } : null;
}

async function imageInfo(base: string, file: string): Promise<{ thumb: string; pageUrl: string; license: string } | null> {
  const r = await api<{ query?: { pages?: { missing?: boolean; imageinfo?: { thumburl?: string; url?: string; descriptionurl?: string; extmetadata?: Record<string, { value?: string }> }[] }[] } }>(base, {
    action: "query",
    titles: file.startsWith("File:") ? file : `File:${file}`,
    prop: "imageinfo",
    iiprop: "url|extmetadata",
    iiurlwidth: String(THUMB_W),
  });
  const ii = r.query?.pages?.[0]?.imageinfo?.[0];
  if (!ii) return null;
  const meta = ii.extmetadata ?? {};
  const license = stripHtml(meta.LicenseShortName?.value ?? meta.UsageTerms?.value ?? "").trim() || "licence not stated";
  return { thumb: ii.thumburl ?? ii.url ?? "", pageUrl: ii.descriptionurl ?? "", license };
}

async function download(url: string): Promise<Buffer> {
  const res = await fetch(url, { headers: { "User-Agent": UA }, redirect: "follow" });
  if (!res.ok) throw new Error(`crest download ${url}: HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

/** Fetches (or reads from `cacheDir`) the crest PNG of a club. null when nothing usable is found. Never throws on network trouble. */
export async function fetchCrest(club: string, cacheDir: string, log: Logger): Promise<Crest | null> {
  mkdirSync(cacheDir, { recursive: true });
  const base = join(cacheDir, slug(club));
  const metaPath = `${base}.json`;
  if (existsSync(metaPath) && existsSync(`${base}.png`)) {
    try {
      return JSON.parse(readFileSync(metaPath, "utf8")) as Crest;
    } catch {
      /* refetch */
    }
  }
  try {
    const item = await findClubItem(club);
    if (!item) {
      log.warn(`crest: no football-club item on Wikidata for "${club}"`);
      return null;
    }
    const ent = (await api<{ entities: Record<string, { claims?: Record<string, { mainsnak?: { datavalue?: { value?: unknown } } }[]>; sitelinks?: Record<string, { title: string }> }> }>(WD, { action: "wbgetentities", ids: item.id, props: "claims|sitelinks" })).entities[item.id];
    const logo = ent?.claims?.P154?.map((c) => c.mainsnak?.datavalue?.value).find((v): v is string => typeof v === "string");
    const article = ent?.sitelinks?.enwiki?.title;
    let got: { buf: Buffer; file: string; pageUrl: string; license: string; via: Crest["source"]["via"] } | null = null;
    if (logo) {
      const info = await imageInfo(COMMONS, logo);
      if (info?.thumb) got = { buf: await download(info.thumb), file: logo, pageUrl: info.pageUrl, license: info.license, via: "wikidata-P154" };
    }
    if (!got && article) {
      // the infobox image of the club article (that is the crest), else the page image of the article
      const rev = await api<{ query?: { pages?: { revisions?: { slots?: { main?: { content?: string } } }[] }[] } }>(ENWIKI, { action: "query", titles: article, prop: "revisions", rvprop: "content", rvslots: "main", rvsection: "0" });
      const wikitext = rev.query?.pages?.[0]?.revisions?.[0]?.slots?.main?.content ?? "";
      const infoboxFile = wikitext.match(/^\s*\|\s*(?:logo|image|clubbadge)\s*=\s*(?:\[\[)?(?:File:|Image:)?([^|\]\n{}<]+?\.(?:svg|png|jpe?g|gif|webp))/im)?.[1]?.trim();
      const pageImage = infoboxFile ? undefined : (await api<{ query?: { pages?: { pageimage?: string }[] } }>(ENWIKI, { action: "query", titles: article, prop: "pageimages", piprop: "name" })).query?.pages?.[0]?.pageimage;
      const file = infoboxFile ?? pageImage;
      if (file) {
        const info = await imageInfo(ENWIKI, file);
        if (info?.thumb) got = { buf: await download(info.thumb), file, pageUrl: info.pageUrl, license: info.license, via: infoboxFile ? "enwiki-infobox-image" : "enwiki-page-image" };
      }
    }
    if (!got) {
      log.warn(`crest: ${item.id} (${item.label}) has no logo image`);
      return null;
    }
    const pngBuf = await sharp(got.buf).ensureAlpha().png().toBuffer();
    writeFileSync(`${base}.png`, pngBuf);
    const crest: Crest = {
      club,
      path: `${base}.png`,
      source: { via: got.via, wikidata: `https://www.wikidata.org/wiki/${item.id}`, article: article ? `https://en.wikipedia.org/wiki/${encodeURIComponent(article.replace(/ /g, "_"))}` : undefined, file: got.file, pageUrl: got.pageUrl, license: got.license },
    };
    writeFileSync(metaPath, JSON.stringify(crest, null, 1));
    return crest;
  } catch (err) {
    log.warn(`crest: ${club}: ${(err as Error).message}`);
    return null;
  }
}

/**
 * The crest as a PNG of `size` (default: BADGE, the box of the shield badge): trimmed, fitted with a margin, a thin gold rim hugging the shape and a
 * soft drop shadow, so any crest reads on the dark card.
 */
export async function crestBadgePng(crestPath: string, size: { w: number; h: number } = BADGE): Promise<Buffer> {
  const { w, h } = size;
  const margin = Math.max(2, Math.round((4 * w) / BADGE.w));
  let src = sharp(crestPath).ensureAlpha();
  try {
    src = sharp(await src.trim({ threshold: 8 }).png().toBuffer());
  } catch {
    /* nothing to trim */
  }
  const fit = await src.resize(w - 2 * margin, h - 2 * margin - 3, { fit: "contain", background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer();
  const canvas = { width: w, height: h, channels: 4 as const, background: { r: 0, g: 0, b: 0, alpha: 0 } };
  const placed = await sharp({ create: canvas }).composite([{ input: fit, left: margin, top: margin }]).png().toBuffer();
  const alpha = await sharp(placed).extractChannel(3).png().toBuffer();
  const rimMask = await sharp(alpha).blur(1.6).threshold(24).blur(0.6).png().toBuffer();
  const rim = await sharp({ create: { width: w, height: h, channels: 3, background: "#F0A800" } }).joinChannel(rimMask).png().toBuffer();
  const shadowMask = await sharp(alpha).blur(3).linear(0.6, 0).png().toBuffer();
  const shadow = await sharp({ create: { width: w, height: h, channels: 3, background: "#000000" } }).joinChannel(shadowMask).png().toBuffer();
  return sharp({ create: canvas })
    .composite([
      { input: shadow, left: 0, top: 3 },
      { input: rim, left: 0, top: 0 },
      { input: placed, left: 0, top: 0 },
    ])
    .png()
    .toBuffer();
}
