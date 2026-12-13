// Design check for the Reel template: renders Reels from cards already in out/ (post.json + photo.jpg), no feeds, no LLM.
//   npx tsx scripts/sample-reels.ts <outDir> [postId ...]
// Env: SAMPLE_VOICES="heart:af_heart,emma:bf_emma" also writes <id>-voice-<label>.mp4 per voice (Kokoro voice names;
// KOKORO_PYTHON must point at a python with kokoro-onnx). Without it only the silent version is written.
import { copyFileSync, existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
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

// Hand-written spoken scripts for stored cards that have no `voiceover` field (grounded in the caption and source text).
const HAND_VOICEOVER: Record<string, string> = {
  "20261212-08f07f": "Inter have dropped Yann Bisseck from the squad to face Torino, as punishment for a late night car crash. The defender was unhurt after crashing his Lamborghini.",
  "20261212-821280": "Mauricio Pochettino has revealed Manchester United's main transfer focus, as the club look ahead to January. The Argentine is also understood to have held private talks with Sir Jim Ratcliffe in London this week.",
};

// SAMPLE_VOICES="heart:af_heart,emma:bf_emma,heart-fallback:af_heart:fallback": label:voice[:fallback]. ":fallback" ignores the voiceover
// so the script is built from tag, headline and summary.
const voices = (process.env.SAMPLE_VOICES ?? "").split(",").filter(Boolean).map((v) => v.split(":") as [string, string, string?]);
const variants: { label: string; voice?: string; fallback?: boolean }[] = [{ label: "" }, ...voices.map(([label, voice, mode]) => ({ label: `-voice-${label}`, voice, fallback: mode === "fallback" }))];
const scriptsFile = resolve(outDir, "scripts.txt");
const scriptLines: string[] = [];

for (const id of posts) {
  const post = JSON.parse(readFileSync(resolve(root, id, "post.json"), "utf8"));
  const surname = String(post.card.subjectPerson ?? "").split(/\s+/).slice(-1)[0] || undefined;
  const voiceover: string | undefined = post.card.voiceover ?? HAND_VOICEOVER[id];
  for (const v of variants) {
    const dir = resolve(outDir, "work", `${id}${v.label}`);
    const r = await renderReel(
      { tag: post.card.tag, headline: post.card.headline, summary: post.card.summary, highlight: surname, photoPath: post.photo.localPath, brand, voice: !!v.voice, ttsVoice: v.voice, voiceover: v.fallback ? undefined : voiceover },
      dir,
      consoleLogger,
      id,
    );
    copyFileSync(r.path, resolve(outDir, `${id}${v.label}.mp4`));
    console.log(`${id}${v.label}: ${r.durationSec.toFixed(2)} s, ${(r.bytes / 1024).toFixed(0)} KB, ${(r.renderMs / 1000).toFixed(1)} s render, voiced=${r.voiced}`);
    if (r.voiced) scriptLines.push(`${id}${v.label}.mp4  [${v.voice}, ${v.fallback || !voiceover ? "fallback script" : "voiceover field"}]`, `  ${r.spokenText}`, "");
  }
}
if (scriptLines.length) {
  // keep the entries of earlier runs (one run per sample set), replace those of the files written now
  const fresh = new Set(scriptLines.filter((l) => l.endsWith("]") || l.includes(".mp4  [")).map((l) => l.split("  [")[0]));
  const old = existsSync(scriptsFile) ? readFileSync(scriptsFile, "utf8").split("\n\n").filter((b) => b.trim() && !fresh.has(b.split("  [")[0])) : [];
  writeFileSync(scriptsFile, [...old, scriptLines.join("\n").trim()].join("\n\n") + "\n");
}
