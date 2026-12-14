// Sets the closed-pack cover as the YouTube thumbnail of already published @transferpacks Shorts (the tp-yt-thumb.yml dispatch runs this; the OAuth refresh token only exists as GitHub secrets).
//
//   TP_YT_CLIENT_ID=... TP_YT_CLIENT_SECRET=... TP_YT_REFRESH_TOKEN=... YT_THUMB_VIDEOS="SNnK5LJ7Xio VIDEO2" npx tsx scripts/tp-yt-thumb.ts
//
// YT_THUMB_VIDEOS: video ids separated by spaces, commas or newlines. `id` = the cover of the post in state/transferpacks.json whose yt.id is that video (media repo
// <postId>/cover.jpg, needs MEDIA_REPO); `id=https://.../cover.jpg` gives the cover URL explicitly. After each set the thumbnails YouTube now reports (videos.list) are logged.
// Exit code 1 when any video failed.
import { resolve } from "node:path";
import { REPO_ROOT } from "../src/config.js";
import { consoleLogger } from "../src/publish/http.js";
import { publicMediaUrl } from "../src/publish/mediaHost.js";
import { STATE_FILE, TpStore } from "../src/transferpacks/state.js";
import { setYoutubeThumbnail, ytAccessToken, ytCredsFromEnv, YT_TIMEOUT, YT_VIDEOS_URL } from "../src/transferpacks/youtube.js";

const log = consoleLogger;

/** `id` or `id=coverUrl` tokens; the id alphabet is the YouTube one. */
export function parseThumbJobs(raw: string): { id: string; coverUrl?: string }[] {
  return raw
    .split(/[\s,]+/)
    .filter(Boolean)
    .map((tok) => {
      const eq = tok.indexOf("=");
      const id = eq < 0 ? tok : tok.slice(0, eq);
      if (!/^[A-Za-z0-9_-]{6,20}$/.test(id)) throw new Error(`not a YouTube video id: ${JSON.stringify(id.slice(0, 30))}`);
      const coverUrl = eq < 0 ? undefined : tok.slice(eq + 1);
      if (coverUrl !== undefined && !/^https:\/\//.test(coverUrl)) throw new Error(`cover URL of ${id} must be https`);
      return { id, coverUrl };
    });
}

/** Cover URL of the post whose YouTube id is `videoId` (pack posts have a `-cN` record id suffix; the files live under the reel id). */
export function coverUrlFromState(posts: { id: string; yt?: { id?: string } }[], videoId: string, urlOf: (remotePath: string) => string = (p) => publicMediaUrl(p)): string {
  const rec = posts.find((p) => p.yt?.id === videoId);
  if (!rec) throw new Error(`no post with yt.id ${videoId} in state/${STATE_FILE}`);
  return urlOf(`${rec.id.replace(/-c\d+$/, "")}/cover.jpg`);
}

async function main(): Promise<number> {
  const jobs = parseThumbJobs(process.env.YT_THUMB_VIDEOS ?? "");
  if (!jobs.length) throw new Error("YT_THUMB_VIDEOS is empty");
  const creds = ytCredsFromEnv();
  if (!creds) throw new Error("TP_YT_CLIENT_ID / TP_YT_CLIENT_SECRET / TP_YT_REFRESH_TOKEN not set");
  const posts = new TpStore(resolve(REPO_ROOT, "state")).state.posts;
  const token = await ytAccessToken({ creds, log });
  // channel state: longUploadsStatus "allowed" = phone-verified (custom thumbnails need it); "eligible" / "disallowed" = not verified
  try {
    const res = await fetch("https://www.googleapis.com/youtube/v3/channels?part=status&mine=true", { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(YT_TIMEOUT.api) });
    const st = ((await res.json().catch(() => ({}))) as any)?.items?.[0]?.status;
    log.info(`channel status: HTTP ${res.status} longUploadsStatus=${st?.longUploadsStatus ?? "?"} isLinked=${st?.isLinked ?? "?"} privacyStatus=${st?.privacyStatus ?? "?"}`);
  } catch (err) {
    log.warn(`channel status check failed: ${(err as Error).message}`);
  }
  let failed = 0;
  for (const j of jobs) {
    try {
      const coverUrl = j.coverUrl ?? coverUrlFromState(posts, j.id);
      log.info(`${j.id}: cover ${coverUrl}`);
      await setYoutubeThumbnail(j.id, token, { log, coverUrl });
      const res = await fetch(`${YT_VIDEOS_URL}?part=snippet&id=${j.id}`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(YT_TIMEOUT.api) });
      const thumbs = ((await res.json().catch(() => ({}))) as any)?.items?.[0]?.snippet?.thumbnails ?? {};
      for (const [name, t] of Object.entries<any>(thumbs)) log.info(`${j.id}: videos.list thumbnail ${name} ${t.width}x${t.height} ${t.url}`);
    } catch (err) {
      failed++;
      log.warn(`${j.id}: FAILED: ${(err as Error).message}`);
    }
  }
  return failed ? 1 : 0;
}

if (process.argv[1] && /tp-yt-thumb\.[tj]s$/.test(process.argv[1])) main().then((c) => process.exit(c), (err) => (console.error((err as Error).message), process.exit(1)));
