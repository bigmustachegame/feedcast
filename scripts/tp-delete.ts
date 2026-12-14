// Takes a published @transferpacks post down on every platform and marks it deleted in state/transferpacks.json (the tp-delete.yml dispatch runs this).
//
//   TP_DELETE_POST_ID=20261214-tp8cd6bb TP_IG_ACCESS_TOKEN=... npx tsx scripts/tp-delete.ts [--no-commit]
//
// TP_DELETE_POST_ID: the post id in state/transferpacks.json. Per platform the result is logged (deleted = verified gone, failed, skipped) and one failing platform never
// stops the others. The record is marked `deleted` whatever the results (the post is meant to be gone: a deleted post no longer blocks posting the deal again),
// with the per-platform results kept in it, so what must still be removed by hand stays visible. Exit code 1 only when the post id is unknown.
// The first import maps TP_IG_* onto the Instagram config: keep it first.
import "../src/transferpacks/env.js";

import { resolve } from "node:path";
import { IG, REPO_ROOT, THREADS } from "../src/config.js";
import { consoleLogger } from "../src/publish/http.js";
import { commitState } from "../src/state/commit.js";
import { deletePost, type DeleteCreds } from "../src/transferpacks/delete.js";
import { fbCredsFromEnv } from "../src/transferpacks/facebook.js";
import { STATE_FILE, TpStore } from "../src/transferpacks/state.js";
import { ytCredsFromEnv } from "../src/transferpacks/youtube.js";

const log = consoleLogger;

export function credsFromEnv(env: NodeJS.ProcessEnv = process.env): DeleteCreds {
  const tpThreads = (env.TP_THREADS_ACCESS_TOKEN ?? "").trim();
  return {
    ig: IG.token ? { base: `${IG.host}/${IG.apiVersion}`, token: IG.token } : undefined,
    threads: tpThreads ? { base: `${THREADS.host}/${THREADS.apiVersion}`, token: tpThreads } : undefined,
    fb: fbCredsFromEnv(env) ?? undefined,
    yt: ytCredsFromEnv(env) ?? undefined,
  };
}

async function main(): Promise<number> {
  const id = (process.env.TP_DELETE_POST_ID ?? "").trim();
  if (!/^[0-9]{8}-tp[0-9a-f]{6}(-r\d+)?(-c\d+)?$/.test(id)) throw new Error(`not a post id: ${JSON.stringify(id.slice(0, 40))}`);
  const store = new TpStore(resolve(REPO_ROOT, "state"));
  const rec = store.state.posts.find((p) => p.id === id);
  if (!rec) throw new Error(`no post ${id} in state/${STATE_FILE}`);
  log.info(`deleting ${rec.id}: ${rec.player} ${rec.fromClub} -> ${rec.toClub} (instagram ${rec.mediaId || "-"}, threads ${rec.threads?.id ?? "-"}, facebook ${rec.fb?.id ?? "-"}, youtube ${rec.yt?.id ?? "-"})`);
  const results = await deletePost(rec, credsFromEnv(), { log });
  store.markDeleted(id, { at: new Date().toISOString(), results });
  store.save();
  const failed = results.filter((r) => r.status === "failed");
  for (const r of failed) log.warn(`MANUAL: ${r.platform} ${r.id ?? ""} is still up: ${r.detail}`);
  if (!process.argv.includes("--no-commit")) commitState(REPO_ROOT, `transferpacks post ${id} deleted`);
  return 0;
}

if (process.argv[1] && /tp-delete\.[tj]s$/.test(process.argv[1])) main().then((c) => process.exit(c), (err) => (console.error((err as Error).message), process.exit(1)));
