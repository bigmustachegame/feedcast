// "Transfer pack" Reel for @transferpacks (1080x1920, about 14-17 s with voice). A sealed gold-and-black pack glows and shakes, tears open
// with a flash and a collectible-style player card flies out; then the cutout, name, deal-stage stamp, heat meter, "CLUB A -> CLUB B",
// counting stats, headline, summary and the follow beat. The deal stage (cold / warm / hot / sealed / packed) is an INPUT and drives the
// colours, effects, stamp and meter. Same stack as the news Reel: layers are drawn once (transferCardLayers.ts), ffmpeg only moves and
// fades them, so a render takes seconds. Not wired into the live pipeline: see scripts/sample-transfer-card.ts.
//
//   0.0-1.0  s  pack drops in, glows and shakes (growing)       1.0 s  tear: flash + light rays, the top strip flies off
//   1.0-1.45 s  the card flies out of the pack and lands (scale, shake, flash), holographic foil sweep 1.5 s
//   1.85-2.9 s  cutout rises in (breaks out of the frame at the top)
//   2.35 s      stage chip slams into the top-left slot (+ flash, rays for SEALED / PACKED); 2.55 s heat meter fills up to the active step
//   2.75-3.05 s position pill, flag, club badge (left column), then the name
//   3.6-4.2  s  FROM club -> animated arrow -> TO club
//   4.35-5.9 s  stats row, numbers counting up; second foil glint
//   6.0 s-end   headline, summary (follow the voice), end beat FOLLOW @HANDLE
// Instagram safe zones kept clear of important content: top 220 px, bottom 420 px, right 150 px.

import { mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";
import type { Logger } from "../publish/http.js";
import { STAGE_THEMES, STAGE_VOICE_TAG, stageIndex, type DealStage } from "./dealStage.js";
import { probeDuration, runFfmpeg } from "./ffmpeg.js";
import { PAUSE_MS, commaPhrases, splitSentences, type Chunk } from "./script.js";
import { SPOKEN_NAME, TP } from "./transferPacksBrand.js";
import {
  ARROW,
  AXIS,
  CARD,
  COL,
  CONTENT_W,
  FR,
  M,
  REL,
  XFER,
  H,
  PACK,
  SAFE,
  STAMP,
  STATS,
  W,
  arrowFrames,
  backgroundPng,
  badgeColumnLayer,
  beamsPng,
  cardLayer,
  clubCellLayer,
  flagLayer,
  positionLayer,
  cutoutLayer,
  endLayer,
  flashPng,
  headlineLayers,
  litSteps,
  meterLayers,
  nameLayer,
  packLayers,
  raysPng,
  shimmerFrames,
  stageFxFrames,
  stampLayer,
  statsFrames,
  summaryLayer,
  topBarLayer,
  writeFile,
  type CardContent,
  type Layer,
} from "./transferCardLayers.js";
import { speakSegments, type SpokenClip } from "./voice.js";

export const TC_FPS = 30;
export const TC_MAX_SEC = 20;
export const TC_MIN_SEC = 13;

/** The choreography, in seconds. */
export const TT = {
  packDrop: 0.3,
  tear: 1.0,
  flyDur: 0.45,
  land: 1.45,
  shimmer1: 1.5,
  fx: 1.9,
  cutout: 1.85,
  topBar: 0.2,
  stamp: 2.35,
  meter: 2.55,
  pill: 2.75,
  flag: 2.85,
  badge: 2.95,
  name: 3.05,
  clubFrom: 3.6,
  clubTo: 3.8,
  arrow: 4.0,
  stats: 4.35,
  statsFrames: 46,
  headline: 6.0,
};
const END_SPOKEN = `Follow ${SPOKEN_NAME} for more.`;

export interface TransferCardInput extends CardContent {
  /** Transparent PNG of the player (src/render/cutout.ts). */
  cutoutPath: string;
  /** Speak the script (Kokoro af_heart). Silent when false or when no voice engine works. */
  voice?: boolean;
  ttsVoice?: string;
  /** Spoken sentences after the stage's tag word. Absent = built from headline and summary. */
  voiceover?: string;
}

// --- script -----------------------------------------------------------------------------------------------------------

export interface TransferScript {
  text: string;
  headline: Chunk[];
  summary: Chunk[];
}

/** Stage word + first sentence while the headline is up, the rest while the summary is up. Same chunking and pauses as the news Reel. */
export function transferScript(stage: DealStage, headline: string, summary: string, voiceover?: string): TransferScript {
  const sentences = splitSentences(voiceover?.trim() || `${headline.replace(/[.!?\s]+$/, "")}. ${summary}`);
  const chunks = (s: string, after: number): Chunk[] => {
    const ph = commaPhrases(s);
    return ph.map((text, i) => ({ text, pauseMs: i === ph.length - 1 ? after : PAUSE_MS.comma }));
  };
  const tag = STAGE_VOICE_TAG[stage];
  const [first, ...rest] = sentences;
  const head: Chunk[] = [{ text: tag, pauseMs: PAUSE_MS.tag }, ...chunks(first, rest.length ? PAUSE_MS.sentence : 0)];
  const tail = rest.flatMap((s, i) => chunks(s, i < rest.length - 1 ? PAUSE_MS.sentence : 0));
  return { text: [tag, ...sentences].join(" "), headline: head, summary: tail };
}

// --- timeline ---------------------------------------------------------------------------------------------------------

export interface TcTimeline {
  total: number;
  headlineAt: number;
  summaryAt: number;
  endStart: number;
  headlineAudioAt?: number;
  summaryAudioAt?: number;
  endAudioAt?: number;
}

export interface TcVoiceTiming {
  headlineSec: number;
  summarySec?: number;
  endSec?: number;
}

/** When the text beats happen. The opening (pack, card, cutout, stamp, stats) is fixed: it is choreographed to 6 s. */
export function transferTimeline(voice?: TcVoiceTiming | null): TcTimeline | null {
  const headlineAt = TT.headline;
  if (!voice) return { total: 14, headlineAt, summaryAt: 6.8, endStart: 12.2 };
  const a0 = TT.land - 0.05; // the voice starts as the card lands
  const summaryAudioAt = voice.summarySec ? Math.max(a0 + voice.headlineSec + 0.45, 6.7) : undefined;
  const speechEnd = summaryAudioAt !== undefined ? summaryAudioAt + voice.summarySec! : a0 + voice.headlineSec;
  const base = Math.max(speechEnd, summaryAudioAt === undefined ? 7.5 : 0);
  const endStart = +(base + 0.4).toFixed(2);
  const endAudioAt = voice.endSec ? +Math.max(endStart + 0.35, speechEnd + 0.6).toFixed(2) : undefined;
  const total = Math.max(TC_MIN_SEC, +(endAudioAt !== undefined ? endAudioAt + voice.endSec! + 0.7 : speechEnd + 1.6).toFixed(2));
  if (total > TC_MAX_SEC) return null;
  return { total, headlineAt, summaryAt: +((summaryAudioAt ?? a0 + voice.headlineSec + 0.3) - 0.1).toFixed(2), endStart, headlineAudioAt: a0, summaryAudioAt, endAudioAt };
}

// --- ffmpeg -----------------------------------------------------------------------------------------------------------

const f2 = (n: number) => n.toFixed(2);
const clamp01 = (e: string) => `min(max(${e},0),1)`;
/** Progress 0..1 of a time window as an ffmpeg expression. */
const prog = (at: number, dur: number) => clamp01(`(t-${f2(at)})/${f2(dur)}`);
const ease3 = (p: string) => `(1-pow(1-${p},3))`;
/** Decaying shake after an impact at `at`, as ffmpeg expressions. */
const shakeX = (at: number, amp: number) => `if(gte(t,${f2(at)}),${amp}*exp(-(t-${f2(at)})*7)*sin(58*(t-${f2(at)})),0)`;
const shakeY = (at: number, amp: number) => `if(gte(t,${f2(at)}),${f2(amp * 0.7)}*exp(-(t-${f2(at)})*7)*cos(51*(t-${f2(at)})),0)`;

export interface TcAssets {
  stage: DealStage;
  bg: string;
  beams: string;
  aura: Layer;
  packBody: Layer;
  packStrip: Layer;
  card: Layer;
  flash: string;
  rays: string;
  shimmerPattern: string;
  shimmerFrames: number;
  fxPattern: string;
  fxFrames: number;
  cutout: Layer;
  topBar: Layer;
  pill: Layer;
  flag: Layer;
  badge: Layer;
  name: Layer;
  stamp: Layer;
  meterBase: Layer;
  /** Lit meter steps, index = step (0 cold .. 4 packed); only the ones the stage uses are present. */
  meterLit: Record<number, Layer>;
  clubFrom: Layer;
  clubTo: Layer;
  arrowPattern: string;
  statsPattern: string;
  headline: Layer[];
  summary: Layer;
  end: string;
  track: string;
  fill: string;
}

export interface TcPlan {
  assets: TcAssets;
  tl: TcTimeline;
  voice: { headline: SpokenClip; summary?: SpokenClip; end?: SpokenClip } | null;
  out: string;
}

/** The full ffmpeg argument list. Exported for tests (shape of the filter graph). */
export function buildTransferArgs(p: TcPlan): string[] {
  const { assets: a, tl, voice } = p;
  const D = tl.total;
  const stageIdx = stageIndex(a.stage);
  const bigStamp = a.stage === "sealed" || a.stage === "packed";
  const args: string[] = [];
  const names: Record<string, number> = {};
  let idx = 0;
  const still = (name: string, path: string, dur = D) => {
    args.push("-loop", "1", "-framerate", String(TC_FPS), "-t", f2(dur), "-i", path);
    names[name] = idx++;
  };
  const seq = (name: string, pattern: string) => {
    args.push("-framerate", String(TC_FPS), "-start_number", "0", "-i", pattern);
    names[name] = idx++;
  };

  still("bg", a.bg);
  still("beams", a.beams);
  still("aura", a.aura.path, 1.5);
  still("card", a.card.path);
  still("packBody", a.packBody.path, 1.5);
  still("packStrip", a.packStrip.path, 1.7);
  still("rays1", a.rays, 1.2);
  seq("sh1", a.shimmerPattern);
  seq("sh2", a.shimmerPattern);
  seq("fx", a.fxPattern);
  still("cutout", a.cutout.path);
  still("topBar", a.topBar.path);
  still("pill", a.pill.path);
  still("flag", a.flag.path);
  still("badge", a.badge.path);
  still("name", a.name.path);
  still("clubFrom", a.clubFrom.path);
  still("clubTo", a.clubTo.path);
  seq("arrow", a.arrowPattern);
  seq("stats", a.statsPattern);
  still("stamp", a.stamp.path);
  if (bigStamp) still("rays2", a.rays, 1.2);
  still("meterBase", a.meterBase.path);
  for (const i of Object.keys(a.meterLit)) still(`lit${i}`, a.meterLit[Number(i)].path);
  a.headline.forEach((l, i) => still(`head${i}`, l.path));
  still("summary", a.summary.path);
  still("flash1", a.flash, 1.5);
  still("flash2", a.flash, 2.0);
  still("flash3", a.flash, 4.5);
  still("end", a.end);
  still("track", a.track);
  still("fill", a.fill);

  const f: string[] = [];
  let prev = "base";
  let n = 0;
  f.push(`color=c=0x0A0A0A:s=${W}x${H}:r=${TC_FPS}:d=${f2(D)}[base]`);

  const ov = (label: string, x: string, y: string, extra = "") => {
    const out = `o${n++}`;
    const dyn = /\bt\b/.test(x + y);
    f.push(`[${prev}][${label}]overlay=x='${x}':y='${y}':eval=${dyn ? "frame" : "init"}:format=rgb${extra}[${out}]`);
    prev = out;
  };

  // --- backdrop: 40 px oversize, shakes with the card landing (a third of the card's shake, so it reads as depth)
  const sX = shakeX(TT.land, 17);
  const sY = shakeY(TT.land, 17);
  f.push(`[${names.bg}:v]format=rgba[bgf]`);
  ov("bgf", `-40+0.35*(${sX})+0.5*(0.3+10*${prog(0.3, 0.7)})*sin(70*t)*(1-${prog(TT.tear, 0.1)})`, `-40+0.35*(${sY})`);
  f.push(`[${names.beams}:v]format=rgba,fade=t=in:st=0.1:d=1.2:alpha=1[bm]`);
  ov("bm", "-160+55*sin(0.5*t)", "0");

  // --- pack phase: drops in, glows (aura pulses), shakes harder and harder, tears open at TT.tear
  const dropE = `pow(1-${prog(0, TT.packDrop)},3)`;
  const dx = `(0.4+15*${prog(TT.packDrop, TT.tear - TT.packDrop)})*sin(75*t)*(1-${prog(TT.tear, 0.1)})`;
  const dy = `0.6*(0.4+15*${prog(TT.packDrop, TT.tear - TT.packDrop)})*cos(63*t)*(1-${prog(TT.tear, 0.1)})-110*${dropE}`;
  const pk = a.packBody;
  f.push(`[${names.aura}:v]format=rgba,fade=t=in:st=0.1:d=0.3:alpha=1,fade=t=out:st=${f2(TT.tear + 0.05)}:d=0.35:alpha=1,scale=w='trunc(${a.aura.w}*(0.9+0.1*sin(11*t)+0.25*${prog(TT.tear, 0.4)}))':h='trunc(${a.aura.h}*(0.9+0.1*sin(11*t)+0.25*${prog(TT.tear, 0.4)}))':eval=frame[aur]`);
  ov("aur", `${PACK.cx}-w/2`, `${PACK.cy}-h/2`);

  // --- the card flies out of the pack (below the pack body), scale 0.42 -> 1 with a small overshoot
  const P = prog(TT.tear, TT.flyDur);
  const E = ease3(P);
  const sc = `(0.42+0.58*${E}+0.07*sin(3.14159*${P}))`;
  f.push(`[${names.card}:v]format=rgba,fade=t=in:st=${f2(TT.tear)}:d=0.1:alpha=1,scale=w='trunc(${a.card.w}*${sc})':h='trunc(${a.card.h}*${sc})':eval=frame:flags=bicubic[cs]`);
  ov("cs", `${a.card.x + a.card.w / 2}-w/2+(${sX})`, `${a.card.y + a.card.h / 2}+${f2(PACK.cy - (a.card.y + a.card.h / 2))}*(1-${E})-50*sin(3.14159*${P})-h/2+(${sY})`);

  // pack body: bursts (grows, fades) at the tear; strip: flicks up and away, rotating
  f.push(`[${names.packBody}:v]format=rgba,fade=t=in:st=0:d=0.2:alpha=1,fade=t=out:st=${f2(TT.tear + 0.02)}:d=0.28:alpha=1,scale=w='trunc(${pk.w}*(1+0.35*${prog(TT.tear, 0.3)}))':h='trunc(${pk.h}*(1+0.35*${prog(TT.tear, 0.3)}))':eval=frame[pb]`);
  ov("pb", `${pk.x + pk.w / 2}-w/2+${dx}`, `${pk.y + pk.h / 2}-h/2+${dy}`);
  const rot = `-0.42*pow(${prog(TT.tear, 0.55)},1.5)`;
  f.push(`[${names.packStrip}:v]format=rgba,fade=t=in:st=0:d=0.2:alpha=1,fade=t=out:st=${f2(TT.tear + 0.1)}:d=0.35:alpha=1,rotate=a='${rot}':ow=iw:oh=ih:c=black@0[ps]`);
  ov("ps", `${pk.x}+${dx}-70*pow(${prog(TT.tear, 0.55)},1.3)`, `${pk.y}+${dy}-430*pow(${prog(TT.tear, 0.55)},2)`);

  // light rays burst out of the tear
  f.push(`[${names.rays1}:v]format=rgba,setpts=PTS-STARTPTS+${f2(TT.tear)}/TB,fade=t=out:st=${f2(TT.tear + 0.25)}:d=0.6:alpha=1,scale=w='trunc(1400*(0.3+1.2*${ease3(prog(TT.tear, 0.9))}))':h='trunc(1400*(0.3+1.2*${ease3(prog(TT.tear, 0.9))}))':eval=frame[r1]`);
  ov("r1", `${PACK.cx}-w/2`, `${PACK.cy - 240}-h/2`, `:enable='between(t,${f2(TT.tear)},${f2(TT.tear + 0.9)})'`);

  /** Foil sweep sequence, active between `at` and `at + frames/fps`. */
  const shimmer = (name: string, at: number, frames: number) => {
    f.push(`[${names[name]}:v]format=rgba,setpts=PTS-STARTPTS+${f2(at)}/TB[${name}f]`);
    ov(`${name}f`, String(CARD.x), String(CARD.y), `:enable='between(t,${f2(at)},${f2(at + frames / TC_FPS)})'`);
  };
  shimmer("sh1", TT.shimmer1, 22);

  // stage effects (frost glints, ember glow, flames, gold glints), looped from the landing on
  f.push(`[${names.fx}:v]format=rgba,loop=loop=-1:size=${a.fxFrames}:start=0,setpts=N/(${TC_FPS}*TB)+${f2(TT.fx)}/TB,fade=t=in:st=${f2(TT.fx)}:d=0.6:alpha=1[fxf]`);
  ov("fxf", String(a.card.x), String(a.card.y), `:enable='gte(t,${f2(TT.fx)})'`);

  /** A still layer that fades in and slides (cubic ease-out); optional fade-out and a slow float after landing. */
  const layer = (key: string, l: Layer, inAt: number, inDur: number, slideX = 0, slideY = 0, floatPx = 0, outAt: number | null = null) => {
    const lab = `l_${key}`;
    const out = outAt === null ? "" : `,fade=t=out:st=${f2(outAt)}:d=0.2:alpha=1`;
    f.push(`[${names[key]}:v]format=rgba,fade=t=in:st=${f2(inAt)}:d=${f2(Math.min(inDur, 0.6))}:alpha=1${out}[${lab}]`);
    const e = `pow(1-${prog(inAt, inDur)},3)`;
    const fl = floatPx ? `+${floatPx}*sin(1.3*t)*${clamp01(`(t-${f2(inAt + inDur)})/1`)}` : "";
    ov(lab, `${l.x}+${slideX}*${e}`, `${l.y}+${slideY}*${e}${fl}`);
  };

  layer("topBar", a.topBar, TT.topBar, 0.5, 0, -16);
  layer("cutout", a.cutout, TT.cutout, 1.05, 0, 90, 5);
  layer("pill", a.pill, TT.pill, 0.45, -40, 0);
  layer("flag", a.flag, TT.flag, 0.45, -40, 0);
  layer("badge", a.badge, TT.badge, 0.45, -40, 0);
  layer("name", a.name, TT.name, 0.7, 0, 60);
  layer("clubFrom", a.clubFrom, TT.clubFrom, 0.65, -70, 0);
  layer("clubTo", a.clubTo, TT.clubTo, 0.65, 70, 0);

  f.push(`[${names.arrow}:v]format=rgba,loop=loop=-1:size=${ARROW.frames}:start=0,setpts=N/(${TC_FPS}*TB)+${f2(TT.arrow)}/TB,fade=t=in:st=${f2(TT.arrow)}:d=0.35:alpha=1[arrf]`);
  ov("arrf", String(Math.round(ARROW.cx - ARROW.w / 2)), String(ARROW.y), `:enable='gte(t,${f2(TT.arrow)})'`);

  // stats counter: one frame per 1/30 s, the last frame holds
  f.push(`[${names.stats}:v]format=rgba,setpts=PTS-STARTPTS+${f2(TT.stats)}/TB,fade=t=in:st=${f2(TT.stats)}:d=0.3:alpha=1[stf]`);
  ov("stf", String(STATS.x), String(STATS.y), `:enable='gte(t,${f2(TT.stats)})'`);
  shimmer("sh2", TT.stats + TT.statsFrames / TC_FPS + 0.1, 22);

  // --- deal stage: stamp slams on (scale 1.9 -> 1), flash, shake; heat meter fills step by step up to the active one
  const S = TT.stamp;
  const SS = `(1+0.9*pow(1-${prog(S, 0.16)},3))`;
  f.push(`[${names.stamp}:v]format=rgba,fade=t=in:st=${f2(S)}:d=0.06:alpha=1,scale=w='trunc(${a.stamp.w}*${SS})':h='trunc(${a.stamp.h}*${SS})':eval=frame[stp]`);
  ov("stp", `${a.stamp.x + STAMP.w / 2}-w/2+${shakeX(S + 0.16, 10)}`, `${a.stamp.y + STAMP.h / 2}-h/2+${shakeY(S + 0.16, 10)}`);
  if (bigStamp) {
    f.push(`[${names.rays2}:v]format=rgba,setpts=PTS-STARTPTS+${f2(S + 0.12)}/TB,fade=t=out:st=${f2(S + 0.35)}:d=0.6:alpha=1,scale=w='trunc(1100*(0.3+1.0*${ease3(prog(S + 0.12, 0.9))}))':h='trunc(1100*(0.3+1.0*${ease3(prog(S + 0.12, 0.9))}))':eval=frame[r2]`);
    ov("r2", `${a.stamp.x + STAMP.w / 2}-w/2`, `${a.stamp.y + STAMP.h / 2}-h/2`, `:enable='between(t,${f2(S + 0.12)},${f2(S + 1.0)})'`);
  }
  layer("meterBase", a.meterBase, TT.meter, 0.35, 0, 0);
  const keep = a.stage === "packed";
  for (const i of litSteps(a.stage).length > 1 ? [0, 1, 2, 3, 4] : Array.from({ length: stageIdx + 1 }, (_v, k) => k)) {
    const at = TT.meter + 0.14 * i;
    // steps below the active one flash as the meter climbs, then dim again; the active step (or every step at PACKED) stays lit
    layer(`lit${i}`, a.meterLit[i], at, 0.12, 0, 0, 0, keep || i === stageIdx ? null : at + 0.3);
  }

  a.headline.forEach((l, i) => layer(`head${i}`, l, tl.headlineAt + i * 0.14, 0.5, 0, 46));
  layer("summary", a.summary, tl.summaryAt, 0.55, 0, 22);

  // flashes: the tear, the landing, the stamp
  const flash = (key: string, at: number, strength: number, tail: number) => {
    f.push(`[${names[key]}:v]format=rgba,colorchannelmixer=aa=${strength},fade=t=in:st=${f2(at)}:d=0.03:alpha=1,fade=t=out:st=${f2(at + 0.03)}:d=${f2(tail)}:alpha=1[${key}f]`);
    ov(`${key}f`, "0", "0", `:enable='between(t,${f2(at)},${f2(at + 0.03 + tail)})'`);
  };
  flash("flash1", TT.tear - 0.02, 1, 0.5);
  flash("flash2", TT.land - 0.02, 0.5, 0.35);
  flash("flash3", S + 0.14, bigStamp ? 0.8 : 0.45, 0.4);

  // end beat
  f.push(`[${names.end}:v]format=rgba,fade=t=in:st=${f2(tl.endStart)}:d=0.45:alpha=1[endl]`);
  ov("endl", "0", "0");

  // progress bar in the gold brand colour at the top edge of the lower safe zone
  const barY = H - SAFE.bottom + 56;
  f.push(`[${names.track}:v]format=rgba[trk]`);
  f.push(`[${names.fill}:v]format=rgba[fil]`);
  f.push(`[trk][fil]overlay=x='-W+W*t/${f2(D)}':y=0:eval=frame:format=rgb[bar]`);
  const last = `o${n++}`;
  f.push(`[${prev}][bar]overlay=x=${CARD.x}:y=${barY}:format=rgb[${last}]`);
  f.push(`[${last}]scale=in_range=full:out_range=tv:out_color_matrix=bt709:flags=bicubic+accurate_rnd,format=yuv420p,setsar=1[v]`);

  // audio (same chain as the news Reel: silence + clips, loudnorm, padded to the clip length)
  const chain: string[] = [];
  let audio = `anullsrc=r=48000:cl=stereo,atrim=0:${f2(D)}[a]`;
  if (voice && tl.headlineAudioAt !== undefined) {
    const aIn = (path: string) => {
      args.push("-i", path);
      return idx++;
    };
    const parts: string[] = [];
    const norm = (i: number, label: string) => chain.push(`[${i}:a]aresample=48000,aformat=channel_layouts=stereo[${label}]`);
    const sil = (secs: number, label: string) => chain.push(`anullsrc=r=48000:cl=stereo,atrim=0:${f2(secs)}[${label}]`);
    const h0 = aIn(voice.headline.path);
    sil(tl.headlineAudioAt, "s0");
    norm(h0, "vh");
    parts.push("[s0]", "[vh]");
    if (voice.summary && tl.summaryAudioAt !== undefined) {
      const s0 = aIn(voice.summary.path);
      sil(tl.summaryAudioAt - tl.headlineAudioAt - voice.headline.durationSec, "s1");
      norm(s0, "vs");
      parts.push("[s1]", "[vs]");
    }
    if (voice.end && tl.endAudioAt !== undefined) {
      const e0 = aIn(voice.end.path);
      const prevEnd = tl.summaryAudioAt !== undefined && voice.summary ? tl.summaryAudioAt + voice.summary.durationSec : tl.headlineAudioAt + voice.headline.durationSec;
      sil(tl.endAudioAt - prevEnd, "s2");
      norm(e0, "ve");
      parts.push("[s2]", "[ve]");
    }
    chain.push(`${parts.join("")}concat=n=${parts.length}:v=0:a=1,loudnorm=I=-16:TP=-1.5:LRA=9,aresample=48000,apad=whole_dur=${f2(D)},atrim=0:${f2(D)}[a]`);
    audio = "";
  }
  if (audio) chain.push(audio);

  args.push(
    "-filter_complex", [...f, ...chain].join(";"),
    "-map", "[v]", "-map", "[a]",
    "-c:v", "libx264", "-profile:v", "high", "-level:v", "4.0", "-preset", "veryfast", "-crf", "24",
    "-maxrate", "5M", "-bufsize", "10M", "-r", String(TC_FPS), "-g", "60",
    "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709",
    "-c:a", "aac", "-b:a", "128k", "-ar", "48000", "-ac", "2",
    "-t", f2(D), "-movflags", "+faststart", p.out,
  );
  return args;
}

// --- layers -----------------------------------------------------------------------------------------------------------

export interface PreparedCard {
  assets: TcAssets;
  summaryShown: string;
  ms: number;
}

async function solid(w: number, hh: number, color: string | { r: number; g: number; b: number; alpha: number }): Promise<Buffer> {
  return sharp({ create: { width: w, height: hh, channels: 4, background: color } }).png().toBuffer();
}

/** Draws every layer of the card for `input.stage` into outDir/layers (PNG files). */
export async function prepareTransferCard(input: TransferCardInput, outDir: string): Promise<PreparedCard> {
  const t0 = Date.now();
  const theme = STAGE_THEMES[input.stage];
  const work = join(outDir, "layers");
  mkdirSync(work, { recursive: true });
  const surname = input.surname ?? input.name.split(/\s+/).slice(-1)[0];
  const save = (name: string, buf: Buffer) => writeFile(work, name, buf);
  const saveSeq = (name: string, bufs: Buffer[]) => {
    bufs.forEach((b, i) => writeFile(join(work, name), `${String(i).padStart(3, "0")}.png`, b));
    return join(work, name, "%03d.png");
  };
  const lay = (name: string, l: { buf: Buffer; x: number; y: number; w: number; h: number }): Layer => ({ path: save(name, l.buf), x: l.x, y: l.y, w: l.w, h: l.h });

  const [cutout, topBar, pill, flag, name, clubFrom, clubTo, headline, stats, end] = await Promise.all([
    cutoutLayer(input.cutoutPath, theme),
    topBarLayer(input),
    positionLayer(input),
    flagLayer(input.countryCode, input.nationality),
    nameLayer(input, theme),
    clubCellLayer(input.from.name, "FROM", "left"),
    clubCellLayer(input.to.name, "TO", "right"),
    headlineLayers(input.headline, theme, surname),
    statsFrames(input.stats, TT.statsFrames),
    endLayer(input.brand),
  ]);
  const summary = await summaryLayer(input.summary, headline.bottom + 12);
  const pack = packLayers();
  const meter = meterLayers();
  const fx = stageFxFrames(theme, 16);
  const meterLit: Record<number, Layer> = {};
  for (const i of [0, 1, 2, 3, 4]) if (i <= stageIndex(input.stage)) meterLit[i] = lay(`meter-lit${i}.png`, meter.lit[i]);
  const assets: TcAssets = {
    stage: input.stage,
    bg: save("bg.png", backgroundPng(theme)),
    beams: save("beams.png", beamsPng()),
    aura: lay("aura.png", pack.aura),
    packBody: lay("pack-body.png", pack.body),
    packStrip: lay("pack-strip.png", pack.strip),
    card: lay("card.png", cardLayer(theme, input.stats.length)),
    flash: save("flash.png", flashPng(W / 2, PACK.cy - 100)),
    rays: save("rays.png", raysPng(TP.goldLight)),
    shimmerPattern: saveSeq("shimmer", shimmerFrames(theme, 22)),
    shimmerFrames: 22,
    fxPattern: saveSeq("fx", fx),
    fxFrames: fx.length,
    cutout: lay("cutout.png", cutout),
    topBar: lay("topbar.png", topBar),
    pill: lay("pill.png", pill),
    flag: lay("flag.png", flag),
    badge: lay("badge.png", badgeColumnLayer(input.from.name)),
    name: lay("name.png", name),
    stamp: lay("stamp.png", stampLayer(theme)),
    meterBase: lay("meter-base.png", meter.base),
    meterLit,
    clubFrom: lay("club-from.png", clubFrom),
    clubTo: lay("club-to.png", clubTo),
    arrowPattern: saveSeq("arrow", arrowFrames(theme)),
    statsPattern: saveSeq("stats", stats),
    headline: headline.layers.map((l, i) => ({ ...l, path: save(`head${i}.png`, headline.bufs[i]) })),
    summary: { ...summary.layer, path: save("summary.png", summary.buf) },
    end: save("end.png", end),
    track: save("track.png", await solid(CARD.w, 8, { r: 255, g: 255, b: 255, alpha: 0.22 })),
    fill: save("fill.png", await solid(CARD.w, 8, TP.gold)),
  };
  return { assets, summaryShown: summary.text, ms: Date.now() - t0 };
}

/**
 * The finished card as one PNG (final state, no video needed): all layers composited at their resting positions. Used for the
 * per-stage comparison stills.
 */
export async function compositeStill(a: TcAssets, fxFrame = 5): Promise<Buffer> {
  const read = async (p: string) => sharp(p).ensureAlpha().png().toBuffer();
  const lastStats = a.statsPattern.replace("%03d", String(TT.statsFrames - 1).padStart(3, "0"));
  const arrowFile = a.arrowPattern.replace("%03d", "004");
  const fxFile = a.fxPattern.replace("%03d", String(fxFrame).padStart(3, "0"));
  const bgBuf = await sharp(a.bg).extract({ left: 40, top: 40, width: W, height: H }).toBuffer();
  const beams = await sharp(a.beams).extract({ left: 160, top: 0, width: W, height: H }).toBuffer();
  const items: { path: string; l: Layer }[] = [
    { path: a.card.path, l: a.card },
    { path: fxFile, l: a.card },
    { path: a.cutout.path, l: a.cutout },
    { path: a.topBar.path, l: a.topBar },
    { path: a.pill.path, l: a.pill },
    { path: a.flag.path, l: a.flag },
    { path: a.badge.path, l: a.badge },
    { path: a.name.path, l: a.name },
    { path: a.clubFrom.path, l: a.clubFrom },
    { path: a.clubTo.path, l: a.clubTo },
    { path: arrowFile, l: { ...a.card, x: Math.round(ARROW.cx - ARROW.w / 2), y: ARROW.y } },
    { path: lastStats, l: { ...a.card, x: STATS.x, y: STATS.y } },
    { path: a.stamp.path, l: a.stamp },
    { path: a.meterBase.path, l: a.meterBase },
    ...litSteps(a.stage).map((i) => ({ path: a.meterLit[i].path, l: a.meterLit[i] })),
    ...a.headline.map((l) => ({ path: l.path, l })),
    { path: a.summary.path, l: a.summary },
  ];
  const comp = [{ input: beams, left: 0, top: 0 }];
  for (const it of items) comp.push({ input: await read(it.path), left: Math.round(it.l.x), top: Math.round(it.l.y) });
  return sharp(bgBuf).composite(comp).png().toBuffer();
}

// --- alignment check ----------------------------------------------------------------------------------------------------

export interface InkCheck {
  name: string;
  /** Expected axis (absolute x) and the measured centre of the ink. */
  axis: number;
  center: number;
  box: { x: number; y: number; w: number; h: number };
}

/** Measures the ink of the centred layers against the axis they should sit on (stats columns, name, left column, club cells, arrow...). */
export async function alignmentReport(a: TcAssets, statsCols: number): Promise<InkCheck[]> {
  const ink = async (path: string, l: Layer) => {
    const { info } = await sharp(path).ensureAlpha().trim({ threshold: 24 }).toBuffer({ resolveWithObject: true });
    const x = l.x + Math.abs(info.trimOffsetLeft ?? 0);
    const y = l.y + Math.abs(info.trimOffsetTop ?? 0);
    return { x, y, w: info.width, h: info.height, c: x + info.width / 2 };
  };
  const out: InkCheck[] = [];
  const add = async (name: string, path: string, l: Layer, axis: number) => {
    const r = await ink(path, l);
    out.push({ name, axis, center: r.c, box: { x: r.x, y: r.y, w: r.w, h: r.h } });
  };
  const colAxis = CARD.x + COL.axis;
  await add("stage chip", a.stamp.path, a.stamp, colAxis);
  await add("position pill", a.pill.path, a.pill, colAxis);
  await add("flag", a.flag.path, a.flag, colAxis);
  await add("club badge", a.badge.path, a.badge, colAxis);
  await add("name block", a.name.path, a.name, CARD.x + AXIS);
  await add("FROM cell", a.clubFrom.path, a.clubFrom, CARD.x + XFER.leftAxis);
  await add("TO cell", a.clubTo.path, a.clubTo, CARD.x + XFER.rightAxis);
  await add("arrow (frame 4)", a.arrowPattern.replace("%03d", "004"), { ...a.card, x: Math.round(ARROW.cx - ARROW.w / 2), y: ARROW.y }, CARD.x + AXIS);
  const colW = CONTENT_W / statsCols;
  const statsFile = a.statsPattern.replace("%03d", String(TT.statsFrames - 1).padStart(3, "0"));
  // each stats column: crop the column out of the final frame and measure it
  for (let i = 0; i < statsCols; i++) {
    const buf = await sharp(statsFile).extract({ left: Math.round(i * colW), top: 0, width: Math.round(colW), height: REL_STATS_H }).png().toBuffer();
    const { info } = await sharp(buf).trim({ threshold: 24 }).toBuffer({ resolveWithObject: true });
    const x = STATS.x + Math.round(i * colW) + Math.abs(info.trimOffsetLeft ?? 0);
    out.push({ name: `stats column ${i + 1}`, axis: STATS.x + i * colW + colW / 2, center: x + info.width / 2, box: { x, y: STATS.y + Math.abs(info.trimOffsetTop ?? 0), w: info.width, h: info.height } });
  }
  for (const [i, l] of a.headline.entries()) await add(`headline line ${i + 1}`, l.path, l, CARD.x + AXIS);
  await add("summary", a.summary.path, a.summary, CARD.x + AXIS);
  return out;
}
const REL_STATS_H = STATS.h;

/** The finished card with the layout grid on top: card box, frame, content margins, axes, row lines, safe zones and the ink boxes. */
export async function debugGridPng(a: TcAssets, statsCols: number): Promise<{ png: Buffer; report: InkCheck[] }> {
  const report = await alignmentReport(a, statsCols);
  const still = await compositeStill(a);
  const X = (rel: number) => CARD.x + rel;
  const Y = (rel: number) => CARD.y + rel;
  const line = (x1: number, y1: number, x2: number, y2: number, color: string, dash = "") => `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${color}" stroke-width="1.5" ${dash ? `stroke-dasharray="${dash}"` : ""}/>`;
  const label = (x: number, y: number, t: string, color: string, anchor = "start") => `<text x="${x}" y="${y}" font-family="Figtree" font-weight="700" font-size="15" fill="${color}" text-anchor="${anchor}" stroke="#000" stroke-width="3" paint-order="stroke">${t}</text>`;
  const rows: [string, number][] = [["chip centre", REL.chipCy], ["pill", REL.pillY], ["flag", REL.flagY], ["badge", REL.badgeY], ["name bottom", REL.nameBottom], ["plate top", REL.plateTop], ["FROM/TO", REL.xferY], ["divider", REL.dividerY], ["stats", REL.statsY], ["meter", REL.meterY]];
  const cyan = "#00E5FF";
  const mag = "#FF2BD6";
  const parts: string[] = [];
  parts.push(`<rect x="${CARD.x}" y="${CARD.y}" width="${CARD.w}" height="${CARD.h}" fill="none" stroke="#fff" stroke-width="2" stroke-dasharray="10 6"/>`);
  parts.push(`<rect x="${X(FR)}" y="${Y(FR)}" width="${CARD.w - 2 * FR}" height="${CARD.h - 2 * FR}" fill="none" stroke="${cyan}" stroke-width="1" stroke-dasharray="4 4" opacity="0.7"/>`);
  for (const x of [X(M), X(CARD.w - M)]) parts.push(line(x, 0, x, H, cyan, "6 6"));
  parts.push(line(X(AXIS), 0, X(AXIS), H, mag));
  parts.push(line(X(COL.axis), CARD.y, X(COL.axis), Y(430), mag));
  parts.push(line(X(XFER.leftAxis), Y(REL.xferY), X(XFER.leftAxis), Y(REL.dividerY), mag));
  parts.push(line(X(XFER.rightAxis), Y(REL.xferY), X(XFER.rightAxis), Y(REL.dividerY), mag));
  for (let i = 1; i < statsCols; i++) parts.push(line(X(M + (CONTENT_W / statsCols) * i), Y(REL.statsY), X(M + (CONTENT_W / statsCols) * i), Y(REL.statsY + REL_STATS_H), "#FFD24A", "3 3"));
  for (const [name, rel] of rows) {
    parts.push(line(CARD.x - 20, Y(rel), CARD.x + CARD.w + 20, Y(rel), "#7CFF6B", "2 8"));
    parts.push(label(CARD.x - 24, Y(rel) + 5, name, "#7CFF6B", "end"));
  }
  // safe zones
  parts.push(line(0, SAFE.top, W, SAFE.top, "#FF4D4D", "12 8"), line(0, H - SAFE.bottom, W, H - SAFE.bottom, "#FF4D4D", "12 8"), line(W - SAFE.right, 0, W - SAFE.right, H, "#FF4D4D", "12 8"));
  parts.push(label(W - 8, SAFE.top - 6, "TOP SAFE 220", "#FF4D4D", "end"), label(W - 8, H - SAFE.bottom - 6, "BOTTOM SAFE 420", "#FF4D4D", "end"), label(W - SAFE.right - 6, 300, "RIGHT SAFE 150", "#FF4D4D", "end"));
  // ink boxes + deviation
  for (const c of report) {
    const dev = c.center - c.axis;
    parts.push(`<rect x="${c.box.x}" y="${c.box.y}" width="${c.box.w}" height="${c.box.h}" fill="none" stroke="#FFD24A" stroke-width="1.2"/>`);
    parts.push(`<circle cx="${c.center}" cy="${c.box.y + c.box.h / 2}" r="3.5" fill="#FFD24A"/>`);
    void dev;
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">${parts.join("")}</svg>`;
  const overlay = await sharp(Buffer.from(svg), { density: 72 }).png().toBuffer();
  void ARROW;
  return { png: await sharp(still).composite([{ input: overlay, left: 0, top: 0 }]).png().toBuffer(), report };
}

// --- render -----------------------------------------------------------------------------------------------------------

export interface TransferCardResult {
  path: string;
  /** 1080x1920 frame of the finished card (headline and summary showing), before the end beat. */
  stillPath: string;
  durationSec: number;
  bytes: number;
  voiced: boolean;
  spokenText: string;
  summaryShown: string;
  timeline: TcTimeline;
  /** Milliseconds per stage. */
  timings: { layers: number; voice: number; ffmpeg: number; total: number };
  /** The drawn layers, for the debug grid. */
  assets: TcAssets;
}

export const TC_MAX_BYTES = 8 * 1024 * 1024;

export async function renderTransferCard(input: TransferCardInput, outDir: string, log: Logger): Promise<TransferCardResult> {
  const started = Date.now();
  mkdirSync(outDir, { recursive: true });

  // Layers and the voice are independent until the timeline: run them side by side.
  const layersTask = prepareTransferCard(input, outDir);
  const voiceTask = (async () => {
    const t0 = Date.now();
    if (!input.voice) return { voice: null, script: null as TransferScript | null, ms: 0 };
    const script = transferScript(input.stage, input.headline, input.summary, input.voiceover);
    log.info(`voice script: ${script.text}`);
    const segments = [
      { key: "headline", chunks: script.headline },
      ...(script.summary.length ? [{ key: "summary", chunks: script.summary }] : []),
      { key: "end", chunks: [{ text: END_SPOKEN, pauseMs: 0 }] },
    ];
    const spoken = await speakSegments(segments, join(outDir, "layers"), log, input.ttsVoice);
    return { voice: spoken, script, ms: Date.now() - t0 };
  })();
  const [{ assets, summaryShown, ms: layersMs }, { voice: spoken, script, ms: voiceMs }] = await Promise.all([layersTask, voiceTask]);

  let voice: TcPlan["voice"] = null;
  let tl: TcTimeline | null = null;
  if (spoken) {
    const { headline, summary, end } = spoken;
    const tries: { summary?: SpokenClip; end?: SpokenClip }[] = [{ summary, end }, { summary }, { end }, {}];
    for (const [i, t] of tries.entries()) {
      const candidate = transferTimeline({ headlineSec: headline.durationSec, summarySec: t.summary?.durationSec, endSec: t.end?.durationSec });
      if (!candidate) continue;
      tl = candidate;
      voice = { headline, ...t };
      if (i > 0) log.warn("transfer card: the full speech exceeds the length cap, some of it is not voiced");
      break;
    }
  }
  tl ??= transferTimeline()!;

  const path = join(outDir, "transfer-card.mp4");
  const stillPath = join(outDir, "card.png");
  const t1 = Date.now();
  await runFfmpeg(buildTransferArgs({ assets, tl, voice, out: path }), 240_000);
  const ffmpegMs = Date.now() - t1;
  const bytes = statSync(path).size;
  if (bytes > TC_MAX_BYTES) throw new Error(`transfer card is ${(bytes / 1048576).toFixed(1)} MB, over the ${TC_MAX_BYTES / 1048576} MB limit`);
  await runFfmpeg(["-ss", f2(Math.min(tl.endStart - 0.2, tl.summaryAt + 1.0)), "-i", path, "-frames:v", "1", stillPath], 30_000);
  const durationSec = await probeDuration(path);
  return {
    path,
    stillPath,
    durationSec,
    bytes,
    voiced: !!voice,
    spokenText: voice && script ? `${script.text} ${END_SPOKEN}` : "",
    summaryShown,
    timeline: tl,
    timings: { layers: layersMs, voice: voiceMs, ffmpeg: ffmpegMs, total: Date.now() - started },
    assets,
  };
}

/** Final-state still of a card (PNG, no ffmpeg, no voice): for comparing the five stages side by side. */
export async function renderTransferStill(input: TransferCardInput, outDir: string): Promise<{ path: string; summaryShown: string; ms: number }> {
  const t0 = Date.now();
  mkdirSync(outDir, { recursive: true });
  const { assets, summaryShown } = await prepareTransferCard(input, outDir);
  const path = join(outDir, `still-${input.stage}.png`);
  await sharp(await compositeStill(assets)).toFile(path);
  return { path, summaryShown, ms: Date.now() - t0 };
}
