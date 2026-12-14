// Read-only stats for recent TransferPacks posts: Instagram, Threads, Facebook and YouTube numbers per post, plus account-level
// Threads followers. Prints a table to the log; changes nothing. Each platform's error is printed in its cell, never thrown.
import { readFileSync } from "node:fs";
import { ytCredsFromEnv, YT_TOKEN_URL, YT_VIDEOS_URL } from "../src/transferpacks/youtube.js";
import { FB_GRAPH } from "../src/transferpacks/facebook.js";

type Post = { id: string; player: string; toClub: string; postedAt: string; mediaId?: string; deleted?: boolean;
  threads?: { id?: string }; fb?: { id?: string }; yt?: { id?: string } };

const env = process.env;
const days = Number(env.TP_STATS_DAYS || 3);

async function getJson(url: string, init?: RequestInit): Promise<any> {
  const r = await fetch(url, init);
  const j: any = await r.json().catch(() => ({}));
  if (!r.ok || j.error) throw new Error(j.error?.message ?? j.error_description ?? `HTTP ${r.status}`);
  return j;
}
const metricMap = (j: any): Record<string, number> =>
  Object.fromEntries((j.data ?? []).map((m: any) => [m.name, m.values?.[0]?.value ?? m.total_value?.value ?? 0]));
const short = (e: unknown) => `ERR ${(e as Error).message}`.slice(0, 90);

async function ig(id: string): Promise<string> {
  const tok = env.TP_IG_ACCESS_TOKEN ?? "";
  const host = tok.startsWith("EAA") ? "https://graph.facebook.com/v27.0" : "https://graph.instagram.com/v27.0";
  try {
    const m = metricMap(await getJson(`${host}/${id}/insights?metric=views,reach,likes,comments,shares,saved,ig_reels_avg_watch_time&access_token=${tok}`));
    return `views ${m.views} reach ${m.reach} likes ${m.likes} cmt ${m.comments} shr ${m.shares} save ${m.saved} avgWatch ${((m.ig_reels_avg_watch_time ?? 0) / 1000).toFixed(1)}s`;
  } catch (e) { return short(e); }
}
async function threads(id: string): Promise<string> {
  try {
    const m = metricMap(await getJson(`https://graph.threads.net/v1.0/${id}/insights?metric=views,likes,replies,reposts,quotes&access_token=${env.TP_THREADS_ACCESS_TOKEN}`));
    return `views ${m.views} likes ${m.likes} replies ${m.replies} reposts ${m.reposts}`;
  } catch (e) { return short(e); }
}
async function fb(id: string): Promise<string> {
  try {
    const j = await getJson(`${FB_GRAPH}/${id}/video_insights?access_token=${env.TP_FB_PAGE_TOKEN}`);
    const m = metricMap(j);
    const keys = ["fb_reels_total_plays", "blue_reels_play_count", "post_impressions_unique", "post_video_avg_time_watched", "post_video_likes_by_reaction_type"];
    return keys.filter((k) => k in m).map((k) => `${k.replace(/^(fb_|blue_|post_)/, "")} ${typeof m[k] === "object" ? JSON.stringify(m[k]) : m[k]}`).join(" ") || `metrics: ${Object.keys(m).join(",")}`;
  } catch (e) { return short(e); }
}
async function ytAll(ids: string[]): Promise<Record<string, string>> {
  const creds = ytCredsFromEnv(env);
  if (!creds || !ids.length) return {};
  try {
    const t = await getJson(YT_TOKEN_URL, { method: "POST", body: new URLSearchParams({ client_id: creds.clientId, client_secret: creds.clientSecret, refresh_token: creds.refreshToken, grant_type: "refresh_token" }) });
    const j = await getJson(`${YT_VIDEOS_URL}?part=statistics,status&id=${ids.join(",")}`, { headers: { Authorization: `Bearer ${t.access_token}` } });
    return Object.fromEntries((j.items ?? []).map((v: any) => [v.id,
      `views ${v.statistics?.viewCount ?? 0} likes ${v.statistics?.likeCount ?? 0} cmt ${v.statistics?.commentCount ?? 0} ${v.status?.privacyStatus} madeForKids ${v.status?.madeForKids} upload ${v.status?.uploadStatus}`]));
  } catch (e) { return Object.fromEntries(ids.map((i) => [i, short(e)])); }
}

async function main() {
  const state = JSON.parse(readFileSync("state/transferpacks.json", "utf8"));
  const since = Date.now() - days * 86_400_000;
  const posts: Post[] = state.posts.filter((p: Post) => !p.deleted && !/-c\d+$/.test(p.id) && Date.parse(p.postedAt) >= since);
  const yt = await ytAll(posts.map((p) => p.yt?.id).filter((x): x is string => !!x));
  for (const p of posts) {
    console.log(`\n== ${p.id} ${p.postedAt.slice(0, 16)} ${p.player} -> ${p.toClub}`);
    console.log(`  IG      ${p.mediaId ? await ig(p.mediaId) : "-"}`);
    console.log(`  Threads ${p.threads?.id ? await threads(p.threads.id) : "-"}`);
    console.log(`  FB      ${p.fb?.id ? await fb(p.fb.id) : "-"}`);
    console.log(`  YT      ${p.yt?.id ? (yt[p.yt.id] ?? "not returned") : "-"}`);
  }
  try {
    const t = await getJson(`https://graph.threads.net/v1.0/me/threads_insights?metric=followers_count,views&access_token=${env.TP_THREADS_ACCESS_TOKEN}`);
    console.log(`\nThreads account: ${JSON.stringify(metricMap(t))}`);
  } catch (e) { console.log(`\nThreads account: ${short(e)}`); }
  try {
    const host = (env.TP_IG_ACCESS_TOKEN ?? "").startsWith("EAA") ? "https://graph.facebook.com/v27.0" : "https://graph.instagram.com/v27.0";
    const a = await getJson(`${host}/${env.TP_IG_USER_ID}?fields=followers_count,media_count&access_token=${env.TP_IG_ACCESS_TOKEN}`);
    console.log(`IG account: followers ${a.followers_count} media ${a.media_count}`);
  } catch (e) { console.log(`IG account: ${short(e)}`); }
}
main();
