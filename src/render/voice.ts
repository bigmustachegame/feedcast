// Optional voiceover for Reels, free and offline.
//   1. Kokoro (default, TTS_ENGINE=kokoro): open-weights 82M model, Apache-2.0, CPU. Warm, natural female voice af_heart
//      (bf_emma = UK). pip package `kokoro-onnx`, driven by src/render/kokoro_tts.py. Model ~340 MB, downloaded once.
//   2. Piper (TTS_ENGINE=piper, also the fallback when Kokoro fails): pip package `piper-tts`, female voice en_GB-cori-high.
//   3. No voice: the Reel is rendered silent.
// Nothing here is fatal: speakSegments() returns null on any problem and the caller renders a silent Reel.
// Models are downloaded into .cache/ (gitignored, cached between CI runs), never committed.

import { execFile } from "node:child_process";
import { existsSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { KOKORO, PIPER, TTS, type TtsEngine } from "../config.js";
import type { Logger } from "../publish/http.js";
import { probeDuration } from "./ffmpeg.js";
import type { Chunk } from "./script.js";

export interface SpokenClip {
  path: string;
  durationSec: number;
}

export interface Segment {
  key: string;
  chunks: Chunk[];
}

export type Spoken = Record<string, SpokenClip>;

async function download(url: string, dest: string): Promise<void> {
  const res = await fetch(url, { redirect: "follow" });
  if (!res.ok) throw new Error(`download ${url}: HTTP ${res.status}`);
  const tmp = `${dest}.part`;
  writeFileSync(tmp, Buffer.from(await res.arrayBuffer()));
  renameSync(tmp, dest);
}

const NUMBER_WORDS = ["nil", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"];
const numWord = (n: number) => (n < NUMBER_WORDS.length ? NUMBER_WORDS[n] : String(n));

/** Scores as a commentator says them: 6-0 "six nil", 2-1 "two one", 1-1 "one all". */
function spokenScore(a: number, b: number): string {
  if (a === b) return a === 0 ? "nil nil" : `${numWord(a)} all`;
  return `${numWord(a)} ${numWord(b)}`;
}

/**
 * Text as it should be read. Only what a voice gets wrong is changed: "Man Utd" to "Man United", "vs" to "versus", scores,
 * money ("£42m" to "42 million pounds"), hashtags and mentions dropped. A final full stop is added unless the chunk ends in
 * punctuation (a comma chunk keeps its comma so the voice leans into the pause).
 */
export function speechText(text: string): string {
  let t = text
    .replace(/\s+/g, " ")
    .replace(/[#@]/g, "")
    .replace(/\bUtd\b/g, "United")
    // Outlet names like "Turkish-football" or "Football-Italia" are read as two words.
    .replace(/\b([A-Za-z]{3,})-([A-Za-z]{3,})\b/g, (_m, a: string, b: string) => `${a} ${b[0].toUpperCase()}${b.slice(1)}`)
    .replace(/\bvs\.?(?=\s)/gi, "versus")
    .replace(/\b(\d{1,2})\s?[-\u2013]\s?(\d{1,2})\b/g, (_m, a: string, b: string) => spokenScore(Number(a), Number(b)))
    .replace(/([£€$])(\d+(?:\.\d+)?)\s?(bn|m|k)\b/gi, (_m, cur: string, n: string, unit: string) => {
      const scale = { bn: "billion", m: "million", k: "thousand" }[unit.toLowerCase() as "bn" | "m" | "k"];
      const money = { "£": "pounds", "€": "euros", $: "dollars" }[cur]!;
      return `${n} ${scale} ${money}`;
    })
    .trim();
  if (!/[.!?,]$/.test(t)) t += ".";
  return t;
}

// --- Kokoro -----------------------------------------------------------------------------------------------------------

/** The Kokoro voice to use: TTS_VOICE when Kokoro is the chosen engine, else the default. */
export const kokoroVoice = (override?: string) => override || (TTS.engine === "kokoro" && TTS.voice ? TTS.voice : KOKORO.defaultVoice);

export async function ensureKokoroModel(dir = KOKORO.modelDir): Promise<{ model: string; voices: string }> {
  mkdirSync(dir, { recursive: true });
  const model = join(dir, "kokoro-v1.0.onnx");
  const voices = join(dir, "voices-v1.0.bin");
  if (!existsSync(voices)) await download(KOKORO.voicesUrl, voices);
  if (!existsSync(model)) await download(KOKORO.modelUrl, model);
  return { model, voices };
}

const here = new URL(".", import.meta.url).pathname;

async function runKokoro(segments: Segment[], dir: string, voice: string): Promise<Spoken> {
  const { model, voices } = await ensureKokoroModel();
  const jobs = segments.map((s) => ({ key: s.key, out: join(dir, `voice-${s.key}.wav`), chunks: s.chunks.map((c) => ({ text: speechText(c.text), pause: c.pauseMs / 1000 })) }));
  const req = JSON.stringify({ model, voices, voice, speed: KOKORO.speed, segments: jobs.map((j) => ({ out: j.out, chunks: j.chunks })) });
  await new Promise<void>((resolveRun, reject) => {
    const child = execFile(KOKORO.python, [join(here, "kokoro_tts.py")], { timeout: 120_000, maxBuffer: 8 * 1024 * 1024 }, (err, _o, stderr) => {
      if (err) reject(new Error(`kokoro failed: ${String(stderr || err.message).trim().split("\n").slice(-3).join(" | ").slice(0, 300)}`));
      else resolveRun();
    });
    child.stdin?.end(req);
  });
  const out: Spoken = {};
  for (const j of jobs) out[j.key] = { path: j.out, durationSec: await probeDuration(j.out) };
  return out;
}

// --- Piper ------------------------------------------------------------------------------------------------------------

/** "en_GB-cori-high" -> rhasspy/piper-voices/en/en_GB/cori/high/en_GB-cori-high.onnx */
export function voiceUrl(voice: string, ext: ".onnx" | ".onnx.json"): string {
  const m = /^([a-z]{2})_([A-Z]{2})-(.+)-([a-z_]+)$/.exec(voice);
  if (!m) throw new Error(`bad Piper voice name "${voice}" (expected e.g. en_GB-cori-high)`);
  const [, lang, region, name, quality] = m;
  return `https://huggingface.co/rhasspy/piper-voices/resolve/main/${lang}/${lang}_${region}/${name}/${quality}/${voice}${ext}`;
}

export const piperVoice = () => (TTS.engine === "piper" && TTS.voice ? TTS.voice : PIPER.voice);

/** Path of the Piper voice model, downloading it once. */
export async function ensureVoiceModel(voice = piperVoice(), dir = PIPER.modelDir): Promise<string> {
  mkdirSync(dir, { recursive: true });
  const model = join(dir, `${voice}.onnx`);
  const cfg = `${model}.json`;
  if (!existsSync(cfg)) await download(voiceUrl(voice, ".onnx.json"), cfg);
  if (!existsSync(model)) await download(voiceUrl(voice, ".onnx"), model);
  return model;
}

function runPiperOnce(model: string, text: string, out: string): Promise<void> {
  const bin = PIPER.bin || "piper";
  return new Promise((resolveRun, reject) => {
    const child = execFile(bin, ["-m", model, "-f", out, "--length-scale", "1.0", "--sentence-silence", "0.45"], { timeout: 60_000 }, (err, _o, stderr) => {
      if (err) reject(new Error(`piper failed: ${String(stderr || err.message).trim().slice(-300)}`));
      else resolveRun();
    });
    child.stdin?.end(text + "\n");
  });
}

async function runPiper(segments: Segment[], dir: string): Promise<Spoken> {
  const model = await ensureVoiceModel();
  const entries = await Promise.all(
    segments.map(async (s) => {
      const out = join(dir, `voice-${s.key}.wav`);
      await runPiperOnce(model, s.chunks.map((c) => speechText(c.text)).join(" "), out);
      return [s.key, { path: out, durationSec: await probeDuration(out) }] as const;
    }),
  );
  return Object.fromEntries(entries);
}

// --- entry point ------------------------------------------------------------------------------------------------------

/**
 * Speaks every segment into `dir` with the chosen engine, then the other one. Returns null when no engine works (logged).
 * `voice` overrides the voice of the first engine (used for review samples).
 */
export async function speakSegments(segments: Segment[], dir: string, log: Logger, voice?: string): Promise<Spoken | null> {
  mkdirSync(dir, { recursive: true });
  const order: TtsEngine[] = TTS.engine === "piper" ? ["piper", "kokoro"] : ["kokoro", "piper"];
  for (const engine of order) {
    try {
      const spoken = engine === "kokoro" ? await runKokoro(segments, dir, kokoroVoice(engine === order[0] ? voice : undefined)) : await runPiper(segments, dir);
      log.info(`voice: ${engine} ${engine === "kokoro" ? kokoroVoice(engine === order[0] ? voice : undefined) : piperVoice()}`);
      return spoken;
    } catch (err) {
      log.warn(`voice: ${engine}: ${(err as Error).message}${engine === order[order.length - 1] ? "; rendering the Reel without voiceover" : "; trying the other engine"}`);
    }
  }
  return null;
}
