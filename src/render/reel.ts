// 1080x1920 vertical Reel from one story: Commons photo, headline, summary, tag, follow end beat.
// Text layers are rendered ONCE as transparent PNGs with the same satori/resvg stack as the card, then ffmpeg animates
// them (fade, slide, Ken Burns, progress bar). No per-frame text rendering, so a Reel renders in seconds.
//
//   0.0-0.6 s   photo fades in from black, slow zoom (1.00 -> 1.07), anchored on the face over the whole clip; tag pill + logo
//   0.4-2.5 s   headline, line by line (slide up + fade)
//   2.5-5.7 s   summary fades in under the headline
//   5.9 s-end   end beat: FOLLOW @SWAPSFOOTBALL
//   whole clip  thin lime progress bar
// With a voiceover the same beats follow the speech and the clip is stretched to fit (see timeline()).
// Instagram safe zones kept clear of text: top 220 px, bottom 420 px, right 150 px.

import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { Resvg } from "@resvg/resvg-js";
import satori from "satori";
import sharp from "sharp";
import { REELS, REPO_ROOT } from "../config.js";
import type { Logger } from "../publish/http.js";
import type { TagKind } from "../types.js";
import { fonts, h, sameWord, type Brand, type El } from "./card.js";
import { composeFrame, detectFace, renderPlate, type Composition, type Face } from "./face.js";
import { probeDuration, runFfmpeg } from "./ffmpeg.js";
import { END_LINE, spokenScript } from "./script.js";
import { speakSegments, type SpokenClip } from "./voice.js";

export const REEL_W = 1080;
export const REEL_H = 1920;
export const REEL_FPS = 30;
/** Hard cap on the clip length (Reels may be longer, short ones keep people watching). */
export const REEL_MAX_SEC = 20;
export const REEL_MIN_SEC = 7.5;
/** Instagram keeps these areas for its own UI. */
const SAFE = { top: 220, bottom: 420, right: 150 };
const X0 = 64;
const COL_W = REEL_W - SAFE.right - X0; // text column from the left margin to the right safe zone (866 px)
const TEXT_BOTTOM = REEL_H - SAFE.bottom - 60; // last text pixel
const BAR_Y = REEL_H - SAFE.bottom + 56;
const ZOOM = 0.07;
const LIME_FALLBACK = "#B8FF2C";

export interface ReelInput {
  tag: TagKind;
  headline: string;
  summary: string;
  /** Surname of the subject, set in the accent color (same rule as the card). */
  highlight?: string;
  /** Local photo (the Commons photo the card uses). */
  photoPath: string;
  brand: Brand;
  /** Read the headline, the summary and the follow line aloud (Kokoro, Piper as fallback). Falls back to silent when unavailable. */
  voice?: boolean;
  /** The card's spoken script (broadcast English, validated). Absent = built from tag, headline and summary. */
  voiceover?: string;
  /** Voice override for review samples (e.g. "bf_emma"); default TTS_VOICE or af_heart. */
  ttsVoice?: string;
}

export interface Timeline {
  total: number;
  lineStarts: number[];
  summaryStart: number;
  /** Text layers fade out here. */
  textOut: number;
  endStart: number;
  /** Voice clip start times, absent when silent. */
  headlineAudioAt?: number;
  summaryAudioAt?: number;
  /** "Follow Swaps Football for more." during the end beat. */
  endAudioAt?: number;
}

export interface VoiceTiming {
  headlineSec: number;
  summarySec?: number;
  endSec?: number;
}

/** When everything happens. Pure, so it is unit tested. Returns null when the speech would make the clip longer than REEL_MAX_SEC. */
export function timeline(lineCount: number, voice?: VoiceTiming | null): Timeline | null {
  const lineStarts = (from: number, step: number) => Array.from({ length: lineCount }, (_, i) => +(from + i * step).toFixed(2));
  if (!voice) {
    return { total: REEL_MIN_SEC, lineStarts: lineStarts(0.4, 0.3), summaryStart: 2.5, textOut: 5.65, endStart: 5.9 };
  }
  const a0 = 0.6; // speech starts when the photo is in
  const gap = 0.45;
  const summaryAt = voice.summarySec ? a0 + voice.headlineSec + gap : undefined;
  const speechEnd = summaryAt !== undefined ? summaryAt + voice.summarySec! : a0 + voice.headlineSec;
  // text stays until the speech is over (a headline-only voice keeps the summary on screen a while longer)
  const base = Math.max(speechEnd, summaryAt === undefined ? 4.5 : 0);
  const endStart = +(base + 0.4).toFixed(2);
  // the follow line comes after a clear breath (0.6 s) and once the end card is up
  const endAudioAt = voice.endSec ? +Math.max(endStart + 0.35, speechEnd + 0.6).toFixed(2) : undefined;
  const total = Math.max(REEL_MIN_SEC, +(endAudioAt !== undefined ? endAudioAt + voice.endSec! + 0.6 : speechEnd + 1.5).toFixed(2));
  if (total > REEL_MAX_SEC) return null;
  const step = Math.min(0.7, Math.max(0.28, (voice.headlineSec * 0.8) / Math.max(1, lineCount)));
  return {
    total,
    lineStarts: lineStarts(a0 - 0.1, step),
    // the summary is not spoken (headline-only voice): show it right after the headline
    summaryStart: +((summaryAt ?? a0 + voice.headlineSec + 0.3) - 0.1).toFixed(2),
    textOut: +(base + 0.15).toFixed(2),
    endStart,
    headlineAudioAt: a0,
    summaryAudioAt: summaryAt,
    endAudioAt,
  };
}

// --- layers ---------------------------------------------------------------------------------------------------------

async function png(tree: El, width: number, height: number): Promise<Buffer> {
  const svg = await satori(tree as never, { width, height, fonts: fonts() });
  return new Resvg(svg, { fitTo: { mode: "width", value: width } }).render().asPng();
}

const BEBAS_EM = 0.43; // average advance of Bebas Neue capitals, letter-spacing included

/** Greedy line breaks by estimated width. Verified against the real render in fitHeadline. */
export function wrapWords(words: string[], size: number, maxWidth = COL_W): string[] {
  const lines: string[] = [];
  let cur = "";
  for (const w of words) {
    const next = cur ? `${cur} ${w}` : w;
    if (cur && next.length * BEBAS_EM * size > maxWidth) {
      lines.push(cur);
      cur = w;
    } else cur = next;
  }
  if (cur) lines.push(cur);
  return lines;
}

function lineEl(text: string, size: number, accent: string, highlight?: string): El {
  const words = text.split(" ");
  return h(
    "div",
    { width: REEL_W, height: size, display: "flex", alignItems: "center", paddingLeft: X0, fontFamily: "Bebas Neue", fontSize: size, lineHeight: 1, letterSpacing: 1, whiteSpace: "nowrap", textShadow: "0 4px 28px rgba(0,0,0,0.55)" },
    words.map((w, i) => h("div", { display: "flex", marginRight: i < words.length - 1 ? Math.round(size * 0.2) : 0, color: highlight && sameWord(w, highlight) ? accent : "#FFFFFF" }, w)),
  );
}

/** Right edge of the text in a rendered layer (transparent PNG), found by trimming the empty margin. */
async function inkWidth(buf: Buffer): Promise<number> {
  const { info } = await sharp(buf).trim().toBuffer({ resolveWithObject: true });
  return Math.abs(info.trimOffsetLeft ?? 0) + info.width; // right edge of the ink
}

export interface HeadlineLayout {
  size: number;
  lines: { text: string; png: Buffer }[];
}

/** Largest size (3 lines, 4 if that would make the type small) whose rendered lines all fit the text column. */
export async function fitHeadline(headline: string, accent: string, highlight?: string): Promise<HeadlineLayout> {
  const words = headline.toUpperCase().split(/\s+/).filter(Boolean);
  const sizes = [168, 150, 134, 120, 108, 98, 90];
  const tryLayout = async (size: number, maxLines: number): Promise<HeadlineLayout | null> => {
    const lines = wrapWords(words, size);
    if (lines.length > maxLines) return null;
    const rendered = await Promise.all(lines.map(async (text) => ({ text, png: await png(lineEl(text, size, accent, highlight), REEL_W, size) })));
    const widths = await Promise.all(rendered.map((r) => inkWidth(r.png)));
    return widths.every((w) => w <= REEL_W - SAFE.right) ? { size, lines: rendered } : null;
  };
  // Three lines leave room for the face above the block; four only when three would make the type small (< 100 px).
  for (const size of sizes.filter((x) => x >= 100)) {
    const l = await tryLayout(size, 3);
    if (l) return l;
  }
  for (const size of sizes) {
    const l = await tryLayout(size, 4);
    if (l) return l;
  }
  // very long headline: smallest size, hard cap of 4 lines
  const size = 84;
  const lines = wrapWords(words, size).slice(0, 4);
  return { size, lines: await Promise.all(lines.map(async (text) => ({ text, png: await png(lineEl(text, size, accent, highlight), REEL_W, size) }))) };
}

const SUMMARY_SIZE = 40;
const SUMMARY_LH = Math.round(SUMMARY_SIZE * 1.34);
const SUMMARY_LINES = 3;

async function summaryPng(text: string, clamp: boolean): Promise<{ png: Buffer; inkTop: number; inkHeight: number }> {
  const height = SUMMARY_LH * (clamp ? SUMMARY_LINES : 8) + 12;
  const tree = h(
    "div",
    { width: REEL_W, height, display: "flex", paddingLeft: X0, fontFamily: "Figtree", fontWeight: 500, fontSize: SUMMARY_SIZE, lineHeight: 1.34, color: "#E6E9EF", textShadow: "0 2px 14px rgba(0,0,0,0.65)" },
    h("div", { display: "block", width: COL_W, ...(clamp ? { lineClamp: SUMMARY_LINES } : {}) }, text),
  );
  const buf = await png(tree, REEL_W, height);
  const { info } = await sharp(buf).trim().toBuffer({ resolveWithObject: true });
  return { png: buf, inkTop: Math.abs(info.trimOffsetTop ?? 0), inkHeight: info.height };
}

/** Shows whole sentences: the longest leading run of sentences that fits 3 lines; a single long sentence is cut with an ellipsis. */
async function summaryLayer(summary: string): Promise<{ png: Buffer; inkTop: number; inkHeight: number; text: string }> {
  const sentences = summary.replace(/\s+/g, " ").trim().match(/[^.!?]+[.!?]+(?:\s|$)|[^.!?]+$/g)?.map((x) => x.trim()) ?? [summary];
  for (let n = sentences.length; n >= 1; n--) {
    const text = sentences.slice(0, n).join(" ");
    const r = await summaryPng(text, false);
    if (r.inkHeight <= SUMMARY_LH * SUMMARY_LINES - 4) return { ...(await summaryPng(text, true)), text };
  }
  const text = sentences[0] ?? summary;
  return { ...(await summaryPng(text, true)), text };
}

/** White logo with transparent background: the brand JPEG is white on black, so its luminance becomes the alpha. */
async function logoDataUri(path: string, height: number): Promise<{ uri: string; width: number }> {
  const { data, info } = await sharp(path)
    .extract({ left: 190, top: 215, width: 650, height: 595 })
    .resize({ height })
    .greyscale()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const rgba = Buffer.alloc(info.width * info.height * 4, 255);
  for (let i = 0; i < data.length; i++) rgba[i * 4 + 3] = data[i];
  const buf = await sharp(rgba, { raw: { width: info.width, height: info.height, channels: 4 } }).png().toBuffer();
  return { uri: `data:image/png;base64,${buf.toString("base64")}`, width: info.width };
}

// swapsfootballlogo.jpeg is the white S on black (its luminance becomes the alpha); the "w" file is black on white.
const logoPath = () => resolve(REPO_ROOT, "brand/swapsfootballlogo.jpeg");

export interface Layers {
  /** The framed photo plate (1.1x the frame). */
  photo: string;
  /** Face-aware framing of the photo (mode "cover" = no face found). */
  framing: Composition & { face: Face | null };
  gradient: string;
  top: { path: string; y: number };
  rule: { path: string; y: number };
  lines: { path: string; y: number }[];
  summary: { path: string; y: number };
  end: string;
  track: string;
  headlineSize: number;
  /** The summary as shown (whole sentences), also what the voice reads. */
  summaryText: string;
}

async function renderLayers(input: ReelInput, dir: string, log: Logger): Promise<Layers> {
  const accent = input.brand.accent || LIME_FALLBACK;
  const save = (name: string, buf: Buffer) => {
    const p = join(dir, name);
    writeFileSync(p, buf);
    return p;
  };

  const gradient = save(
    "gradient.png",
    await png(
      h("div", { width: REEL_W, height: REEL_H, display: "flex", backgroundImage: "linear-gradient(to bottom, rgba(11,13,16,0.72) 0%, rgba(11,13,16,0) 20%, rgba(11,13,16,0) 36%, rgba(11,13,16,0.78) 62%, rgba(11,13,16,0.95) 100%)" }),
      REEL_W,
      REEL_H,
    ),
  );

  // top row, just under the top safe zone: logo + tag pill
  const logo = await logoDataUri(logoPath(), 84);
  const topH = 100;
  const top = save(
    "top.png",
    await png(
      h("div", { width: REEL_W, height: topH, display: "flex", alignItems: "center", paddingLeft: X0 }, [
        h("img", { width: logo.width, height: 84, marginRight: 24 }, undefined, { src: logo.uri, width: logo.width, height: 84 }),
        h("div", { display: "flex", backgroundColor: accent, color: "#0B0D10", fontFamily: "Figtree", fontWeight: 700, fontSize: 30, letterSpacing: 4, padding: "12px 28px", borderRadius: 999 }, input.brand.tagLabels[input.tag]),
      ]),
      REEL_W,
      topH,
    ),
  );

  const summary = await summaryLayer(input.summary);
  const headline = await fitHeadline(input.headline, accent, input.highlight);
  const n = headline.lines.length;
  const pitch = Math.round(headline.size * 0.96);

  // bottom-anchored block: summary text ends at TEXT_BOTTOM, the headline sits above it
  const summaryTextTop = TEXT_BOTTOM - summary.inkHeight;
  const headlineBottom = summaryTextTop - 40;
  const lines = headline.lines.map((l, i) => ({ path: save(`line${i}.png`, l.png), y: Math.round(headlineBottom - (n - i) * pitch - (headline.size - pitch) / 2) }));
  const rulePng = await sharp({ create: { width: REEL_W, height: 8, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite([{ input: await sharp({ create: { width: 96, height: 8, channels: 4, background: accent } }).png().toBuffer(), left: X0, top: 0 }])
    .png()
    .toBuffer();
  const rule = { path: save("rule.png", rulePng), y: lines[0].y - 26 };
  const summaryText = summary.text;
  const summaryPath = save("summary.png", summary.png);
  const summaryY = TEXT_BOTTOM - summary.inkTop - summary.inkHeight;

  // photo: placed after the text layout is known, so the chin can stay above the headline block
  const photo = join(dir, "photo.jpg");
  const meta = await sharp(input.photoPath).metadata();
  const upright = (meta.orientation ?? 1) >= 5 ? { w: meta.height!, h: meta.width! } : { w: meta.width!, h: meta.height! };
  const face = await detectFace(input.photoPath, dir, log);
  const comp = composeFrame(face, upright.w, upright.h, rule.y, ZOOM);
  await renderPlate(input.photoPath, comp, ZOOM, photo);
  log.info(`reel framing: headline block starts at y ${rule.y}; ${comp.mode}${comp.mode === "face" ? `, face centre x ${((comp.faceCx! / REEL_W) * 100).toFixed(1)} %, eye line y ${((comp.eyeLine! / REEL_H) * 100).toFixed(1)} %, scale ${comp.s.toFixed(2)}` : ""}`);

  // end beat: dimmed full-canvas card centred inside the safe area
  const cx = (X0 + (REEL_W - SAFE.right)) / 2;
  const endLogo = await logoDataUri(logoPath(), 230);
  const end = save(
    "end.png",
    await png(
      h("div", { width: REEL_W, height: REEL_H, display: "flex", backgroundColor: "rgba(11,13,16,0.88)", position: "relative" }, [
        h("div", { position: "absolute", left: cx - 390, width: 780, top: 640, display: "flex", flexDirection: "column", alignItems: "center" }, [
          h("img", { width: endLogo.width, height: 230, marginBottom: 56 }, undefined, { src: endLogo.uri, width: endLogo.width, height: 230 }),
          h("div", { display: "flex", fontFamily: "Bebas Neue", fontSize: 112, lineHeight: 1, color: "#FFFFFF", letterSpacing: 8 }, "FOLLOW"),
          h("div", { display: "flex", fontFamily: "Bebas Neue", fontSize: 118, lineHeight: 1, color: accent, letterSpacing: 2, marginTop: 4 }, input.brand.handle.toUpperCase()),
          h("div", { display: "flex", width: 120, height: 8, borderRadius: 4, backgroundColor: accent, marginTop: 44, marginBottom: 44 }),
          h("div", { display: "flex", fontFamily: "Figtree", fontWeight: 600, fontSize: 46, color: "rgba(255,255,255,0.88)" }, "for more"),
        ]),
      ]),
      REEL_W,
      REEL_H,
    ),
  );

  const trackW = COL_W;
  const track = save("track.png", await sharp({ create: { width: trackW, height: 8, channels: 4, background: { r: 255, g: 255, b: 255, alpha: 0.22 } } }).png().toBuffer());
  return { photo, framing: { ...comp, face }, gradient, top: { path: top, y: SAFE.top + 24 }, rule, lines, summary: { path: summaryPath, y: summaryY }, end, track, headlineSize: headline.size, summaryText };
}

// --- ffmpeg ---------------------------------------------------------------------------------------------------------

/** Music bed from brand/audio/*.mp3|m4a (never ships copyrighted audio). Picks one by a stable hash of the seed. */
export function pickAudio(dir: string, seed: string): string | null {
  if (!existsSync(dir)) return null;
  const files = readdirSync(dir).filter((f) => /\.(mp3|m4a)$/i.test(f)).sort();
  if (!files.length) return null;
  let hash = 0;
  for (const c of seed) hash = (hash * 31 + c.charCodeAt(0)) >>> 0;
  return join(dir, files[hash % files.length]);
}

const f2 = (n: number) => n.toFixed(2);
const f4 = (n: number) => n.toFixed(4);

interface Plan {
  layers: Layers;
  tl: Timeline;
  voice: { headline: SpokenClip; summary?: SpokenClip; end?: SpokenClip } | null;
  music: string | null;
  out: string;
  accent: string;
}

/** The full ffmpeg argument list. Exported for tests (filter graph shape). */
export function buildArgs(p: Plan): string[] {
  const { layers, tl, voice, music, accent } = p;
  const D = tl.total;
  const args: string[] = [];
  const loopIn = (path: string) => args.push("-loop", "1", "-framerate", String(REEL_FPS), "-t", f2(D), "-i", path);
  const inputs: Record<string, number> = {};
  let idx = 0;
  const add = (name: string, path: string) => {
    loopIn(path);
    inputs[name] = idx++;
  };
  add("photo", layers.photo);
  add("gradient", layers.gradient);
  add("top", layers.top.path);
  add("rule", layers.rule.path);
  layers.lines.forEach((l, i) => add(`line${i}`, l.path));
  add("summary", layers.summary.path);
  add("end", layers.end);
  add("track", layers.track);

  const f: string[] = [];
  f.push(`color=c=black:s=${REEL_W}x${REEL_H}:r=${REEL_FPS}:d=${f2(D)}[bg]`);
  // Ken Burns: the photo is pre-scaled to the final zoom, so it only ever shrinks (always sharp). Overlay re-reads w/h per frame.
  f.push(`[${inputs.photo}:v]scale=w='2*trunc(${REEL_W / 2}*(1+${ZOOM}*t/${f2(D)}))':h=-2:eval=frame:flags=bicubic[ph]`);
  f.push(`[bg][ph]overlay=x='-(w-W)*${f4(layers.framing.anchorX / REEL_W)}':y='-(h-H)*${f4(layers.framing.anchorY / REEL_H)}':eval=frame:format=rgb[p0]`);
  f.push(`[p0]fade=t=in:st=0:d=0.6[p1]`);
  f.push(`[${inputs.gradient}:v]format=rgba[g]`);
  f.push(`[p1][g]overlay=0:0:format=rgb[o0]`);

  let prev = "o0";
  let n = 1;
  /** Fades a layer in (optional slide up) and out, then overlays it. */
  const layer = (name: string, y: number, inAt: number, inDur: number, outAt: number | null, slide: number) => {
    const L = `l_${name}`;
    const out = outAt === null ? "" : `,fade=t=out:st=${f2(outAt)}:d=0.35:alpha=1`;
    f.push(`[${inputs[name]}:v]format=rgba,fade=t=in:st=${f2(inAt)}:d=${f2(inDur)}:alpha=1${out}[${L}]`);
    const yExpr = slide ? `'${y}+${slide}*pow(1-min(max((t-${f2(inAt)})/${f2(inDur + 0.1)},0),1),3)'` : String(y);
    f.push(`[${prev}][${L}]overlay=x=0:y=${yExpr}:eval=frame:format=rgb[o${n}]`);
    prev = `o${n++}`;
  };
  layer("top", layers.top.y, 0.25, 0.4, tl.textOut, 0);
  layer("rule", layers.rule.y, tl.lineStarts[0], 0.4, tl.textOut, 24);
  layers.lines.forEach((l, i) => layer(`line${i}`, l.y, tl.lineStarts[i], 0.45, tl.textOut, 46));
  layer("summary", layers.summary.y, tl.summaryStart, 0.6, tl.textOut, 22);
  layer("end", 0, tl.endStart, 0.45, null, 0);

  // progress bar: a lime bar slides across a dim track; the track is its own clip box
  f.push(`color=c=0x${accent.replace("#", "")}:s=${COL_W}x8:r=${REEL_FPS}:d=${f2(D)}[fill]`);
  f.push(`[${inputs.track}:v]format=rgba[trk]`);
  f.push(`[trk][fill]overlay=x='-W+W*t/${f2(D)}':y=0:eval=frame:format=rgb[bar]`);
  f.push(`[${prev}][bar]overlay=x=${X0}:y=${BAR_Y}:format=rgb[o${n}]`);
  f.push(`[o${n}]scale=in_range=full:out_range=tv:out_color_matrix=bt709:flags=bicubic+accurate_rnd,format=yuv420p,setsar=1[v]`);

  // audio
  const aIn = (spec: string[]) => {
    args.push(...spec);
    return idx++;
  };
  const chain: string[] = [];
  let voiceLabel: string | null = null;
  if (voice) {
    const h0 = aIn(["-i", voice.headline.path]);
    const parts: string[] = [];
    const norm = (i: number, label: string) => chain.push(`[${i}:a]aresample=48000,aformat=channel_layouts=stereo[${label}]`);
    const sil = (secs: number, label: string) => chain.push(`anullsrc=r=48000:cl=stereo,atrim=0:${f2(secs)}[${label}]`);
    sil(tl.headlineAudioAt!, "s0");
    norm(h0, "vh");
    parts.push("[s0]", "[vh]");
    if (voice.summary && tl.summaryAudioAt !== undefined) {
      const s0 = aIn(["-i", voice.summary.path]);
      sil(tl.summaryAudioAt - tl.headlineAudioAt! - voice.headline.durationSec, "s1");
      norm(s0, "vs");
      parts.push("[s1]", "[vs]");
    }
    if (voice.end && tl.endAudioAt !== undefined) {
      const e0 = aIn(["-i", voice.end.path]);
      const prevEnd = tl.summaryAudioAt !== undefined && voice.summary ? tl.summaryAudioAt + voice.summary.durationSec : tl.headlineAudioAt! + voice.headline.durationSec;
      sil(tl.endAudioAt - prevEnd, "s2");
      norm(e0, "ve");
      parts.push("[s2]", "[ve]");
    }
    chain.push(`${parts.join("")}concat=n=${parts.length}:v=0:a=1,loudnorm=I=-16:TP=-1.5:LRA=9,aresample=48000,apad=whole_dur=${f2(D)}[voice]`);
    voiceLabel = "voice";
  }
  let musicLabel: string | null = null;
  if (music) {
    const m = aIn(["-stream_loop", "-1", "-i", music]);
    const level = voice ? 0.1 : 0.7; // -20 dB under the voice, a normal level when there is no voice
    chain.push(`[${m}:a]aresample=48000,aformat=channel_layouts=stereo,volume=${level},afade=t=in:st=0:d=0.8,afade=t=out:st=${f2(D - 1.2)}:d=1.2[music]`);
    musicLabel = "music";
  }
  if (voiceLabel && musicLabel) {
    chain.push(`[${voiceLabel}][${musicLabel}]amix=inputs=2:duration=first:dropout_transition=0:weights='1 0.1',volume=1.1,alimiter=limit=0.95,atrim=0:${f2(D)}[a]`);
  } else if (voiceLabel) {
    chain.push(`[${voiceLabel}]atrim=0:${f2(D)}[a]`);
  } else if (musicLabel) {
    chain.push(`[${musicLabel}]atrim=0:${f2(D)}[a]`);
  } else {
    chain.push(`anullsrc=r=48000:cl=stereo,atrim=0:${f2(D)}[a]`);
  }

  args.push(
    "-filter_complex",
    [...f, ...chain].join(";"),
    "-map",
    "[v]",
    "-map",
    "[a]",
    "-c:v",
    "libx264",
    "-profile:v",
    "high",
    "-level:v",
    "4.0",
    "-preset",
    "veryfast",
    "-crf",
    "23",
    "-maxrate",
    "6M",
    "-bufsize",
    "12M",
    "-r",
    String(REEL_FPS),
    "-g",
    "60",
    "-colorspace",
    "bt709",
    "-color_primaries",
    "bt709",
    "-color_trc",
    "bt709",
    "-c:a",
    "aac",
    "-b:a",
    "128k",
    "-ar",
    "48000",
    "-ac",
    "2",
    "-t",
    f2(D),
    "-movflags",
    "+faststart",
    p.out,
  );
  return args;
}

export interface ReelResult {
  path: string;
  /** 1080x1920 frame with headline and summary showing, used as the Reel cover. */
  coverPath: string;
  durationSec: number;
  bytes: number;
  voiced: boolean;
  /** What the voice says (empty when silent), for review. */
  spokenText: string;
  renderMs: number;
}

export const REEL_MAX_BYTES = 8 * 1024 * 1024;

/**
 * Renders reel.mp4 and cover.jpg into outDir. Throws when ffmpeg or a layer fails (the caller falls back to the image post).
 * Voiceover problems are not errors: the Reel is rendered silent.
 */
export async function renderReel(input: ReelInput, outDir: string, log: Logger, seed = "reel"): Promise<ReelResult> {
  const started = Date.now();
  mkdirSync(outDir, { recursive: true });
  const work = join(outDir, "reel-layers");
  mkdirSync(work, { recursive: true });
  const layers = await renderLayers(input, work, log);

  let voice: Plan["voice"] = null;
  let spokenText = "";
  let tl: Timeline | null = null;
  if (input.voice) {
    const script = spokenScript({ tag: input.tag, headline: input.headline, summary: layers.summaryText, voiceover: input.voiceover });
    log.info(`voice script (${script.source}): ${script.text}`);
    spokenText = script.text;
    const segments = [{ key: "headline", chunks: script.headline }, ...(script.summary.length ? [{ key: "summary", chunks: script.summary }] : []), { key: "end", chunks: END_LINE(input.brand.name) }];
    const spoken = await speakSegments(segments, work, log, input.ttsVoice);
    if (spoken) {
      const { headline, summary, end } = spoken; // summary is undefined for a one-sentence script
      // Everything is read when it fits the length cap; otherwise drop the follow line first, then the summary.
      const tries: { summary?: SpokenClip; end?: SpokenClip }[] = [{ summary, end }, { summary }, { end }, {}];
      for (const [i, t] of tries.entries()) {
        const candidate = timeline(layers.lines.length, { headlineSec: headline.durationSec, summarySec: t.summary?.durationSec, endSec: t.end?.durationSec });
        if (!candidate) continue;
        tl = candidate;
        voice = { headline, ...t };
        if (i > 0) log.warn("reel: the full speech exceeds the length cap, some of it is not voiced");
        break;
      }
    }
  }
  tl ??= timeline(layers.lines.length)!;

  const path = join(outDir, "reel.mp4");
  const coverPath = join(outDir, "cover.jpg");
  await runFfmpeg(buildArgs({ layers, tl, voice, music: pickAudio(REELS.audioDir, seed), out: path, accent: input.brand.accent || LIME_FALLBACK }));
  const bytes = statSync(path).size;
  if (bytes > REEL_MAX_BYTES) throw new Error(`reel is ${(bytes / 1048576).toFixed(1)} MB, over the ${REEL_MAX_BYTES / 1048576} MB limit`);
  await runFfmpeg(["-ss", f2(Math.min(tl.textOut - 0.3, tl.summaryStart + 0.9)), "-i", path, "-frames:v", "1", "-q:v", "2", coverPath], 30_000);
  const durationSec = await probeDuration(path);
  return { path, coverPath, durationSec, bytes, voiced: !!voice, spokenText: voice ? `${spokenText} ${END_LINE(input.brand.name)[0].text}` : "", renderMs: Date.now() - started };
}
