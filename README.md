# futbolpage

Automated English-language football news page for Instagram, **@swapsfootball ("Swaps Football")**: international, transfer-led, written like a news app (plain, neutral, sourced). Built to run for $0 on GitHub Actions.

The page reports football news **citing the source** ("Fabrizio Romano reports ...", "Source: The Athletic"). It writes its own summaries of facts. It never copies anyone's images, graphics, posts or branding, never impersonates a journalist, and never publishes betting content.

Brand name, handle, accent color and tag labels live in [`brand/brand.json`](brand/brand.json).

## How a run works

```
feeds (32) -> filter -> cluster -> score -> dedupe -> pick 1-2 -> LLM card -> photo -> render -> Instagram -> commit state/
```

| Step | Module | What happens |
|---|---|---|
| Ingest | `src/ingest/rss.ts`, `feeds.ts` | RSS/Atom only (no X/Twitter, no scraping, no paid APIs). Parsed with fast-xml-parser, Google News run sequentially with one 429 retry. A dead feed never stops a run. |
| Filter | `src/ingest/filter.ts` | Drops betting/gambling/odds/casino/sponsor-promo items (title, snippet **and** publisher name), content-free items (squad lists, line-ups, starting XI, team news, live blogs, ratings, previews, quizzes, how-to-watch), other sports, scraper/foreign-script publishers that Google News mixes in, items older than 8 h. |
| Article text | `src/ingest/article.ts` | For the story being written, the article page is fetched (direct publisher links only; Google News redirects, YouTube and video pages are not) and its main text (JSON-LD `articleBody`, else `<article>`/`<p>`, boilerplate stripped, max 4,000 chars, 8 s timeout) joins the SOURCE block. Any failure falls back to the snippet. A story whose sources add fewer than 6 words beyond the lead headline is skipped before the LLM is called. |
| Cluster | `src/ingest/cluster.ts` | Same story from several outlets becomes one story. Greedy against the cluster lead (no chaining), needs shared distinctive words (names), not just a shared club. |
| Score | `src/ingest/score.ts`, `data/lexicon.ts` | Official +35, agreed/medical +22, injury +14, coach change +14, bid/interest +10, elite club +16 (major +8), star name +12, Fabrizio Romano +20 (other known reporters +8), fee >= 20M/50M, source trust, extra outlets, freshness (<1h +12). A bare match report gets -8, stories with no news signal -15. Keyword rules are scored per item (best item counts) so words from unrelated items of a cluster cannot add up. |
| Dedupe | `src/ingest/select.ts`, `state/seen.json`, `state/published.json` | Item hash seen before = skip. A new story that matches a story published in the last 72 h (even re-worded, even by other outlets) = skip. Daily cap per UTC calendar day. |
| Write | `src/write/*` | Gemini Flash (free tier) first, Cloudflare Workers AI llama-3.3-70b as fallback, `--mock-llm` for local tests. Strict JSON, validated, one retry with the validator's complaints. Gemini 503/429/500: retry the same model once after about 5 s, then a second model on the same key (`GEMINI_FALLBACK_MODEL`, default `gemini-flash-lite-latest`); only then does it count as a technical failure (story retried next run). |
| Photo | `src/photo/*` | Wikimedia Commons only, CC BY / CC BY-SA / CC0 / public domain, author required for CC BY. Person's own Commons category first, then a name-checked search. **Every post needs a photo**: if no suitable one exists the story is skipped and the next one is tried (the typographic card renderer is kept for previews only and refuses to render a post). Only used when the headline names that person (surname); a surname-only subject is looked up under the full name the source writes for them. Name-search results must also look like football photos (football words, not before 2000). Photos from 2021 on win outright, newer ranks higher, and a file whose name, description or categories mention the player's club ranks higher; older photos are used only when nothing newer exists (logged as a WARNING). |
| Render | `src/render/card.ts` | satori + resvg + sharp, 1080x1350 JPEG, about 1 s per card, no browser. |
| Publish | `src/publish/*` | Image goes to a separate public media repo (jsDelivr URL, raw.githubusercontent fallback), then Graph API container, poll, `media_publish`. Crash recovery via `state/inflight.json`. |
| State | `src/state/*` | JSON files in `state/`, committed after each run with rebase + retry (5 attempts). |

### Style: a news app, not a fan page

Headlines state the fact in plain order (who, did what, with whom), max 70 characters:

```
Good: Real Madrid interested in Haaland
      Arsenal agree €60m fee for Zubimendi
      Barcelona open talks with Olmo over new contract
      Mbappé ruled out for three weeks
Bad:  Man City star gets Spanish hook!      Bombshell!
      You won't believe ...                 Shock move
```

The prompt (`src/write/prompt.ts`) teaches this with examples, and `src/write/style.ts` enforces it in code: no `!`, no question headlines, no em or en dashes, no hype words (shock, bombshell, stunning, huge, star, ace, giants, hook, "here we go", breaking ...), no teasers ("here's why"), no machine-sounding words (delve, pivotal, game-changer ...), no emojis, and the headline must contain a player, coach or club name that is in the source. The same tone rules apply to the summary and the question.

### The writer (grounding)

The model returns `headline`, `summary`, `question`, `tag`, `subject_person`, `subject_club`. It does **not** write hashtags or the caption. Output is checked in code (`src/write/validate.ts`, `ground.ts`):

- headline <= 70 chars, summary 1-2 sentences <= 240, one question <= 80 chars, English (checked on lower-case words only, so names like "Bayern München" cannot trip it)
- the **summary must add facts**: more than 60% of its content words in the headline, or fewer than 4 new ones, is rejected. A what-was-said story must carry one exact quote
- **every quote** (text in quotation marks) must be word for word in the source (article text included), max 160 chars
- **every number** in the generated text must appear in the source
- **every capitalised name**, including the first word of each sentence and each part of a multi-word name, must appear in the source unless it is a common English word ("The", "According" ...). `subject_person` must be written exactly like that in the source and match the person in the headline
- no betting content (same filter as ingest)
- `subject_person` must appear in the source before it is used to look up a photo
- tags are policed against the source: `OFFICIAL` needs a real announcement in one source item ("officially announced", "OFFICIAL:", "completes signing"), `TRANSFER` needs advanced-deal wording (agreed, medical, personal terms, close to signing), `INJURY` needs injury wording, `MATCH` needs a result. Otherwise the tag is downgraded (never upgraded): official -> transfer -> report, injury/match -> news. Tags: TRANSFER, OFFICIAL, REPORT (interest, bids, talks, claims), INJURY, MATCH, NEWS.

A rejected card is retried once with the complaints, then the next provider is tried, then the story is dropped (and remembered as rejected, so no quota is wasted on it again). Technical failures (quota, network) are not remembered: the story is tried again next run.

This is a heuristic guard, not proof of truth. Google News gives headlines without snippets, so cards stay short and attributed. A human should still skim the page now and then.

### Quality guards (found in live posts)

- **Listing pages and youth junk** (`isListingPage`, `src/ingest/filter.ts`): "X - Confirmed Transfers", transfer lists, "all transfers", 3-word headlines from a bare-domain publisher, and U15-U23 / amateur / regional football are dropped at ingest, unless a major club is named (Arsenal U21 is fine).
- **Clustering** needs two specific words (first name + surname) or one shared person plus one more word; generic words (transfers, confirmed, league, board, message ...) never join items.
- **Repeats** (`src/ingest/repeat.ts`): before the LLM call, a lead headline naming someone posted in the last 18 h is skipped; after the writer, the same `subject_person` within 18 h is skipped unless the new tag is official, transfer or injury and differs from the earlier tag; the same club + tag within 6 h is skipped. `state/published.json` records `subjectPerson`, `subjectClub` and `tag` for this.
- **Source names**: a bare domain is mapped to the outlet name (`www.footballtransfers.com` -> FootballTransfers) or stripped of www and TLD (`src/ingest/source.ts`). The summary may credit only the outlet printed in the source line, or the named reporter (`src/write/attribution.ts`); the prompt names that outlet explicitly.
- **Summary must add something**: vague words (regarding, transfers, board, message, plans, situation, update, future, decision ...) do not count as new, and the summary needs one concrete new fact (a name, number, quote or time not in the headline).
- **Headlines** may not say "player", "midfielder", "target" ... instead of the person's name.

### Caption (built in code)

```
<headline>

<summary>

<question> Tell us in the comments and follow for every transfer update.

#RealMadrid #ErlingHaaland #LaLiga #transfernews #football

Source: Football365 · Fabrizio Romano
Photo: Jacek Stanislawek (CC BY-SA 4.0)
```

Exactly 5 hashtags, picked in code from verified data and never from the LLM, in slot order: club, player or coach, league or competition, a topic tag by card tag (transfer/report `#transfernews`, injury `#injurynews`, match `#matchday`, official `#transfers`, news `#footballnews`), then `#football`. An empty slot takes the second club, then `#soccer` and similar generic tags. Never a duplicate, never a tag unrelated to the story. The source line and photo credit come from feed data and sit at the very bottom, after the hashtags; the credit is compact (`Photo: Author (License)`, licence attribution still requires it). The photo credit lives in the caption only; the card itself shows just the source line. The `ig-caption` lint passes (tags are below the fold; `TAG PLACEMENT` has no complaint about the trailing source line).

`PHOTO_LICENSES` (repo variable, default `CC0,PD,CC-BY,CC-BY-SA`) limits the allowed photo licences. `CC0,PD` uses only no-attribution photos and omits the credit line.

### Threads cross-post

After the Instagram post succeeds, the same card is posted to Threads through the official API (`graph.threads.net`): create an `IMAGE` container (`image_url` = the same jsDelivr URL Instagram used, plus `text`), poll until `FINISHED`, `threads_publish`, fetch the permalink. Instagram always goes first. Threads is strictly non-fatal: any failure is logged and stored as `threads.error` in `state/published.json` next to the Instagram record, and never fails the run, blocks Instagram or the state commit. Without `THREADS_ACCESS_TOKEN` and `THREADS_USER_ID` it skips with one log line. `--dry-run` prints the Threads calls with the token masked.

Text (max 500 characters, `buildThreadsText`): headline, summary, question, at most one topic tag (the club; Threads allows one), then the source line and photo credit last. The summary is trimmed first (at a sentence or word end); if it would drop under 60 characters the photo credit is dropped first, then the tag, then the question. The headline and the source line are never cut.

**Token refresh** (`.github/workflows/threads-token-refresh.yml`, weekly): Threads long-lived tokens last 60 days and are refreshed with `GET https://graph.threads.net/refresh_access_token?grant_type=th_refresh_token&access_token=...` (the token must be at least 24 h old). A refreshed token cannot be written back into a GitHub secret without a personal access token with secrets scope (`GH_SECRETS_PAT`), so the refresh job instead stores the new token **encrypted** (AES-256-GCM, key from the `THREADS_TOKEN_KEY` secret) in `state/threads-token.json` and commits it like any state file. The news run uses that stored token when it decrypts and belongs to the current `THREADS_ACCESS_TOKEN` secret; pasting a new `THREADS_ACCESS_TOKEN` automatically wins over a stale stored one. No PAT, no extra write permission.

Meta side: in the Meta app add the "Access the Threads API" use case with `threads_basic` and `threads_content_publish`, add the Threads account as a Threads tester (Roles) and accept the invite in Threads (Settings > Account > Website permissions > Invites), then generate a long-lived user token in the app's Threads settings and note the Threads user id.

### Reels (off by default)

Repository variable `REELS_MODE`: empty or `off` = images only (default), `top` = the first story published in each run goes out as a Reel, `all` = every story. A Reel is a 1080x1920 template (`src/render/reel.ts`): full-bleed Commons photo with a slow zoom, tag pill and logo, headline line by line, summary, a lime progress bar and a "follow" end beat (about 7.5 s, H.264/AAC, kept out of the Instagram UI safe zones). Text layers are rendered once with satori/resvg and animated by ffmpeg (`ffmpeg-static`, or `ffmpeg` on PATH), about 10 s per Reel. `reel.mp4` and a 9:16 `cover.jpg` are pushed next to `card.jpg` in the media repo (`reel.mp4` is pruned after one day). Instagram gets `media_type=REELS` (`share_to_feed`, `cover_url`), polled until `FINISHED` (4 min limit); Threads gets the same video as a `VIDEO` post. If the render or the Reel container fails before `media_publish`, the story is published as the normal image post instead; once `media_publish` was sent there is no fallback (no double post, the next run reconciles). `state/published.json` records `format: "reel" | "image"`. No new Reel starts after 270 s of a run (`REELS_START_BUDGET_SEC`), the rest are images.

Photo framing: the main face is found with OpenCV YuNet (`src/render/face_detect.py`, model committed in `assets/models/`, `pip install opencv-python-headless`; needs `python3`, or set `FACE_PYTHON`). The photo is placed so the face is centred, the eyes sit at 30-34 % of the frame height, the whole head clears the logo row (hair at least 265 px from the top), the chin stays above the headline block (the face is never rendered smaller than 250 px, so a 4-line headline may overlap the chin a little) and source pixels are enlarged at most 1.6x. A photo without enough headroom is scaled down and the gap is filled with a blurred, darkened extension of its own edge. The Ken Burns zoom (1.00 to 1.07) is anchored on the face. No face or no OpenCV: the attention crop. Check with `npx tsx scripts/sample-framing.ts <outDir> <photo>[::headline] ...`.

Optional voiceover: `REEL_VOICE=on` adds a female voice. Engine `TTS_ENGINE=kokoro` (default; [Kokoro](https://github.com/thewh1teagle/kokoro-onnx), open weights, Apache-2.0, CPU, pip `kokoro-onnx`, voice `TTS_VOICE`, default `af_heart`, UK option `bf_emma`) with [Piper](https://github.com/OHF-Voice/piper1-gpl) (`en_GB-cori-high`, `PIPER_VOICE`) as fallback and a silent Reel as last resort; models are downloaded once into `.cache/` (not committed, cached in CI). What is spoken is not the on-screen text: the writer adds an optional `voiceover` to the card (2-3 broadcast-English sentences, at most 45 words, validated with the summary's grounding rules; a bad one is dropped, never the card). Without it the script is built from the tag word ("Official.", "Injury news.", "Transfer news.", "Full time."), the headline as a sentence, and the summary. The script is cut at sentences and commas, each chunk is synthesized separately and joined with explicit pauses (350 ms after the tag word, 250 ms at commas, 450 ms between sentences, 600 ms before "Follow Swaps Football for more."), scores and "Utd"/"vs"/money are normalised for pronunciation. The on-screen headline and summary appear with the first and the following spoken sentences, and the clip is stretched to the speech (max 20 s). A music bed is used only if you put your own `*.mp3` / `*.m4a` into `brand/audio/` (20 dB under the voice). Design samples: `npx tsx scripts/sample-reels.ts <outDir> [postId ...]` (reads cards from `out/`; `SAMPLE_VOICES=heart:af_heart,emma:bf_emma` adds voiced versions).

### Visual design

Dark background (`#0B0D10`), one electric-lime accent (`#B8FF2C`) for every tag pill, the headline highlight and the handle. Layout: "SWAPS FOOTBALL" wordmark top left, tag pill top right, big **Bebas Neue** headline with the subject's surname in the accent color, **Figtree** summary, source line, `@swapsfootball`. With a photo, the picture fills the top and fades into the dark. Without one: a typographic card in the club's colors (pinstripes + giant club word). No crests, logos, Getty/press photos or AI faces. Photos must be portrait-ish or editor-cropped (distant action shots leave the player a speck behind the headline).

Fonts (both SIL OFL 1.1, licenses next to them in `assets/fonts/`): Bebas Neue Regular, and Figtree Medium/SemiBold/Bold (static instances cut from the variable font). Netflix Sans (the 433 look-alike) is proprietary and is not used. Preview: `npx tsx scripts/sample-cards.ts` writes `out/samples/`.

## Feeds (tested 2026-12-12)

Working and used (32; the 13 added 2026-12-13 are Football365, FourFourTwo, Sporting News soccer, GiveMeSport, Planet Football, Football Fancast, Inside Futbol, Football España, SportsMole, TEAMtalk, CaughtOffSide, The Sun football and Metro football): Google News RSS searches (Fabrizio Romano, official signings, Premier League, La Liga clubs, Serie A / Bundesliga / Ligue 1, Champions League / World Cup), Fabrizio Romano YouTube channel (`UCX1em-uaFMS02Rrk_Bowyng`), BBC Sport football, Sky Sports football and Premier League, ESPN soccer, The Guardian football and transfer window, The Athletic soccer, CBS Sports soccer, Football Italia, football.london, Mirror football and Daily Mail football (trust 3, tabloid). `guardian-transfers` and `yt-romano` are slow feeds; they only matter when fresh.

Tried and left out: the earlier Turkish feeds (dropped with the pivot), marca, telegraph, 90min, independent, uefa and goal.com (no working RSS), X/Twitter (ToS). Google News answers HTTP 429 when hit in bursts, so those feeds run one by one with a retry and may occasionally fail; the run continues. See `DEAD_FEEDS` in `src/ingest/feeds.ts`.

Check feeds any time: `npm run feeds:check` (health per feed + top-scored stories).

## Cadence

`.github/workflows/run.yml` runs every hour (cron `17 * * * *`, UTC). Each run publishes at most 2 stories (the 2nd only if its score >= 75 and it is about a different club), max 30 per UTC day, and nothing when nothing is newsworthy (score < 60, items older than 8 h are ignored). Tunable with repository variables `MIN_SCORE`, `SECOND_MIN_SCORE`, `MAX_PER_RUN`, `MAX_PER_DAY`, `MAX_AGE_HOURS`. Typecheck and tests run in `.github/workflows/ci.yml` on push, not in the hourly run.

A run takes about 1-2 minutes (npm ci with cache about 20 s, no browser). **Make this repo public**: Actions minutes are unlimited for public repos, and the code contains no secrets. On a private repo, 24 runs/day x ~1.5 min x 30 = ~1100 of the 2000 free minutes.

## Setup

1. **Repo**: create a GitHub repo for this code (public recommended), push it.
2. **Media repo**: create a second small **public** repo (e.g. `swapsfootball-media`) with a `main` branch (add any README). Add a write-enabled **deploy key** to it (Settings > Deploy keys). It only ever holds the last 3 days of cards, as a single commit (force-pushed each time, so it never grows).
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
| Secret | `THREADS_USER_ID`, `THREADS_ACCESS_TOKEN` (optional, Threads cross-post) |
| Secret | `THREADS_TOKEN_KEY` (any long random string; encrypts the refreshed Threads token in `state/`) |
| Variable | `MEDIA_REPO` = `owner/swapsfootball-media` |
| Variable | `GEMINI_FALLBACK_MODEL`, `PHOTO_LICENSES` (optional) |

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

`--dry-run` uses real feeds and real Wikimedia, prints each Instagram request instead of sending it, and keeps its state in `.dryrun/` (seeded from `state/`), so a second dry run shows the dedupe. `--reset-dry` forgets it. Cards land in `out/<date>-<id>/card.jpg` with a `post.json` explaining the decision. `--mock-llm` builds the card from the source headline and snippet (it does not rewrite hype, so clickbait source headlines fail the validator and are skipped); it exists to test the plumbing and layout, not wording. For a dry run with more cards, lower the bar: `SECOND_MIN_SCORE=60 npx tsx scripts/run.ts --dry-run --mock-llm --reset-dry --max 8`.

Other flags: `--max N`, `--min-score N`, `--commit` (what the workflow uses).

## State and recovery

`state/seen.json` (item hashes, 7 days), `state/published.json` (last 600 posts), `state/inflight.json` (only while posting). A run that dies after `media_publish` leaves an `inflight` marker; the next run looks at the account's last 10 posts, records the post if it is live, otherwise clears the marker. If the Instagram lookup itself fails, the run stops with the marker kept (never double-posts).

## Legal and safety notes

- Source text is used for facts only; the output is newly written English with attribution. Review your own risk appetite for news-summary pages.
- Photos: only Wikimedia Commons files under CC BY, CC BY-SA, CC0 or public domain, with the author and license in the caption ("Photo: <author> (<license>)"). Other licenses are rejected in code (`src/photo/commons.ts`, tested). A wrong-person photo is worse than none, so a photo is used only when the person's full name came from the source text, the headline names that person, and the name matched a Commons category or a file whose name/description contains every part of the name.
- Betting: filtered at ingest (including publisher names) and again on the generated text. The filter is deliberately broad (any mention of "sponsor", "odds", "bahis" ...).
- The page never uses Fabrizio Romano's photo, graphics or wording. His name appears only as an attributed source, and "here we go" is a banned word in generated text. Tag labels can be changed in `brand/brand.json` (`tagLabels`).
