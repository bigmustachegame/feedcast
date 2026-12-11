import { XMLParser } from "fast-xml-parser";
import type { RawItem } from "../types.js";
import { decodeEntities, fold, sha, stripHtml } from "../util/text.js";
import type { FeedDef } from "./feeds.js";

const UA = "Mozilla/5.0 (compatible; FutbolPageBot/1.0; +feed-reader)";

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  textNodeName: "#text",
  processEntities: true,
  trimValues: true,
  // Entries are always handled as arrays.
  isArray: (name) => name === "item" || name === "entry",
});

const text = (v: unknown): string => {
  if (v == null) return "";
  if (typeof v === "string" || typeof v === "number") return String(v);
  if (typeof v === "object" && "#text" in (v as object)) return String((v as Record<string, unknown>)["#text"]);
  return "";
};

/** Decodes the body using the charset from the header or the XML declaration (Sporx still serves windows-1254). */
export function decodeBody(buf: ArrayBuffer, contentType: string | null): string {
  const head = new TextDecoder("latin1").decode(buf.slice(0, 200));
  const charset = /charset=([\w-]+)/i.exec(contentType ?? "")?.[1] ?? /encoding=["']([\w-]+)["']/i.exec(head)?.[1] ?? "utf-8";
  try {
    return new TextDecoder(charset).decode(buf);
  } catch {
    return new TextDecoder("utf-8").decode(buf);
  }
}

/** Google News headlines end with " - Publisher". */
export function splitPublisher(title: string): { title: string; source?: string } {
  const m = /^(.*\S)\s+[-–—|]\s+([^-–—|]{2,40})$/.exec(title);
  return m ? { title: m[1], source: m[2].trim() } : { title };
}

export function parseFeed(xml: string, feed: FeedDef): RawItem[] {
  const doc = parser.parse(xml);
  const channel = doc.rss?.channel ?? doc.feed ?? doc["rdf:RDF"] ?? {};
  const entries: any[] = channel.item ?? channel.entry ?? doc["rdf:RDF"]?.item ?? [];
  const out: RawItem[] = [];
  for (const e of entries) {
    let title = decodeEntities(stripHtml(text(e.title)));
    if (!title) continue;
    let source = feed.source;
    if (feed.kind === "gnews") {
      const named = text(e.source);
      const split = splitPublisher(title);
      title = split.title;
      source = named || split.source || feed.source;
    } else if (feed.kind === "youtube") {
      source = feed.source;
    }
    // "Headline | GS Transfer haberleri | Futbol Haberleri": drop site taxonomy, keep the longest part.
    if (title.includes(" | ")) title = title.split(" | ").sort((a, b) => b.length - a.length)[0].trim();
    // Feeds that put the publisher name in the title for their own site (e.g. "... - A Spor") keep the feed's source.
    title = title.replace(/\s+[-–—|]\s+(A Spor|Hürriyet|Milliyet|Sabah|Habertürk)$/i, "").trim();
    const link = text(e.link?.["@_href"] ? e.link["@_href"] : Array.isArray(e.link) ? e.link[0] : e.link) || text(e.guid);
    const when = decodeEntities(text(e.pubDate ?? e.published ?? e.updated ?? e["dc:date"]));
    const ts = Date.parse(when) - (feed.localTimeLabelledUtc ? 3 * 3_600_000 : 0);
    if (!Number.isFinite(ts)) continue;
    const summary = stripHtml(text(e.description ?? e.summary ?? e["media:group"]?.["media:description"] ?? ""));
    out.push({
      id: sha(fold(title).replace(/[^a-z0-9]+/g, " ").trim()),
      feedId: feed.id,
      title,
      // Google News "description" is just the headline repeated in an anchor.
      // Google News repeats the headline; YouTube descriptions are channel boilerplate ("Here We Go Podcast...").
      summary: feed.kind !== "rss" || summary === title ? "" : summary,
      link,
      source,
      lang: feed.lang,
      publishedAt: new Date(ts).toISOString(),
      trust: feed.trust,
      kind: feed.kind,
    });
  }
  return out;
}

export interface FetchResult {
  feed: FeedDef;
  items: RawItem[];
  error?: string;
  ms: number;
}

export async function fetchFeed(feed: FeedDef, fetchImpl: typeof fetch = fetch, timeoutMs = 15000): Promise<FetchResult> {
  const t0 = Date.now();
  try {
    let res = await fetchImpl(feed.url, {
      headers: { "User-Agent": UA, Accept: "application/rss+xml, application/atom+xml, application/xml, text/xml, */*" },
      signal: AbortSignal.timeout(timeoutMs),
      redirect: "follow",
    });
    if (res.status === 429) {
      // Google News rate-limits bursts. One polite retry.
      await new Promise((r) => setTimeout(r, 5000));
      res = await fetchImpl(feed.url, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(timeoutMs), redirect: "follow" });
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const xml = decodeBody(await res.arrayBuffer(), res.headers.get("content-type"));
    const items = parseFeed(xml, feed);
    if (!items.length) throw new Error("no items parsed");
    return { feed, items, ms: Date.now() - t0 };
  } catch (err) {
    return { feed, items: [], error: (err as Error).message, ms: Date.now() - t0 };
  }
}

/** Google News feeds run one after another (it answers 429 to bursts); everything else in parallel. */
export async function fetchAll(feeds: FeedDef[], fetchImpl: typeof fetch = fetch): Promise<FetchResult[]> {
  const gnews = feeds.filter((f) => f.kind === "gnews");
  const others = feeds.filter((f) => f.kind !== "gnews");
  const seq = (async () => {
    const out: FetchResult[] = [];
    for (const f of gnews) {
      out.push(await fetchFeed(f, fetchImpl));
      await new Promise((r) => setTimeout(r, 1200));
    }
    return out;
  })();
  const [a, b] = await Promise.all([seq, Promise.all(others.map((f) => fetchFeed(f, fetchImpl)))]);
  return feeds.map((f) => [...a, ...b].find((r) => r.feed.id === f.id)!);
}
