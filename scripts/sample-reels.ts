// Design check for the Reel template: renders Reels from cards already in out/ (post.json + photo.jpg), no feeds, no LLM.
//   npx tsx scripts/sample-reels.ts <outDir> [postId ...]      (env REEL_VOICE=on also writes a -voice version)
import { copyFileSync, existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { REPO_ROOT } from "../src/config.js";
import { consoleLogger } from "../src/publish/http.js";
import { loadBrand } from "../src/render/card.js";
import { renderReel } from "../src/render/reel.js";

const [outArg, ...ids] = process.argv.slice(2);
if (!outArg) throw new Error("usage: sample-reels.ts <outDir> [postId ...]");
const outDir = resolve(outArg);
const brand = loadBrand();
const root = resolve(REPO_ROOT, "out");
const posts = ids.length ? ids : readdirSync(root).filter((d) => existsSync(resolve(root, d, "post.json")));

for (const id of posts) {
  const post = JSON.parse(readFileSync(resolve(root, id, "post.json"), "utf8"));
  const surname = String(post.card.subjectPerson ?? "").split(/\s+/).slice(-1)[0] || undefined;
  for (const voice of process.env.REEL_VOICE === "on" ? [false, true] : [false]) {
    const dir = resolve(outDir, `${id}${voice ? "-voice" : ""}`);
    const r = await renderReel({ tag: post.card.tag, headline: post.card.headline, summary: post.card.summary, highlight: surname, photoPath: post.photo.localPath, brand, voice }, dir, consoleLogger, id);
    copyFileSync(r.path, resolve(outDir, `${id}${voice ? "-voice" : ""}.mp4`));
    console.log(`${id}${voice ? " (voice)" : ""}: ${r.durationSec.toFixed(2)} s, ${(r.bytes / 1024).toFixed(0)} KB, ${(r.renderMs / 1000).toFixed(1)} s render, voiced=${r.voiced}`);
  }
}
