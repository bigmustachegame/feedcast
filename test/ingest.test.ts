import assert from "node:assert/strict";
import { test } from "node:test";
import { licenseOk, cleanAuthor, toCandidate, creditLine, goodFraming, plausibleFootballPhoto } from "../src/photo/commons.js";
import { decodeBody, parseFeed, splitPublisher } from "../src/ingest/rss.js";
import type { FeedDef } from "../src/ingest/feeds.js";
import { staleFolders } from "../src/publish/mediaHost.js";
import type { RawItem } from "../src/types.js";
import { directLink, enrichStory, extractArticleText } from "../src/ingest/article.js";
import { expandName } from "../src/photo/subject.js";
import { isJunk, isJunkSource, filterItems } from "../src/ingest/filter.js";

const feed = (over: Partial<FeedDef> = {}): FeedDef => ({ id: "f", url: "", lang: "en", kind: "rss", trust: 5, source: "Src", ...over });

test("Google News items: publisher from <source>, suffix stripped from the title, no snippet", () => {
  const xml = `<rss><channel><item><title>Arsenal bid for Endrick - Football365</title><link>https://n/x</link><pubDate>Fri, 11 Dec 2026 11:15:34 GMT</pubDate><description>&lt;a href="x"&gt;Arsenal bid for Endrick&lt;/a&gt;</description><source url="https://f365">Football365</source></item></channel></rss>`;
  const [i] = parseFeed(xml, feed({ kind: "gnews", source: "Google News" }));
  assert.equal(i.title, "Arsenal bid for Endrick");
  assert.equal(i.source, "Football365");
  assert.equal(i.summary, "");
  assert.equal(i.publishedAt, "2026-12-11T11:15:34.000Z");
});

test("RSS: numeric timezone offsets in dates, Atom entries", () => {
  const rss = `<rss><channel><item><title>Headline</title><link>l</link><pubDate>Fri, 11 Dec 2026 18:25:14 &#x2B;0300</pubDate></item></channel></rss>`;
  assert.equal(parseFeed(rss, feed())[0].publishedAt, "2026-12-11T15:25:14.000Z");
  const atom = `<feed xmlns="http://www.w3.org/2005/Atom"><entry><title>UNITED BID!</title><link rel="alternate" href="https://yt/v"/><published>2026-12-11T10:00:30+00:00</published><media:group xmlns:media="m"><media:description>Here We Go Podcast boilerplate</media:description></media:group></entry></feed>`;
  const [y] = parseFeed(atom, feed({ kind: "youtube" }));
  assert.equal(y.link, "https://yt/v");
  assert.equal(y.summary, "", "YouTube boilerplate descriptions are ignored");
});

test("site taxonomy after | is dropped, prefix labels are dropped too", () => {
  const mk = (t: string) => parseFeed(`<rss><channel><item><title>${t}</title><link>l</link><pubDate>Fri, 11 Dec 2026 11:00:00 GMT</pubDate></item></channel></rss>`, feed())[0].title;
  assert.equal(mk("Chelsea sign Endrick on five-year deal | Transfer News | Football"), "Chelsea sign Endrick on five-year deal");
  assert.equal(mk("TRANSFER NEWS | Saka signs new Arsenal contract"), "Saka signs new Arsenal contract");
});

test("decodeBody honours the declared charset", () => {
  const bytes = Uint8Array.from([0x4d, 0x62, 0x61, 0x70, 0x70, 0xe9]); // "Mbappé" in latin1
  assert.equal(decodeBody(bytes.buffer, "application/xml; charset=iso-8859-1"), "Mbappé");
});

test("splitPublisher", () => {
  assert.deepEqual(splitPublisher("Foo bar - Sky Sports"), { title: "Foo bar", source: "Sky Sports" });
  assert.deepEqual(splitPublisher("Foo bar"), { title: "Foo bar" });
});

test("junk and stale filtering", () => {
  assert.equal(isJunk("Arsenal v Chelsea: how to watch, kick-off time and predicted line-ups"), true);
  assert.equal(isJunk("LeBron James injury update ahead of NBA clash"), true);
  assert.equal(isJunk("Premier League player ratings: who impressed"), true);
  assert.equal(isJunk("Arsenal agree fee for Zubimendi"), false);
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
  const c = toCandidate(page("File:Erling Haaland.jpg", "CC BY 4.0", '<a href="//commons.wikimedia.org/wiki/User:Zafer">Zafer</a>'))!;
  assert.equal(c.author, "Zafer");
  assert.equal(creditLine(c), "Photo: Zafer, CC BY 4.0, Wikimedia Commons");
  assert.equal(toCandidate(page("File:No author.jpg", "CC BY-SA 4.0", undefined)), null);
  assert.equal(toCandidate(page("File:Unknown.jpg", "CC BY-SA 4.0", "Unknown author")), null);
  assert.equal(toCandidate(page("File:Arsenal logo.jpg", "CC0", "x")), null);
  assert.equal(toCandidate(page("File:Nc.jpg", "CC BY-NC 4.0", "x")), null);
  assert.equal(toCandidate(page("File:Tiny.jpg", "CC BY 4.0", "x", 500, 400)), null);
  assert.equal(toCandidate(page("File:Pd.jpg", "Public domain", undefined))!.author, "Wikimedia Commons");
  assert.equal(cleanAuthor('<a href="x">Foo Bar</a> (<a>talk</a>)'), "Foo Bar");
});

test("media repo pruning keeps the last days only", () => {
  const today = new Date("2026-12-11T12:00:00Z");
  assert.deepEqual(staleFolders(["20261201-aaaaaa", "20261209-bbbbbb", "20261211-cccccc", "README.md"], today), ["20261201-aaaaaa"]);
});

test("scraper and foreign-script publishers are dropped", () => {
  assert.equal(isJunkSource("懂球帝"), true);
  assert.equal(isJunkSource("Demokratis.co.id"), true);
  assert.equal(isJunkSource("gadget.qoo10.co.id"), true);
  for (const ok of ["Sky Sports", "BBC Sport", "Mirror.co.uk", "Goal.com", "The Athletic", "Football.London", "L'Équipe"]) assert.equal(isJunkSource(ok), false, ok);
});

test("photo framing: portraits and editor-cropped files only", () => {
  assert.equal(goodFraming({ title: "Erling Haaland 2023 (cropped).jpg", width: 3000, height: 2000 }), true);
  assert.equal(goodFraming({ title: "Kylian Mbappe portrait.jpg", width: 3000, height: 2000 }), true);
  assert.equal(goodFraming({ title: "Player X.jpg", width: 2000, height: 2600 }), true);
  assert.equal(goodFraming({ title: "Robertlewandowskiatchicagofire.jpg", width: 3000, height: 2000 }), false);
  assert.equal(goodFraming({ title: "Robert Lewandowski full body.jpg", width: 1153, height: 2048 }), false);
});

test("content-free items are junk: squads, line-ups, live blogs, ratings, previews, quizzes", () => {
  for (const t of [
    "Official: Real Madrid squad for the La Liga game against Osasuna",
    "Arsenal squad list vs Chelsea revealed",
    "Man Utd v Palace: confirmed line-ups and team news",
    "Predicted line-up: how Liverpool could line up",
    "Starting XI: Barcelona team to face Malaga",
    "England name 26-man World Cup squad",
    "Man City 3 Chelsea 3 LIVE: reaction",
    "LIVE: Premier League transfer news as it happens",
    "Premier League player ratings",
    "Match preview: Spurs v Villa",
    "How to watch Arsenal v Chelsea",
    "Football quiz: name the Arsenal signings",
    "Premier League talking points and what we learned this weekend",
  ]) assert.equal(isJunk(t), true, t);
  for (const t of [
    "Real Madrid interested in Haaland",
    "Arsenal agree €60m fee for Zubimendi",
    "Mbappé ruled out for three weeks",
    "Barcelona put six past Malaga",
    "Liverpool and Alonso: the squad rebuild begins",
  ]) assert.equal(isJunk(t), false, t);
});

test("name search rejects look-alike results: old paintings, undated non-football files", () => {
  assert.equal(plausibleFootballPhoto({ title: "Portret van Admiraal Jan Willem de Winter.jpg", description: "painting", date: "1820" }), false);
  assert.equal(plausibleFootballPhoto({ title: "Someone de Winter.jpg", description: "A man at a conference", date: undefined }), false);
  assert.equal(plausibleFootballPhoto({ title: "Dani Olmo France v Spain 7.24.26-176 (cropped).jpg", description: "UEFA match", date: undefined }), true);
  assert.equal(plausibleFootballPhoto({ title: "Leon de Winter Frankfurter Buchmesse 2013.JPG", description: "Dutch writer at the book fair", date: "2013-10-10" }), false, "recent but not football");
  assert.equal(plausibleFootballPhoto({ title: "Koni De Winter 2024.jpg", description: "AC Milan player in training", date: "2024-05-01" }), true);
  const page = { title: "File:Portret van Admiraal de Winter.jpg", imageinfo: [{ url: "u", thumburl: "t", descriptionurl: "d", width: 3000, height: 2000, mime: "image/jpeg", extmetadata: { LicenseShortName: { value: "CC0" }, Artist: { value: "Rijksmuseum" } } }] };
  assert.equal(toCandidate(page), null, "paintings and museum prints are rejected by title");
});

test("surname-only subjects are expanded only with the full name the source writes", () => {
  const src = "- [BBC] Fermin Lopez and Gabriel Jesus both score twice as Barcelona beat Malaga\n- [Sky] Jesus scores double";
  assert.equal(expandName("Jesus", src), "Gabriel Jesus");
  assert.equal(expandName("Gabriel Jesus", src), "Gabriel Jesus");
  assert.equal(expandName("Haaland", "- [Sky] Haaland wants Barcelona"), null);
  assert.equal(expandName("Silva", "- [Sky] Bernardo Silva and David Silva"), null, "two different full names: ambiguous");
});

test("article text: JSON-LD, <article> paragraphs, boilerplate stripped, capped", () => {
  const para = (n: number) => `Paragraph ${n} says that Arsenal have agreed a fee for the Spanish midfielder and that talks continue over personal terms.`;
  const ld = `<html><script type="application/ld+json">{"@graph":[{"@type":"NewsArticle","articleBody":"${[1, 2, 3, 4].map(para).join(" ")}"}]}</script><body><p>nav</p></body></html>`;
  assert.match(extractArticleText(ld)!, /Paragraph 1 .*Paragraph 4/);
  const html = `<html><nav><p>Home | Sport | Football headlines and more links here</p></nav><article><p>${para(1)}</p><p>Sign up to our newsletter for the latest football news every day.</p><p>${para(2)}</p><p>${para(3)}</p><p>${para(4)}</p></article><aside><p>Related stories: something long enough to look like a paragraph here.</p></aside></html>`;
  const t = extractArticleText(html)!;
  assert.match(t, /Paragraph 2/);
  assert.doesNotMatch(t, /newsletter|Related stories|Home \|/);
  const big = `<article>${Array.from({ length: 200 }, (_, i) => `<p>${para(i)}</p>`).join("")}</article>`;
  assert.ok(extractArticleText(big)!.length <= 4000);
  assert.equal(extractArticleText("<article><p>Too short to be an article.</p></article>"), undefined);
});

test("direct publisher links only: Google News, YouTube and video pages are not fetched", async () => {
  assert.equal(directLink("https://www.bbc.co.uk/sport/football/articles/abc"), true);
  assert.equal(directLink("https://news.google.com/rss/articles/CBMi123?oc=5"), false);
  assert.equal(directLink("https://www.youtube.com/watch?v=x"), false);
  assert.equal(directLink("https://www.bbc.co.uk/sport/football/videos/abc"), false);
  // Fetch failures fall back to the snippet: enrichStory returns undefined and leaves the story untouched.
  const failing = (async () => { throw new Error("boom"); }) as unknown as typeof fetch;
  const lead: RawItem = { id: "1", feedId: "f", title: "t", summary: "s", link: "https://www.bbc.co.uk/sport/x", source: "BBC", lang: "en", publishedAt: "2026-12-12T10:00:00Z", trust: 9, kind: "rss" };
  const story = { key: "k", lead, items: [lead], score: 80, reasons: [], clubs: [], tagHint: "news" as const };
  assert.equal(await enrichStory(story, failing), undefined);
  assert.equal(lead.body, undefined);
});
