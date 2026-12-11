# futbolpage

Automated Turkish-language football news page for Instagram (433-style cards, transfer-news focused), built to run for $0 on GitHub Actions.

Why: Fabrizio Romano's account is blocked in Turkey, so Turkish fans miss his transfer scoops. This page reports transfer and football news **in Turkish, citing the source** ("Fabrizio Romano'ya göre...", "Kaynak: The Athletic"). It writes its own summaries of facts. It never copies anyone's images, graphics, posts or branding, never impersonates a journalist, and never publishes betting content.

Placeholders to replace before going live: brand name "Transfer Hattı" and handle "@yourhandle" in [`brand/brand.json`](brand/brand.json).

## How a run works

```
feeds (22) -> filter -> cluster -> score -> dedupe -> pick 1-2 -> LLM card -> photo -> render -> Instagram -> commit state/
```

| Step | Module | What happens |
|---|---|---|
| Ingest | `src/ingest/rss.ts`, `feeds.ts` | RSS/Atom only (no X/Twitter, no scraping, no paid APIs). Parsed with fast-xml-parser, windows-1254 decoded, Google News run sequentially with one 429 retry. A dead feed never stops a run. |
| Filter | `src/ingest/filter.ts` | Drops betting/gambling/odds/casino/sponsor-promo items (title, snippet **and** publisher name), junk formats (live-stream guides, line-ups, quizzes), other sports, items older than 12 h. |
| Cluster | `src/ingest/cluster.ts` | Same story from several outlets becomes one story. Greedy against the cluster lead (no chaining), needs shared distinctive words (names), not just a shared club. |
| Score | `src/ingest/score.ts`, `data/lexicon.ts` | "here we go" +45, announced/signed +35, agreed/medical +22, bid/interest +10, big Turkish club +25, big European club +10, Fabrizio Romano +20, fee >= 20M/50M, source trust, extra outlets, freshness. Non-transfer news gets -15. Keyword rules are scored per item (best item counts) so words from unrelated items of a cluster cannot add up. |
| Dedupe | `src/ingest/select.ts`, `state/seen.json`, `state/published.json` | Item hash seen before = skip. A new story that matches a story published in the last 72 h (even re-worded, even by other outlets) = skip. Daily cap per Turkey calendar day. |
| Write | `src/write/*` | Gemini Flash (free tier) first, Cloudflare Workers AI llama-3.3-70b as fallback, `--mock-llm` for local tests. Strict JSON, validated, one retry with the validator's complaints. |
| Photo | `src/photo/*` | Wikimedia Commons only, CC BY / CC BY-SA / CC0 / public domain, author required for CC BY. Person's own Commons category first, then a name-checked search. |
| Render | `src/render/card.ts` | satori + resvg + sharp, 1080x1350 JPEG, about 1 s per card, no browser. |
| Publish | `src/publish/*` | Image goes to a separate public media repo (jsDelivr URL, raw.githubusercontent fallback), then Graph API container, poll, `media_publish`. Crash recovery via `state/inflight.json`. |
| State | `src/state/*` | JSON files in `state/`, committed after each run with rebase + retry (5 attempts). |

### The writer (grounding)

The prompt tells the model to use only facts in the SOURCE block, to attribute claims, and to write original Turkish. Then the output is checked in code (`src/write/validate.ts`, `ground.ts`):

- headline <= 70 chars, summary 1-2 sentences <= 240, caption <= 3 sentences plus a final question, 3-5 hashtags, no emojis in headline/summary, no links/@, Turkish (not English)
- **every number** in the generated text must appear in the source
- **every capitalised name** in mid-sentence must appear in the source (Turkish suffixes handled)
- no betting content (same filter as ingest)
- `subject_person` must appear in the source before it is used to look up a photo
- tags are policed: `RESMİ` only if a single source item contains a real announcement ("officially announced", "imzaladı", "OFFICIAL:"), `HERE WE GO` only if the source itself says "here we go". Otherwise the tag is downgraded.

A rejected card is retried once with the complaints, then the next provider is tried, then the story is dropped (and remembered as rejected, so no quota is wasted on it again). Technical failures (quota, network) are not remembered: the story is tried again next run.

The source credit line ("Kaynak: Football365 · Fabrizio Romano") and the photo credit are built from feed data in code, never by the LLM.

This is a heuristic guard, not proof of truth. The source text is mostly headlines (Google News gives no snippet), so cards stay short and attributed ("X'e göre ... iddia edildi"). A human should still skim the page now and then.

### Caption

```
<LLM caption: <= 3 sentences + question>

Kaynak: Football365 · Fabrizio Romano
Foto: Zafer, CC BY 4.0, Wikimedia Commons

#arsenal #transfer #endrick
```

Max 5 hashtags (Instagram limit since Dec 2025). The photo credit is also printed small on the card.

### Visual design

Dark 433-like card: left accent bar in the club's color, tag pill (SON DAKİKA red, RESMİ green, HERE WE GO / TRANSFER yellow, İDDİA orange, GÜNDEM grey), huge Anton headline (Turkish-aware uppercase, auto-sized so the longest word fits), Barlow summary, source line, handle. With a photo: the picture fills the top and fades into the dark. Without one: a typographic card in the club colors (pinstripes + giant club name). No crests, logos, Getty/press photos or AI faces. Fonts (Anton, Barlow) are SIL OFL, in `assets/fonts/`. Preview: `npx tsx scripts/sample-cards.ts` writes `out/samples/`.

## Feeds (tested 2026-12-11)

Working and used (22): Google News RSS searches ("Fabrizio Romano", "Fabrizio Romano" "here we go", transfer official, Galatasaray / Fenerbahçe / Beşiktaş / Trabzonspor transfer, transfer resmen açıkladı), Fabrizio Romano YouTube channel (`UCX1em-uaFMS02Rrk_Bowyng`, @FabrizioRomanoYT), BBC Sport football, Sky Sports football (`/rss/11095`), ESPN soccer, The Guardian football, The Athletic soccer, football.london, Anadolu Ajansı spor, Habertürk spor, A Spor, Sabah spor, CNN Türk spor (timestamps are local time labelled GMT, corrected), Sporx (windows-1254), Sözcü spor (mixed, football-filtered).

Tried and left out: BBC transfers feed (empty), TRT Spor (404), Fotomaç (stale 2025 items), Goal.com (404), NTV Spor and Fanatik (HTML, no RSS), Milliyet (404), Mirror transfers and Transfermarkt news (work, but tabloid speculation / no snippets), X/Twitter (ToS). Google News answers HTTP 429 when hit in bursts, so those feeds run one by one with a retry and may occasionally fail; the run continues.

Check feeds any time: `npm run feeds:check` (health per feed + top-scored stories).

## Cadence

`.github/workflows/run.yml` runs every 2 hours from 07:07 to 21:07 Turkey time (cron `7 4-18/2 * * *` UTC = 8 runs/day). Each run publishes at most 2 stories (the 2nd only if its score >= 75 and it is about a different club), max 8 per Turkey day, and nothing when nothing is newsworthy (score < 55). Tunable with repository variables `MIN_SCORE`, `SECOND_MIN_SCORE`, `MAX_PER_RUN`, `MAX_PER_DAY`, `MAX_AGE_HOURS`.

A run takes about 1-2 minutes (npm ci with cache about 20 s, no browser). **Make this repo public**: Actions minutes are unlimited for public repos, and the code contains no secrets. On a private repo, 8 runs/day x ~2 min x 30 = ~500 of the 2000 free minutes.

## Setup

1. **Repo**: create a GitHub repo for this code (public recommended), push it.
2. **Media repo**: create a second small **public** repo (e.g. `futbolpage-media`) with a `main` branch (add any README). Add a write-enabled **deploy key** to it (Settings > Deploy keys). It only ever holds the last 3 days of cards, as a single commit (force-pushed each time, so it never grows).
3. **Instagram**: a professional account connected through the Meta app / system user (same setup as the other page): `IG_ACCESS_TOKEN` (EAA... never expires) and `IG_USER_ID`.
4. **LLM keys**: `GEMINI_API_KEY` from https://aistudio.google.com/apikey (free). Cloudflare is optional: `CF_ACCOUNT_ID` and `CF_API_TOKEN` (Workers AI). Its 10k neurons/day are shared with other pages, so it is only called when Gemini fails.
5. **GitHub settings** (Settings > Secrets and variables > Actions):

| Kind | Name |
|---|---|
| Secret | `IG_ACCESS_TOKEN` |
| Secret | `IG_USER_ID` |
| Secret | `MEDIA_REPO_DEPLOY_KEY` (private key of the deploy key, whole text) |
| Secret | `GEMINI_API_KEY` |
| Secret | `CF_ACCOUNT_ID` (optional fallback) |
| Secret | `CF_API_TOKEN` (optional fallback) |
| Variable | `MEDIA_REPO` = `owner/futbolpage-media` |

6. Run the workflow manually once with **dry_run = true** (prints every Instagram request, sends nothing), then enable the schedule.

Set the repo's Actions workflow permissions to "Read and write" (the run pushes `state/` to `main`; the workflow already requests `contents: write`).

## Local use

```bash
npm ci
cp .env.example .env              # only needed for real keys
npm run feeds:check               # which feeds work, what scores highest
npx tsx scripts/run.ts --dry-run --mock-llm   # full pipeline, no keys, nothing sent
npx tsx scripts/run.ts --dry-run              # same with the real LLM (needs GEMINI_API_KEY or CF_*)
npm test && npm run typecheck
```

`--dry-run` uses real feeds and real Wikimedia, prints each Instagram request instead of sending it, and keeps its state in `.dryrun/` (seeded from `state/`), so a second dry run shows the dedupe. `--reset-dry` forgets it. Cards land in `out/<date>-<id>/card.jpg` with a `post.json` explaining the decision. `--mock-llm` only writes from Turkish sources and its text is a crude template; it exists to test the plumbing and layout, not wording.

Other flags: `--max N`, `--min-score N`, `--no-photos`, `--commit` (what the workflow uses).

## State and recovery

`state/seen.json` (item hashes, 7 days), `state/published.json` (last 600 posts), `state/inflight.json` (only while posting). A run that dies after `media_publish` leaves an `inflight` marker; the next run looks at the account's last 10 posts, records the post if it is live, otherwise clears the marker. If the Instagram lookup itself fails, the run stops with the marker kept (never double-posts).

## Legal and safety notes

- Source text is used for facts only; the output is newly written Turkish with attribution. Review your own risk appetite for news-summary pages.
- Photos: only Wikimedia Commons files under CC BY, CC BY-SA, CC0 or public domain, with the author and license printed on the card and in the caption. Other licenses are rejected in code (`src/photo/commons.ts`, tested). A wrong-person photo is worse than none, so a photo is used only when the person's name came from the source text and matched a Commons category or a file whose name/description contains every part of the name.
- Betting: filtered at ingest (including publisher names) and again on the generated text. The filter is deliberately broad (any mention of "sponsor", "odds", "bahis" ...).
- The page never uses Fabrizio Romano's photo, graphics or wording. His name appears only as an attributed source. The `HERE WE GO` pill is used only when a source quotes that phrase, and its label can be changed in `brand/brand.json` (`tagLabels`).
