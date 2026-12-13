// Optional voiceover for Reels with Piper (https://github.com/OHF-Voice/piper1-gpl): open-source, offline, free.
// Install: `pip install piper-tts` (binary `piper`). The voice model (~63 MB) is downloaded from Hugging Face
// (rhasspy/piper-voices) on first use into PIPER_MODEL_DIR and is not committed.
// Never fatal: speak() returns null on any problem and the Reel is rendered silent.

import { execFile } from "node:child_process";
import { existsSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PIPER } from "../config.js";
import type { Logger } from "../publish/http.js";
import { probeDuration } from "./ffmpeg.js";

export interface SpokenClip {
  path: string;
  durationSec: number;
}

/** "en_GB-alan-medium" -> rhasspy/piper-voices/en/en_GB/alan/medium/en_GB-alan-medium.onnx */
export function voiceUrl(voice: string, ext: ".onnx" | ".onnx.json"): string {
  const m = /^([a-z]{2})_([A-Z]{2})-(.+)-([a-z_]+)$/.exec(voice);
  if (!m) throw new Error(`bad Piper voice name "${voice}" (expected e.g. en_GB-alan-medium)`);
  const [, lang, region, name, quality] = m;
  return `https://huggingface.co/rhasspy/piper-voices/resolve/main/${lang}/${lang}_${region}/${name}/${quality}/${voice}${ext}`;
}

async function download(url: string, dest: string): Promise<void> {
  const res = await fetch(url, { redirect: "follow" });
  if (!res.ok) throw new Error(`download ${url}: HTTP ${res.status}`);
  const tmp = `${dest}.part`;
  writeFileSync(tmp, Buffer.from(await res.arrayBuffer()));
  renameSync(tmp, dest);
}

/** Path of the voice model, downloading it once. */
export async function ensureVoiceModel(voice = PIPER.voice, dir = PIPER.modelDir): Promise<string> {
  mkdirSync(dir, { recursive: true });
  const model = join(dir, `${voice}.onnx`);
  const cfg = `${model}.json`;
  if (!existsSync(cfg)) await download(voiceUrl(voice, ".onnx.json"), cfg);
  if (!existsSync(model)) await download(voiceUrl(voice, ".onnx"), model);
  return model;
}

/** Text as it should be read: sentence-final punctuation so the voice falls at the end, no markup. */
export function speechText(text: string): string {
  const t = text.replace(/\s+/g, " ").replace(/[#@]/g, "").trim();
  return /[.!?]$/.test(t) ? t : `${t}.`;
}

function runPiper(model: string, text: string, out: string): Promise<void> {
  const bin = PIPER.bin || "piper";
  return new Promise((resolveRun, reject) => {
    const child = execFile(bin, ["-m", model, "-f", out, "--length-scale", "0.92"], { timeout: 60_000 }, (err, _o, stderr) => {
      if (err) reject(new Error(`piper failed: ${String(stderr || err.message).trim().slice(-300)}`));
      else resolveRun();
    });
    child.stdin?.end(text + "\n");
  });
}

/** Speaks `text` into `outWav`. Returns the clip, or null when Piper or the voice is unavailable (logged). */
export async function speak(text: string, outWav: string, log: Logger): Promise<SpokenClip | null> {
  try {
    const model = await ensureVoiceModel();
    await runPiper(model, speechText(text), outWav);
    return { path: outWav, durationSec: await probeDuration(outWav) };
  } catch (err) {
    log.warn(`voice: ${(err as Error).message}; rendering the Reel without voiceover`);
    return null;
  }
}
