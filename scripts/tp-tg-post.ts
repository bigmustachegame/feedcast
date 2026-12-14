// Sends finished @transferpacks reels to the owner's Telegram (Bot API, a private chat with the owner's own bot) so they can be posted by hand
// on Instagram: one video message (tap, Save to Photos), the cover image (set it in Instagram's Edit cover), then the caption as its own text
// message (long-press, Copy). Nothing is
// published anywhere; the Telegram message id is recorded in state/transferpacks.json so a reel is sent once (tp-tg-post.yml runs this).
//
//   TP_TG_BOT_TOKEN=... TP_TG_CHAT_ID=... npx tsx scripts/tp-tg-post.ts [--no-commit]
//   TP_TG_POST_IDS="20261214-tpc57509" sends those posts again; empty or "pending" = every reel of the last 3 days not sent yet, oldest first.
//
// Without TP_TG_CHAT_ID the chat is taken from the latest private message sent to the bot (the owner sends /start once) and printed.
import "../src/transferpacks/env.js";

import { resolve } from "node:path";
import { REPO_ROOT } from "../src/config.js";
import { consoleLogger } from "../src/publish/http.js";
import { MEDIA_KEEP_VIDEO_DAYS, publicMediaUrl } from "../src/publish/mediaHost.js";
import { commitState } from "../src/state/commit.js";
import { sameDeal, TpStore } from "../src/transferpacks/state.js";
import type { PostRecord } from "../src/transferpacks/types.js";

const log = consoleLogger;
const API = "https://api.telegram.org";

type TgPost = PostRecord & { tg?: { at: string; messageId?: number; error?: string } };

/** Reels to send: the ids given, or "pending" = the last days' reels with no Telegram message, one per reel and one per deal, oldest first. */
export function pickTgPosts(posts: TgPost[], input: string, now = new Date()): TgPost[] {
  const ids = input.split(/[\s,]+/).filter(Boolean);
  if (ids.length && !(ids.length === 1 && ids[0] === "pending")) {
    return ids.map((id) => {
      const rec = posts.find((p) => p.id === id);
      if (!rec) throw new Error(`no post ${JSON.stringify(id.slice(0, 40))} in state`);
      return rec;
    });
  }
  const since = now.getTime() - MEDIA_KEEP_VIDEO_DAYS * 86_400_000;
  const live = posts
    .filter((p) => !p.deleted && !/-c\d+$/.test(p.id) && Date.parse(p.postedAt) >= since)
    .sort((a, b) => Date.parse(a.postedAt) - Date.parse(b.postedAt));
  // a repeat of a deal already in the list (the same transfer posted twice) is not sent again
  const firsts = live.filter((p, i) => !live.slice(0, i).some((q) => sameDeal(q.key, p.key) || (p.mediaId && q.mediaId === p.mediaId)));
  return firsts.filter((p) => !p.tg?.messageId);
}

/** File name of a reel on the phone: player(s) and buying club, e.g. kim-min-jae-fenerbahce.mp4. */
export function reelFileName(rec: TgPost, all: TgPost[]): string {
  const pack = all.filter((p) => p.id.startsWith(`${rec.id}-c`)).map((p) => p.player);
  const words = [rec.player, ...pack, rec.toClub].join(" ");
  const slug = words.normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/ı/g, "i").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  return `${slug || rec.id}.mp4`;
}

async function tg(token: string, method: string, body: FormData | Record<string, unknown>): Promise<any> {
  const init: RequestInit = body instanceof FormData
    ? { method: "POST", body }
    : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) };
  const r = await fetch(`${API}/bot${token}/${method}`, { ...init, signal: AbortSignal.timeout(120_000) });
  const j: any = await r.json().catch(() => ({}));
  if (!j.ok) throw new Error(`telegram ${method}: ${j.description ?? `HTTP ${r.status}`}`);
  return j.result;
}

async function findChat(token: string): Promise<string> {
  const updates: any[] = await tg(token, "getUpdates", { allowed_updates: ["message"] });
  const chat = [...updates].reverse().map((u) => u.message?.chat).find((c) => c?.type === "private");
  if (!chat) throw new Error("no chat: open the bot in Telegram and send /start, then run again");
  log.info(`telegram chat id ${chat.id} (set it as the TP_TG_CHAT_ID variable)`);
  return String(chat.id);
}

async function main(): Promise<number> {
  const token = (process.env.TP_TG_BOT_TOKEN ?? "").trim();
  if (!token) throw new Error("TP_TG_BOT_TOKEN not set");
  const chatId = (process.env.TP_TG_CHAT_ID ?? "").trim() || (await findChat(token));
  const store = new TpStore(resolve(REPO_ROOT, "state"));
  const posts = store.state.posts as TgPost[];
  const todo = pickTgPosts(posts, (process.env.TP_TG_POST_IDS ?? "").trim() || "pending");
  log.info(`telegram: ${todo.length} reel(s)${todo.length ? `: ${todo.map((p) => p.id).join(" ")}` : ""}`);
  let failed = 0;
  let done = 0;
  for (const rec of todo) {
    const base = rec.id.replace(/-c\d+$/, "");
    const pack = posts.filter((p) => p.id.startsWith(`${base}-c`)).map((p) => p.player);
    try {
      const res = await fetch(publicMediaUrl(`${base}/reel.mp4`), { signal: AbortSignal.timeout(120_000) });
      if (!res.ok) throw new Error(`reel download HTTP ${res.status}`);
      const form = new FormData();
      form.set("chat_id", chatId);
      form.set("caption", `${[rec.player, ...pack].join(" + ")}: ${rec.fromClub} → ${rec.toClub}`);
      form.set("supports_streaming", "true");
      form.set("video", new Blob([await res.arrayBuffer()], { type: "video/mp4" }), reelFileName(rec, posts));
      const msg = await tg(token, "sendVideo", form);
      // the reel's cover (the pack): Instagram picks a mid-video frame (the silhouette) unless the cover is set from the camera roll
      const cover = await fetch(publicMediaUrl(`${base}/cover.jpg`), { signal: AbortSignal.timeout(60_000) });
      if (cover.ok) {
        const pf = new FormData();
        pf.set("chat_id", chatId);
        pf.set("caption", "Kapak: Instagram'da Kapağı düzenle, Film rulosundan ekle");
        pf.set("photo", new Blob([await cover.arrayBuffer()], { type: "image/jpeg" }), reelFileName(rec, posts).replace(/\.mp4$/, "-kapak.jpg"));
        await tg(token, "sendPhoto", pf);
      } else log.warn(`${rec.id}: cover download HTTP ${cover.status}, video sent without it`);
      await tg(token, "sendMessage", { chat_id: chatId, text: rec.caption, reply_to_message_id: msg.message_id });
      for (const p of posts) if (p.id === rec.id || p.id.startsWith(`${base}-c`)) p.tg = { at: new Date().toISOString(), messageId: msg.message_id };
      store.save();
      done++;
      log.info(`${rec.id}: sent to Telegram`);
    } catch (err) {
      failed++;
      log.warn(`${rec.id}: FAILED: ${(err as Error).message.replace(token, "***")}`);
    }
  }
  if (done && !process.argv.includes("--no-commit")) commitState(REPO_ROOT, `transferpacks Telegram ${todo.slice(0, done + failed).map((p) => p.id).join(" ")}`);
  return failed ? 1 : 0;
}

if (process.argv[1] && /tp-tg-post\.[tj]s$/.test(process.argv[1])) main().then((c) => process.exit(c), (err) => (console.error((err as Error).message), process.exit(1)));
