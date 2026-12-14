// Clears the "altered or synthetic content" disclosure on the @transferpacks uploads that were published with it (the tp-yt-unflag.yml dispatch runs this;
// the OAuth refresh token only exists as GitHub secrets).
//
//   TP_YT_CLIENT_ID=... TP_YT_CLIENT_SECRET=... TP_YT_REFRESH_TOKEN=... [YT_UNFLAG_VIDEOS="id1 id2"] [YT_UNFLAG_DRY=1] npx tsx scripts/tp-yt-unflag.ts
//
// Without YT_UNFLAG_VIDEOS every video of the channel's uploads playlist is checked. Videos whose status.containsSyntheticMedia is not explicitly false are updated;
// videos.update replaces the whole status part, so the other writable status fields are copied from videos.list. Exit code 1 when any update failed.
import { consoleLogger } from "../src/publish/http.js";
import { ytAccessToken, ytCredsFromEnv, YT_TIMEOUT, YT_VIDEOS_URL } from "../src/transferpacks/youtube.js";

const log = consoleLogger;
const API = "https://www.googleapis.com/youtube/v3";

/** The writable fields of status for videos.update, with the disclosure off. */
export function unflaggedStatus(st: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { privacyStatus: st.privacyStatus, containsSyntheticMedia: false };
  for (const k of ["embeddable", "license", "publicStatsViewable", "selfDeclaredMadeForKids"]) if (st[k] !== undefined) out[k] = st[k];
  if (st.privacyStatus === "private" && st.publishAt) out.publishAt = st.publishAt;
  return out;
}

async function api(token: string, path: string, init?: RequestInit): Promise<any> {
  const res = await fetch(`${API}${path}`, { ...init, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", ...(init?.headers ?? {}) }, signal: AbortSignal.timeout(YT_TIMEOUT.api) });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${JSON.stringify(body?.error?.message ?? body).slice(0, 300)}`);
  return body;
}

async function uploads(token: string): Promise<string[]> {
  const ch = await api(token, "/channels?part=contentDetails&mine=true");
  const pl = ch?.items?.[0]?.contentDetails?.relatedPlaylists?.uploads;
  if (!pl) throw new Error("no uploads playlist on the channel");
  const ids: string[] = [];
  let page = "";
  do {
    const r = await api(token, `/playlistItems?part=contentDetails&maxResults=50&playlistId=${pl}${page ? `&pageToken=${page}` : ""}`);
    for (const it of r?.items ?? []) if (it?.contentDetails?.videoId) ids.push(it.contentDetails.videoId);
    page = r?.nextPageToken ?? "";
  } while (page);
  return ids;
}

async function main(): Promise<number> {
  const creds = ytCredsFromEnv();
  if (!creds) throw new Error("TP_YT_CLIENT_ID / TP_YT_CLIENT_SECRET / TP_YT_REFRESH_TOKEN not set");
  const dry = /^(1|on|true|yes)$/i.test(process.env.YT_UNFLAG_DRY ?? "");
  const token = await ytAccessToken({ creds, log });
  const given = (process.env.YT_UNFLAG_VIDEOS ?? "").split(/[\s,]+/).filter(Boolean);
  for (const id of given) if (!/^[A-Za-z0-9_-]{6,20}$/.test(id)) throw new Error(`not a YouTube video id: ${JSON.stringify(id.slice(0, 30))}`);
  const ids = given.length ? given : await uploads(token);
  log.info(`${ids.length} video(s) to check${dry ? " (dry run)" : ""}`);
  let failed = 0;
  for (let i = 0; i < ids.length; i += 50) {
    const chunk = ids.slice(i, i + 50);
    const list = await api(token, `/videos?part=status&id=${chunk.join(",")}`);
    for (const v of list?.items ?? []) {
      const st = v.status ?? {};
      // the field is not always returned: only an explicit false counts as already clear
      if (st.containsSyntheticMedia === false) {
        log.info(`${v.id}: not flagged, skip`);
        continue;
      }
      if (dry) {
        log.info(`${v.id}: containsSyntheticMedia=${st.containsSyntheticMedia}, would clear`);
        continue;
      }
      try {
        const up = await api(token, `/videos?part=status`, { method: "PUT", body: JSON.stringify({ id: v.id, status: unflaggedStatus(st) }) });
        log.info(`${v.id}: cleared, containsSyntheticMedia=${up?.status?.containsSyntheticMedia} privacy=${up?.status?.privacyStatus}`);
      } catch (err) {
        failed++;
        log.warn(`${v.id}: FAILED: ${(err as Error).message}`);
      }
    }
  }
  return failed ? 1 : 0;
}

if (process.argv[1] && /tp-yt-unflag\.[tj]s$/.test(process.argv[1])) main().then((c) => process.exit(c), (err) => (console.error((err as Error).message), process.exit(1)));
