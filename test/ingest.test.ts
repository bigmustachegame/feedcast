import assert from "node:assert/strict";
import { test } from "node:test";
import { licenseOk, cleanAuthor, toCandidate, creditLine } from "../src/photo/commons.js";
import { decodeBody, parseFeed, splitPublisher } from "../src/ingest/rss.js";
import type { FeedDef } from "../src/ingest/feeds.js";
import { staleFolders } from "../src/publish/mediaHost.js";
import { isJunk, filterItems } from "../src/ingest/filter.js";

const feed = (over: Partial<FeedDef> = {}): FeedDef => ({ id: "f", url: "", lang: "en", kind: "rss", trust: 5, source: "Src", ...over });

test("Google News items: publisher from <source>, suffix stripped from the title, no snippet", () => {
  const xml = `<rss><channel><item><title>Arsenal bid for Endrick - Football365</title><link>https://n/x</link><pubDate>Fri, 11 Dec 2026 11:15:34 GMT</pubDate><description>&lt;a href="x"&gt;Arsenal bid for Endrick&lt;/a&gt;</description><source url="https://f365">Football365</source></item></channel></rss>`;
  const [i] = parseFeed(xml, feed({ kind: "gnews", source: "Google News" }));
  assert.equal(i.title, "Arsenal bid for Endrick");
  assert.equal(i.source, "Football365");
  assert.equal(i.summary, "");
  assert.equal(i.publishedAt, "2026-12-11T11:15:34.000Z");
});

test("RSS: entities in dates, CNN Türk local-time-as-GMT fix, Atom entries", () => {
  const rss = `<rss><channel><item><title>Başlık</title><link>l</link><pubDate>Fri, 11 Dec 2026 18:25:14 &#x2B;0300</pubDate></item></channel></rss>`;
  assert.equal(parseFeed(rss, feed())[0].publishedAt, "2026-12-11T15:25:14.000Z");
  const cnn = `<rss><channel><item><title>T</title><link>l</link><pubDate>Fri, 11 Dec 2026 18:12:31 GMT</pubDate></item></channel></rss>`;
  assert.equal(parseFeed(cnn, feed({ localTimeLabelledUtc: true }))[0].publishedAt, "2026-12-11T15:12:31.000Z");
  const atom = `<feed xmlns="http://www.w3.org/2005/Atom"><entry><title>UNITED BID!</title><link rel="alternate" href="https://yt/v"/><published>2026-12-11T10:00:30+00:00</published><media:group xmlns:media="m"><media:description>Here We Go Podcast boilerplate</media:description></media:group></entry></feed>`;
  const [y] = parseFeed(atom, feed({ kind: "youtube" }));
  assert.equal(y.link, "https://yt/v");
  assert.equal(y.summary, "", "YouTube boilerplate descriptions are ignored");
});

test("site taxonomy after | is dropped, prefix style is kept", () => {
  const mk = (t: string) => parseFeed(`<rss><channel><item><title>${t}</title><link>l</link><pubDate>Fri, 11 Dec 2026 11:00:00 GMT</pubDate></item></channel></rss>`, feed())[0].title;
  assert.equal(mk("Renato Nhaga gidiyor: Son Söz Okan Buruk'un | GS Transfer haberleri | Futbol Haberleri"), "Renato Nhaga gidiyor: Son Söz Okan Buruk'un");
  assert.equal(mk("FENERBAHÇE HABERİ | Dusan Tadic İstanbul'dan ayrıldı!"), "Dusan Tadic İstanbul'dan ayrıldı!");
});

test("decodeBody honours windows-1254 (Sporx)", () => {
  const bytes = Uint8Array.from([0xde, 0x61, 0x6d, 0x70, 0x69, 0x79, 0x6f, 0x6e]); // "Şampiyon"
  assert.equal(decodeBody(bytes.buffer, "application/xml; charset=windows-1254"), "Şampiyon");
});

test("splitPublisher", () => {
  assert.deepEqual(splitPublisher("Foo bar - Sky Sports"), { title: "Foo bar", source: "Sky Sports" });
  assert.deepEqual(splitPublisher("Foo bar"), { title: "Foo bar" });
});

test("junk and stale filtering", () => {
  assert.equal(isJunk("Galatasaray - Fenerbahçe maçı canlı izle"), true);
  assert.equal(isJunk("Anadolu Efes'in basketbolcusu sakatlandı"), true);
  assert.equal(isJunk("Icardi Galatasaray'da kaldı"), false);
  const now = new Date("2026-12-11T12:00:00Z");
  const old = { ...parseFeed(`<rss><channel><item><title>Old transfer</title><link>l</link><pubDate>Thu, 10 Dec 2026 01:00:00 GMT</pubDate></item></channel></rss>`, feed())[0] };
  assert.equal(filterItems([old], { now, maxAgeHours: 12, mixedFeeds: new Set() }).kept.length, 0);
});

test("Commons license allowlist", () => {
  for (const ok of ["CC BY 4.0", "CC BY-SA 4.0", "CC BY-SA 3.0 de", "CC BY 2.0", "CC0", "CC0 1.0", "Public domain", "PD-USGov"]) assert.equal(licenseOk(ok), true, ok);
  for (const bad of ["CC BY-NC 4.0", "CC BY-ND 2.0", "CC BY-NC-SA 3.0", "GFDL", "Fair use", "", "All rights reserved", "PD-textlogo"]) assert.equal(licenseOk(bad), false, bad);
});

test("Commons candidates: author required for CC BY, logos rejected, credit line format", () => {
  const page = (title: string, license: string, artist: string | undefined, w = 3000, h = 2000) => ({
    title,
    imageinfo: [{ url: "u", thumburl: "t", descriptionurl: "d", width: w, height: h, mime: "image/jpeg", extmetadata: { LicenseShortName: { value: license }, ...(artist !== undefined ? { Artist: { value: artist } } : {}) } }],
  });
  const c = toCandidate(page("File:Okan Buruk.jpg", "CC BY 4.0", '<a href="//commons.wikimedia.org/wiki/User:Zafer">Zafer</a>'))!;
  assert.equal(c.author, "Zafer");
  assert.equal(creditLine(c), "Foto: Zafer, CC BY 4.0, Wikimedia Commons");
  assert.equal(toCandidate(page("File:No author.jpg", "CC BY-SA 4.0", undefined)), null);
  assert.equal(toCandidate(page("File:Unknown.jpg", "CC BY-SA 4.0", "Unknown author")), null);
  assert.equal(toCandidate(page("File:Galatasaray logo.jpg", "CC0", "x")), null);
  assert.equal(toCandidate(page("File:Nc.jpg", "CC BY-NC 4.0", "x")), null);
  assert.equal(toCandidate(page("File:Tiny.jpg", "CC BY 4.0", "x", 500, 400)), null);
  assert.equal(toCandidate(page("File:Pd.jpg", "Public domain", undefined))!.author, "Wikimedia Commons");
  assert.equal(cleanAuthor('<a href="x">Foo Bar</a> (<a>talk</a>)'), "Foo Bar");
});

test("media repo pruning keeps the last days only", () => {
  const today = new Date("2026-12-11T12:00:00Z");
  assert.deepEqual(staleFolders(["20261201-aaaaaa", "20261209-bbbbbb", "20261211-cccccc", "README.md"], today), ["20261201-aaaaaa"]);
});
