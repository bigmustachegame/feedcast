// "Transfer pack" Reel for @transferpacks (1080x1920, about 10 s). The page owner's dark foil pack drops in, tilts and glints while a
// riser builds, tears open with a flash, and a player card flies out. The card is the owner's artwork with the live parts laid into its slots (cutout, name, position and
// flag, FROM and TO crests with club names, counting stats, deal-stage chip, heat meter) tilts gently in 3D while it is held; one voice line tells the story; at the end the card
// flips over to its BACK (the artwork with the logo). The deal stage (cold / warm / hot / sealed / packed) is an INPUT and drives
// the colours, effects, stamp and meter. The whole sound track is synthesised (sfx.py) and synced to the same timeline.
// Same stack as the news Reel: layers are drawn once (transferCardLayers.ts, transferCardPack.ts), ffmpeg only moves, fades and tilts
// them (perspective filter), so a render takes seconds. Not wired into the live pipeline: see scripts/sample-transfer-card.ts.
//
//   0.0-0.4  s  pack drops in, thud                0.4-1.6 s  pack wobbles in 3D, specular glints, glow, riser
//   1.6 s       tear: flash, rays, the top seal flies off, impact; the card flies out of the pack and lands (2.05 s), holo sweep
//   2.1-3.5  s  cutout rises (may break out above the photo window), stage chip (2.8 s), heat meter, position, flag, name
//   3.0 s       voice line starts
//   4.0-4.4  s  FROM club, TO club slide in, the swap glyph lights up;   4.75-6.3 s stats count up;   second foil sweep
//   flipAt      the card flips to its back (0.8 s), gold sweep, then a short hold
// Instagram safe zones kept clear of important content: top 220 px, bottom 420 px, right 150 px.

import { mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";
import type { Logger } from "../publish/http.js";
import { crestBadgePng } from "./clubCrest.js";
import { STAGE_THEMES, stageIndex, type DealStage } from "./dealStage.js";
import { probeDuration, runFfmpeg } from "./ffmpeg.js";
import { PAUSE_MS, commaPhrases, type Chunk } from "./script.js";
import { exportSfxOnly, mixAudio, renderMusic, renderSfx, type Loudness, type SfxEvents } from "./sfx.js";
import {
  ARROW,
  AXIS,
  CARD,
  LAY,
  H,
  PACK,
  SAFE,
  STATS,
  W,
  arrowFrames,
  backgroundPng,
  beamsPng,
  cardLayer,
  clubCellLayer,
  flagLayer,
  positionLayer,
  cutoutLayer,
  flashPng,
  litSteps,
  meterLayers,
  moneyLayer,
  nameLayer,
  raysPng,
  shimmerFrames,
  stageFxFrames,
  stampLayer,
  statsFrames,
  writeFile,
  type CardContent,
  type CutoutFace,
  type Layer,
} from "./transferCardLayers.js";
import { EMBLEM_BOX, cardBackLayer, coverEmblemBox, packCoverLayer, packLayers } from "./transferCardPack.js";
import { TP } from "./transferPacksBrand.js";
import { speakSegments, type SpokenClip } from "./voice.js";

export const TC_FPS = 30;
export const TC_MAX_SEC = 15;
export const TC_MIN_SEC = 9;

/** The choreography, in seconds. */
export const TT = {
  packDrop: 0.4,
  tear: 1.6,
  flyDur: 0.45,
  land: 2.05,
  shimmer1: 2.1,
  fx: 1.9,
  cutout: 2.1,
  stamp: 2.8,
  meter: 3.0,
  pill: 3.2,
  flag: 3.3,
  badge: 3.4,
  name: 3.5,
  /** The money plate (only when the news states an amount): after the name, before the clubs. */
  money: 3.75,
  clubFrom: 4.0,
  clubTo: 4.2,
  arrow: 4.4,
  stats: 4.75,
  statsFrames: 46,
  /** The voice line starts here, once the card is revealed. */
  voice: 3.0,
  /** Earliest moment the card flips to its back. */
  minFlip: 7.3,
  flipDur: 0.8,
  /** Ending: after the flip the back keeps swaying for `settleAt`, eases to rest over `settleDur`, then the end frame holds still for `endHold`. */
  settleAt: 0.6,
  settleDur: 1.2,
  endHold: 1.6,
  /** Seconds the back is shown after the flip (settleAt + settleDur + endHold). */
  backHold: 3.4,
  /** Fade-out of the sound at the end. */
  audioFade: 0.8,
};

export interface TransferCardInput extends CardContent {
  /** Transparent PNG of the player (src/render/cutout.ts). */
  cutoutPath: string;
  /** Speak the line (Kokoro af_heart). Off by default: the transferpacks Reels have no voice-over (only the sample script sets it). */
  voice?: boolean;
  ttsVoice?: string;
  /** The one spoken line (said once the card is revealed). */
  voiceover?: string;
  /** Synthesised sound effects (default true). */
  sfx?: boolean;
  /** Scale of the player cutout (1 = as before; about 1.28 = head and upper chest, a tighter crop that hides most of the kit). */
  cutoutZoom?: number;
  /** Face found in the cutout (eye midpoint, face height): the face then sits at the same size and place on every card (FACE_SLOT). */
  cutoutFace?: CutoutFace;
  /** Synthesised music bed, one mood per stage (default true unless a voice-over is spoken). */
  music?: boolean;
  /** Seed of the sound (derive from the post id): the same seed renders the same effects and music. */
  seed?: number;
}

// --- script -----------------------------------------------------------------------------------------------------------

/** The spoken line as chunks (commas become short pauses, as in the news Reel). */
export function transferScript(voiceover: string): Chunk[] {
  const phrases = commaPhrases(voiceover.trim());
  return phrases.map((text, i) => ({ text, pauseMs: i === phrases.length - 1 ? 0 : PAUSE_MS.comma }));
}

// --- timeline ---------------------------------------------------------------------------------------------------------

export interface TcTimeline {
  total: number;
  /** Seconds when the card starts flipping to its back / is edge-on / has landed on the back. */
  flipAt: number;
  flipMid: number;
  flipEnd: number;
  voiceAt?: number;
}

/** The opening is fixed; the flip waits for the voice line to finish (never before TT.minFlip). null when it would be too long. */
export function transferTimeline(voiceSec?: number | null): TcTimeline | null {
  const voiceEnd = voiceSec ? TT.voice + voiceSec : 0;
  const flipAt = +Math.max(TT.minFlip, voiceEnd + 0.4).toFixed(2);
  const flipEnd = +(flipAt + TT.flipDur).toFixed(2);
  const total = +Math.max(TC_MIN_SEC, flipEnd + TT.backHold).toFixed(2);
  if (total > TC_MAX_SEC) return null;
  return { total, flipAt, flipMid: +(flipAt + TT.flipDur / 2).toFixed(2), flipEnd, voiceAt: voiceSec ? TT.voice : undefined };
}

/** Moments for the sound track (sfx.py), derived from the same choreography. */
export function sfxEvents(stage: DealStage, tl: TcTimeline): SfxEvents {
  const steps = stage === "packed" ? [0, 1, 2, 3, 4] : Array.from({ length: stageIndex(stage) + 1 }, (_v, i) => i);
  const statsDur = TT.statsFrames / TC_FPS;
  return {
    duration: tl.total,
    stage,
    t: {
      packDrop: TT.packDrop,
      tear: TT.tear,
      land: TT.land,
      shimmer: TT.shimmer1,
      stamp: TT.stamp,
      meter: TT.meter,
      pill: TT.pill,
      flag: TT.flag,
      badge: TT.badge,
      name: TT.name,
      clubFrom: TT.clubFrom,
      clubTo: TT.clubTo,
      arrow: TT.arrow,
      stats: TT.stats,
      statsDur,
      flipAt: tl.flipAt,
      flipMid: tl.flipMid,
      flipEnd: tl.flipEnd,
    },
    meterSteps: steps.map((i) => +(TT.meter + 0.14 * i).toFixed(2)),
    glints: [+(TT.stats + statsDur + 0.1).toFixed(2), +(tl.flipEnd + 0.95).toFixed(2)],
    tickCount: 18,
    fadeOut: TT.audioFade,
  };
}

// --- ffmpeg -----------------------------------------------------------------------------------------------------------

const f2 = (n: number) => n.toFixed(2);
const clamp01 = (e: string) => `min(max(${e},0),1)`;
/** Progress 0..1 of a time window as an ffmpeg expression (tv = the time variable: "t", or "(in/30)" inside perspective). */
const prog = (at: number, dur: number, tv = "t") => clamp01(`(${tv}-${f2(at)})/${f2(dur)}`);
const ease3 = (p: string) => `(1-pow(1-${p},3))`;
const easeIO = (p: string) => `((1-cos(PI*${p}))/2)`;
/** Decaying shake after an impact at `at`, as ffmpeg expressions. */
const shakeX = (at: number, amp: number) => `if(gte(t,${f2(at)}),${amp}*exp(-(t-${f2(at)})*7)*sin(58*(t-${f2(at)})),0)`;
const shakeY = (at: number, amp: number) => `if(gte(t,${f2(at)}),${f2(amp * 0.7)}*exp(-(t-${f2(at)})*7)*cos(51*(t-${f2(at)})),0)`;

/** Canvas of the tilting card group: the card layer (with its glow), the cutout that breaks out at the top and the stage effects. */
export const GRP = { x: 0, y: 100, w: 1080, h: 1500 };
/** Gentle tilt while the card is held, degrees: around the vertical axis (th) and the horizontal axis (ph). */
const holdTilt = (tv: string) => {
  const ramp = clamp01(`(${tv}-${f2(TT.land)})/0.9`);
  return { th: `7.5*${ramp}*sin(1.45*(${tv}-${f2(TT.land)}))`, ph: `3.4*${ramp}*sin(1.05*(${tv}-${f2(TT.land)})+0.9)` };
};
/** perspective filter corners for a canvas of w x h turned by th (vertical axis) and ph (horizontal axis) degrees, seen from `dist` px. */
function perspectiveOpts(w: number, hh: number, th: string, ph: string, dist = 2600): string {
  const T = `((${th})*PI/180)`;
  const P = `((${ph})*PI/180)`;
  const corner = (u: number, v: number): [string, string] => {
    const z1 = `(${u}*sin(${T}))`;
    const y2 = `(${v}*cos(${P})-${z1}*sin(${P}))`;
    const z2 = `(${v}*sin(${P})+${z1}*cos(${P}))`;
    const s = `(${dist}/(${dist}+${z2}))`;
    return [`${w / 2}+${u}*cos(${T})*${s}`, `${hh / 2}+${y2}*${s}`];
  };
  const hw = w / 2;
  const h2 = hh / 2;
  const cs = [corner(-hw, -h2), corner(hw, -h2), corner(-hw, h2), corner(hw, h2)];
  return cs.map(([x, y], i) => `x${i}='${x}':y${i}='${y}'`).join(":") + ":sense=destination:eval=frame:interpolation=linear";
}

export interface TcAssets {
  stage: DealStage;
  bg: string;
  beams: string;
  aura: Layer;
  packBody: Layer;
  packStrip: Layer;
  packGlarePattern: string;
  packGlareFrames: number;
  card: Layer;
  back: Layer;
  flash: string;
  rays: string;
  shimmerPattern: string;
  shimmerFrames: number;
  backShimmerPattern: string;
  fxPattern: string;
  fxFrames: number;
  cutout: Layer;
  pill: Layer;
  flag: Layer;
  name: Layer;
  /** Money plate (bid / asking / fee); absent when the news states no amount. */
  money?: Layer;
  stamp: Layer;
  meterBase: Layer;
  /** Lit meter steps, index = step (0 cold .. 4 packed); only the ones the stage uses are present. */
  meterLit: Record<number, Layer>;
  clubFrom: Layer;
  clubTo: Layer;
  arrowPattern: string;
  statsPattern: string;
}

export interface TcPlan {
  assets: TcAssets;
  tl: TcTimeline;
  /** Finished audio track (WAV) or null for silence. */
  audio: string | null;
  out: string;
}

/** The full ffmpeg argument list. Exported for tests (shape of the filter graph). */
export function buildTransferArgs(p: TcPlan): string[] {
  const { assets: a, tl } = p;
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

  const tear = TT.tear;
  const pk = a.packBody;
  still("bg", a.bg);
  still("beams", a.beams);
  still("aura", a.aura.path, tear + 0.7);
  still("card", a.card.path);
  still("cardG", a.card.path);
  still("packBody", a.packBody.path, tear + 0.7);
  still("packStrip", a.packStrip.path, tear + 0.8);
  still("packBodyG", a.packBody.path, tear + 0.2);
  still("packStripG", a.packStrip.path, tear + 0.2);
  seq("glare", a.packGlarePattern);
  still("rays1", a.rays, 1.2);
  seq("sh1", a.shimmerPattern);
  seq("sh2", a.shimmerPattern);
  seq("shb1", a.backShimmerPattern);
  seq("shb2", a.backShimmerPattern);
  seq("fx", a.fxPattern);
  still("cutout", a.cutout.path);
  still("pill", a.pill.path);
  still("flag", a.flag.path);
  still("name", a.name.path);
  if (a.money) still("money", a.money.path);
  still("clubFrom", a.clubFrom.path);
  still("clubTo", a.clubTo.path);
  seq("arrow", a.arrowPattern);
  seq("stats", a.statsPattern);
  still("stamp", a.stamp.path);
  if (bigStamp) still("rays2", a.rays, 1.2);
  still("meterBase", a.meterBase.path);
  for (const i of Object.keys(a.meterLit)) still(`lit${i}`, a.meterLit[Number(i)].path);
  still("back", a.back.path);
  still("flash1", a.flash, tear + 1.0);
  still("flash2", a.flash, TT.land + 1.0);
  still("flash3", a.flash, TT.stamp + 1.4);
  still("flash4", a.flash, tl.flipEnd + 1.0);

  const f: string[] = [];
  f.push(`color=c=0x0A0A0A:s=${W}x${H}:r=${TC_FPS}:d=${f2(D)}[base]`);

  /** An overlay chain: `prev` is the running label; (ox, oy) is subtracted from every position (for the group canvases). */
  const chain = (start: string, tag: string, ox: number, oy: number, fmt: string) => {
    const c = { prev: start, n: 0 };
    const ov = (label: string, x: string, y: string, extra = "") => {
      const out = `${tag}${c.n++}`;
      const dyn = /\bt\b/.test(x + y);
      const X = ox ? `(${x})-${ox}` : x;
      const Y = oy ? `(${y})-${oy}` : y;
      f.push(`[${c.prev}][${label}]overlay=x='${X}':y='${Y}':eval=${dyn ? "frame" : "init"}:format=${fmt}${extra}[${out}]`);
      c.prev = out;
    };
    /** A still layer that fades in and slides (cubic ease-out); optional fade-out and a slow float after landing. `par` shifts it with the tilt. */
    const layer = (key: string, l: Layer, inAt: number, inDur: number, slideX = 0, slideY = 0, floatPx = 0, outAt: number | null = null, par = { x: "0", y: "0" }) => {
      const lab = `${tag}l_${key}`;
      const out = outAt === null ? "" : `,fade=t=out:st=${f2(outAt)}:d=0.2:alpha=1`;
      f.push(`[${names[key]}:v]format=rgba,fade=t=in:st=${f2(inAt)}:d=${f2(Math.min(inDur, 0.6))}:alpha=1${out}[${lab}]`);
      const e = `pow(1-${prog(inAt, inDur)},3)`;
      const fl = floatPx ? `+${floatPx}*sin(1.3*t)*${clamp01(`(t-${f2(inAt + inDur)})/1`)}` : "";
      ov(lab, `${l.x}+${slideX}*${e}+(${par.x})`, `${l.y}+${slideY}*${e}${fl}+(${par.y})`);
    };
    return { c, ov, layer };
  };

  // --- backdrop: 40 px oversize, shakes with the card landing (a third of the card's shake, so it reads as depth)
  const sX = shakeX(TT.land, 17);
  const sY = shakeY(TT.land, 17);
  const main = chain("base", "o", 0, 0, "rgb");
  f.push(`[${names.bg}:v]format=rgba[bgf]`);
  main.ov("bgf", `-40+0.35*(${sX})+0.5*(0.3+8*${prog(TT.packDrop, tear - TT.packDrop)})*sin(70*t)*(1-${prog(tear, 0.1)})`, `-40+0.35*(${sY})`);
  f.push(`[${names.beams}:v]format=rgba,fade=t=in:st=0.1:d=1.2:alpha=1[bm]`);
  main.ov("bm", `-160+55*sin(0.5*min(t,${f2(tl.flipEnd + TT.settleAt + TT.settleDur)}))`, "0");

  // --- pack phase: drops in (thud), wobbles in 3D with specular glints, shakes harder and harder, tears open at TT.tear
  const dropE = `pow(1-${prog(0, TT.packDrop)},3)`;
  const dx = `(0.4+9*${prog(TT.packDrop, tear - TT.packDrop)})*sin(75*t)*(1-${prog(tear, 0.1)})`;
  const dy = `0.6*(0.4+9*${prog(TT.packDrop, tear - TT.packDrop)})*cos(63*t)*(1-${prog(tear, 0.1)})-110*${dropE}`;
  f.push(`[${names.aura}:v]format=rgba,fade=t=in:st=0.1:d=0.3:alpha=1,fade=t=out:st=${f2(tear + 0.05)}:d=0.35:alpha=1,scale=w='trunc(${a.aura.w}*(0.9+0.1*sin(11*t)+0.25*${prog(tear, 0.4)}))':h='trunc(${a.aura.h}*(0.9+0.1*sin(11*t)+0.25*${prog(tear, 0.4)}))':eval=frame[aur]`);
  main.ov("aur", `${PACK.cx}-w/2`, `${PACK.cy}-h/2`);

  // the whole pack (seal strip + body + glare) on its own canvas, then tilted; the wobble dies away exactly at the tear
  const wob = (tv: string) => `${prog(TT.packDrop + 0.05, 0.45, tv)}*(1-${prog(tear - 0.32, 0.32, tv)})`;
  f.push(`color=c=black@0:s=${PACK.canvasW}x${PACK.canvasH}:r=${TC_FPS}:d=${f2(tear + 0.05)},format=rgba[pg0]`);
  f.push(`[${names.packBodyG}:v]format=rgba[pgb]`);
  f.push(`[${names.packStripG}:v]format=rgba[pgs]`);
  f.push(`[${names.glare}:v]format=rgba,loop=loop=-1:size=${a.packGlareFrames}:start=0,setpts=N/(${TC_FPS}*TB)+0.55/TB[pgg]`);
  f.push(`[pg0][pgb]overlay=0:0:format=auto[pg1]`);
  f.push(`[pg1][pgs]overlay=0:0:format=auto[pg2]`);
  f.push(`[pg2][pgg]overlay=0:0:format=auto:enable='gte(t,0.55)'[pg3]`);
  const pth = `13*${wob("(in/30)")}*sin(10*((in/30)-${f2(TT.packDrop)}))`;
  const pph = `5*${wob("(in/30)")}*sin(7.5*((in/30)-${f2(TT.packDrop)})+1.2)`;
  f.push(`[pg3]perspective=${perspectiveOpts(PACK.canvasW, PACK.canvasH, pth, pph)}:enable='lt(t,${f2(tear)})'[pgp]`);
  main.ov("pgp", `${pk.x}+${dx}`, `${pk.y}+${dy}`, `:enable='lt(t,${f2(tear)})'`);

  // at the tear the pieces take over: the body bursts (grows, fades), the top seal flicks up and away, rotating
  f.push(`[${names.packBody}:v]format=rgba,fade=t=out:st=${f2(tear + 0.02)}:d=0.28:alpha=1,scale=w='trunc(${pk.w}*(1+0.35*${prog(tear, 0.3)}))':h='trunc(${pk.h}*(1+0.35*${prog(tear, 0.3)}))':eval=frame[pb]`);
  main.ov("pb", `${pk.x + pk.w / 2}-w/2+${dx}`, `${pk.y + pk.h / 2}-h/2+${dy}`, `:enable='gte(t,${f2(tear)})'`);
  const rot = `-0.42*pow(${prog(tear, 0.55)},1.5)`;
  f.push(`[${names.packStrip}:v]format=rgba,fade=t=out:st=${f2(tear + 0.1)}:d=0.35:alpha=1,rotate=a='${rot}':ow=iw:oh=ih:c=black@0[ps]`);
  main.ov("ps", `${pk.x}+${dx}-70*pow(${prog(tear, 0.55)},1.3)`, `${pk.y}+${dy}-430*pow(${prog(tear, 0.55)},2)`, `:enable='gte(t,${f2(tear)})'`);

  // light rays burst out of the tear
  f.push(`[${names.rays1}:v]format=rgba,setpts=PTS-STARTPTS+${f2(tear)}/TB,fade=t=out:st=${f2(tear + 0.25)}:d=0.6:alpha=1,scale=w='trunc(1400*(0.3+1.2*${ease3(prog(tear, 0.9))}))':h='trunc(1400*(0.3+1.2*${ease3(prog(tear, 0.9))}))':eval=frame[r1]`);
  main.ov("r1", `${PACK.cx}-w/2`, `${PACK.cy - 240}-h/2`, `:enable='between(t,${f2(tear)},${f2(tear + 0.9)})'`);

  // --- the card flies out of the pack (below the pack body), scale 0.42 -> 1 with a small overshoot, then the group takes over
  const P = prog(tear, TT.flyDur);
  const E = ease3(P);
  const sc = `(0.42+0.58*${E}+0.07*sin(3.14159*${P}))`;
  f.push(`[${names.card}:v]format=rgba,fade=t=in:st=${f2(tear)}:d=0.1:alpha=1,scale=w='trunc(${a.card.w}*${sc})':h='trunc(${a.card.h}*${sc})':eval=frame:flags=bicubic[cs]`);
  main.ov("cs", `${a.card.x + a.card.w / 2}-w/2+(${sX})`, `${a.card.y + a.card.h / 2}+${f2(PACK.cy - (a.card.y + a.card.h / 2))}*(1-${E})-50*sin(3.14159*${P})-h/2+(${sY})`, `:enable='between(t,${f2(tear)},${f2(TT.land)})'`);

  // --- FRONT group: everything on the card, on one transparent canvas that is tilted as a whole
  const gf = chain("g0", "g", GRP.x, GRP.y, "auto");
  f.push(`color=c=black@0:s=${GRP.w}x${GRP.h}:r=${TC_FPS}:d=${f2(D)},format=rgba[g0]`);
  const hold = holdTilt("t");
  const flipP = prog(tl.flipAt, 0.4);
  const par = { x: `-130*sin((${hold.th})*PI/180)*(1-${flipP})`, y: `55*sin((${hold.ph})*PI/180)*(1-${flipP})` };
  f.push(`[${names.cardG}:v]format=rgba[gcard]`);
  gf.ov("gcard", String(a.card.x), String(a.card.y));
  const shimmer = (c: ReturnType<typeof chain>, name: string, at: number, frames: number, x: number, y: number) => {
    f.push(`[${names[name]}:v]format=rgba,setpts=PTS-STARTPTS+${f2(at)}/TB[${name}f]`);
    c.ov(`${name}f`, String(x), String(y), `:enable='between(t,${f2(at)},${f2(at + frames / TC_FPS)})'`);
  };
  f.push(`[${names.fx}:v]format=rgba,loop=loop=-1:size=${a.fxFrames}:start=0,setpts=N/(${TC_FPS}*TB)+${f2(TT.fx)}/TB,fade=t=in:st=${f2(TT.fx)}:d=0.6:alpha=1[fxf]`);
  gf.ov("fxf", String(a.card.x), String(a.card.y), `:enable='gte(t,${f2(TT.fx)})'`);
  shimmer(gf, "sh1", TT.shimmer1, 22, CARD.x, CARD.y);
  // the cutout fades in without moving or parallax: its cut edges (name band, card border) must stay exactly on the artwork
  gf.layer("cutout", a.cutout, TT.cutout, 1.05);
  gf.layer("pill", a.pill, TT.pill, 0.45, -40, 0);
  gf.layer("flag", a.flag, TT.flag, 0.45, 40, 0);
  gf.layer("name", a.name, TT.name, 0.7, 0, 60);
  // static text: it fades in and slides, the figures themselves never change, so any paused frame is right
  if (a.money) gf.layer("money", a.money, TT.money, 0.5, 0, 26);
  gf.layer("clubFrom", a.clubFrom, TT.clubFrom, 0.65, -70, 0);
  gf.layer("clubTo", a.clubTo, TT.clubTo, 0.65, 70, 0);
  f.push(`[${names.arrow}:v]format=rgba,loop=loop=-1:size=${ARROW.frames}:start=0,setpts=N/(${TC_FPS}*TB)+${f2(TT.arrow)}/TB,fade=t=in:st=${f2(TT.arrow)}:d=0.35:alpha=1[arrf]`);
  gf.ov("arrf", String(Math.round(ARROW.cx - ARROW.w / 2)), String(ARROW.y), `:enable='gte(t,${f2(TT.arrow)})'`);
  // stats counter: one frame per 1/30 s, the last frame holds
  f.push(`[${names.stats}:v]format=rgba,setpts=PTS-STARTPTS+${f2(TT.stats)}/TB,fade=t=in:st=${f2(TT.stats)}:d=0.3:alpha=1[stf]`);
  gf.ov("stf", String(STATS.x), String(STATS.y), `:enable='gte(t,${f2(TT.stats)})'`);
  shimmer(gf, "sh2", TT.stats + TT.statsFrames / TC_FPS + 0.1, 22, CARD.x, CARD.y);
  // deal stage: stamp slams on (scale 1.9 -> 1), heat meter fills step by step up to the active one
  const S = TT.stamp;
  const SS = `(1+0.9*pow(1-${prog(S, 0.16)},3))`;
  f.push(`[${names.stamp}:v]format=rgba,fade=t=in:st=${f2(S)}:d=0.06:alpha=1,scale=w='trunc(${a.stamp.w}*${SS})':h='trunc(${a.stamp.h}*${SS})':eval=frame[stp]`);
  gf.ov("stp", `${a.stamp.x + a.stamp.w / 2}-w/2+${shakeX(S + 0.16, 10)}`, `${a.stamp.y + a.stamp.h / 2}-h/2+${shakeY(S + 0.16, 10)}`);
  gf.layer("meterBase", a.meterBase, TT.meter, 0.35, 0, 0);
  const keep = a.stage === "packed";
  for (const i of litSteps(a.stage).length > 1 ? [0, 1, 2, 3, 4] : Array.from({ length: stageIdx + 1 }, (_v, k) => k)) {
    const at = TT.meter + 0.14 * i;
    // steps below the active one flash as the meter climbs, then dim again; the active step (or every step at PACKED) stays lit
    gf.layer(`lit${i}`, a.meterLit[i], at, 0.12, 0, 0, 0, keep || i === stageIdx ? null : at + 0.3);
  }
  // tilt: gentle while held, then over onto the back; the front is gone once it is edge-on
  const fph = `(${holdTilt("(in/30)").ph})*(1-${easeIO(prog(tl.flipAt, 0.4, "(in/30)"))})`;
  const fthIn = `(${holdTilt("(in/30)").th})*(1-${easeIO(prog(tl.flipAt, 0.4, "(in/30)"))})+88.5*${easeIO(prog(tl.flipAt, 0.4, "(in/30)"))}`;
  f.push(`[${gf.c.prev}]perspective=${perspectiveOpts(GRP.w, GRP.h, fthIn, fph)}:enable='between(t,${f2(TT.land)},${f2(tl.flipMid)})'[gfront]`);
  main.ov("gfront", `${GRP.x}+(${sX})`, `${GRP.y}+(${sY})`, `:enable='between(t,${f2(TT.land)},${f2(tl.flipMid)})'`);

  // --- BACK group: the gold back with the emblem, tilted in as the card turns over, with two light sweeps
  const gb = chain("b0", "k", GRP.x, GRP.y, "auto");
  f.push(`color=c=black@0:s=${GRP.w}x${GRP.h}:r=${TC_FPS}:d=${f2(D)},format=rgba[b0]`);
  f.push(`[${names.back}:v]format=rgba[bcard]`);
  gb.ov("bcard", String(a.back.x), String(a.back.y));
  shimmer(gb, "shb1", tl.flipEnd + 0.05, 22, CARD.x, CARD.y);
  shimmer(gb, "shb2", tl.flipEnd + 0.85, 22, CARD.x, CARD.y);
  const pbk = prog(tl.flipMid, 0.4, "(in/30)");
  const bhold = holdTilt("(in/30)");
  // the sway eases to a standstill (settle), so the end frame is a still hold
  const rest = `(1-${easeIO(prog(tl.flipEnd + TT.settleAt, TT.settleDur, "(in/30)"))})`;
  const bth = `-88.5*(1-${easeIO(pbk)})+(${bhold.th})*${easeIO(pbk)}*${rest}`;
  const bph = `(${bhold.ph})*${easeIO(pbk)}*${rest}`;
  f.push(`[${gb.c.prev}]perspective=${perspectiveOpts(GRP.w, GRP.h, bth, bph)}:enable='gte(t,${f2(tl.flipMid)})'[gback]`);
  main.ov("gback", String(GRP.x), String(GRP.y), `:enable='gte(t,${f2(tl.flipMid)})'`);

  // --- flashes: the tear, the landing, the stamp, the back; big stamps (SEALED, PACKED) also burst rays
  if (bigStamp) {
    f.push(`[${names.rays2}:v]format=rgba,setpts=PTS-STARTPTS+${f2(S + 0.12)}/TB,fade=t=out:st=${f2(S + 0.35)}:d=0.6:alpha=1,scale=w='trunc(1100*(0.3+1.0*${ease3(prog(S + 0.12, 0.9))}))':h='trunc(1100*(0.3+1.0*${ease3(prog(S + 0.12, 0.9))}))':eval=frame[r2]`);
    main.ov("r2", `${a.stamp.x + a.stamp.w / 2}-w/2`, `${a.stamp.y + a.stamp.h / 2}-h/2`, `:enable='between(t,${f2(S + 0.12)},${f2(S + 1.0)})'`);
  }
  const flash = (key: string, at: number, strength: number, tail: number) => {
    f.push(`[${names[key]}:v]format=rgba,colorchannelmixer=aa=${strength},fade=t=in:st=${f2(at)}:d=0.03:alpha=1,fade=t=out:st=${f2(at + 0.03)}:d=${f2(tail)}:alpha=1[${key}f]`);
    main.ov(`${key}f`, "0", "0", `:enable='between(t,${f2(at)},${f2(at + 0.03 + tail)})'`);
  };
  flash("flash1", tear - 0.02, 1, 0.5);
  flash("flash2", TT.land - 0.02, 0.5, 0.35);
  flash("flash3", S + 0.14, bigStamp ? 0.8 : 0.45, 0.4);
  flash("flash4", tl.flipEnd - 0.02, 0.35, 0.4);

  f.push(`[${main.c.prev}]scale=in_range=full:out_range=tv:out_color_matrix=bt709:flags=bicubic+accurate_rnd,format=yuv420p,setsar=1[v]`);

  // audio: the finished mix (sfx.ts) or silence
  let audioMap = "[a]";
  const audioChain: string[] = [];
  if (p.audio) {
    args.push("-i", p.audio);
    audioMap = `${idx}:a`;
    idx++;
  } else {
    audioChain.push(`anullsrc=r=48000:cl=stereo,atrim=0:${f2(D)}[a]`);
  }

  args.push(
    "-filter_complex", [...f, ...audioChain].join(";"),
    "-map", "[v]", "-map", audioMap,
    "-c:v", "libx264", "-profile:v", "high", "-level:v", "4.0", "-preset", "veryfast", "-crf", "24",
    "-maxrate", "5M", "-bufsize", "10M", "-r", String(TC_FPS), "-g", "60",
    "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709",
    "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-ac", "2",
    "-t", f2(D), "-movflags", "+faststart", p.out,
  );
  return args;
}

// --- layers -----------------------------------------------------------------------------------------------------------

export interface PreparedCard {
  assets: TcAssets;
  ms: number;
}

/** Draws every layer of the card for `input.stage` into outDir/layers (PNG files). */
export async function prepareTransferCard(input: TransferCardInput, outDir: string): Promise<PreparedCard> {
  const t0 = Date.now();
  const theme = STAGE_THEMES[input.stage];
  const work = join(outDir, "layers");
  mkdirSync(work, { recursive: true });
  const save = (name: string, buf: Buffer) => writeFile(work, name, buf);
  const saveSeq = (name: string, bufs: Buffer[]) => {
    bufs.forEach((b, i) => writeFile(join(work, name), `${String(i).padStart(3, "0")}.png`, b));
    return join(work, name, "%03d.png");
  };
  const lay = (name: string, l: { buf: Buffer; x: number; y: number; w: number; h: number }): Layer => ({ path: save(name, l.buf), x: l.x, y: l.y, w: l.w, h: l.h });

  const [crestFrom, crestTo] = await Promise.all([input.from.crestPath ? crestBadgePng(input.from.crestPath, LAY.xfer.crest) : undefined, input.to.crestPath ? crestBadgePng(input.to.crestPath, LAY.xfer.crest) : undefined]);
  const [cutout, pill, flag, name, clubFrom, clubTo, stats, stamp, money] = await Promise.all([
    cutoutLayer(input.cutoutPath, theme, input.cutoutZoom ?? 1, input.cutoutFace),
    positionLayer(input),
    flagLayer(input.countryCode, input.nationality),
    nameLayer(input, theme),
    clubCellLayer(input.from.name, "left", crestFrom),
    clubCellLayer(input.to.name, "right", crestTo),
    statsFrames(input.stats, TT.statsFrames),
    stampLayer(theme),
    moneyLayer(input, theme),
  ]);
  const emblem = input.to.crestPath ? await crestBadgePng(input.to.crestPath, { w: EMBLEM_BOX * 2, h: EMBLEM_BOX * 2 }) : undefined;
  const pack = await packLayers(undefined, emblem);
  const back = await cardBackLayer();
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
    packGlarePattern: saveSeq("glare", pack.glare),
    packGlareFrames: pack.glare.length,
    card: lay("card.png", cardLayer(theme, input.from.name, input.stats.length)),
    back: lay("back.png", back),
    flash: save("flash.png", flashPng(W / 2, PACK.cy - 100)),
    rays: save("rays.png", raysPng(TP.goldLight)),
    shimmerPattern: saveSeq("shimmer", shimmerFrames(theme, 22, 0.5)),
    shimmerFrames: 22,
    backShimmerPattern: saveSeq("shimmer-back", shimmerFrames(STAGE_THEMES.sealed, 22, 0.55)),
    fxPattern: saveSeq("fx", fx),
    fxFrames: fx.length,
    cutout: lay("cutout.png", cutout),
    pill: lay("pill.png", pill),
    flag: lay("flag.png", flag),
    name: lay("name.png", name),
    ...(money ? { money: lay("money.png", money) } : {}),
    stamp: lay("stamp.png", stamp),
    meterBase: lay("meter-base.png", meter.base),
    meterLit,
    clubFrom: lay("club-from.png", clubFrom),
    clubTo: lay("club-to.png", clubTo),
    arrowPattern: saveSeq("arrow", arrowFrames()),
    statsPattern: saveSeq("stats", stats),
  };
  return { assets, ms: Date.now() - t0 };
}

/**
 * The finished card as one PNG (final state, no video needed): all layers composited at their resting positions. Used for the
 * per-stage comparison stills.
 */
export async function compositeStill(a: TcAssets, fxFrame = 5, dy = 0, extra: { input: Buffer; left: number; top: number }[] = []): Promise<Buffer> {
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
    { path: a.pill.path, l: a.pill },
    { path: a.flag.path, l: a.flag },
    { path: a.name.path, l: a.name },
    ...(a.money ? [{ path: a.money.path, l: a.money }] : []),
    { path: a.clubFrom.path, l: a.clubFrom },
    { path: a.clubTo.path, l: a.clubTo },
    { path: arrowFile, l: { ...a.card, x: Math.round(ARROW.cx - ARROW.w / 2), y: ARROW.y } },
    { path: lastStats, l: { ...a.card, x: STATS.x, y: STATS.y } },
    { path: a.stamp.path, l: a.stamp },
    { path: a.meterBase.path, l: a.meterBase },
    ...litSteps(a.stage).map((i) => ({ path: a.meterLit[i].path, l: a.meterLit[i] })),
  ];
  const comp: { input: Buffer; left: number; top: number }[] = [{ input: beams, left: 0, top: 0 }];
  for (const it of items) comp.push({ input: await read(it.path), left: Math.round(it.l.x), top: Math.round(it.l.y) + dy });
  comp.push(...extra);
  return sharp(bgBuf).composite(comp).png().toBuffer();
}

/**
 * The profile-grid cover, 1080x1920: the sealed pack (the owner's artwork) large and centred with the BUYING club's crest on it, a
 * stage-coloured rim and glow behind it and the branded background. No player, no name: it does not spoil the card. Instagram shows
 * the grid as a 3:4 centre crop (1080x1440, y 240-1680): the pack and its glow sit inside that area.
 * Falls back to the generated sealed pack when brand/transferpacks/pack.png does not exist.
 */
export const COVER_SAFE = { top: 240, bottom: 1680 };
export async function compositeCover(a: TcAssets, toCrestPath?: string): Promise<Buffer> {
  const theme = STAGE_THEMES[a.stage];
  const emblem = toCrestPath ? await crestBadgePng(toCrestPath, { w: coverEmblemBox() * 2, h: coverEmblemBox() * 2 }) : undefined;
  const pack = packCoverLayer(theme.main, emblem);
  // no wordmark under the pack: the logo is on the pack itself, under the crest
  if (!pack) return compositePackStill(a);
  const bgBuf = await sharp(a.bg).extract({ left: 40, top: 40, width: W, height: H }).toBuffer();
  return sharp(bgBuf).composite([{ input: pack, left: 0, top: 0 }]).png().toBuffer();
}

/** The sealed pack on the dark stage (frame 0.9 s of the Reel, one specular glint on it). */
export async function compositePackStill(a: TcAssets): Promise<Buffer> {
  const bgBuf = await sharp(a.bg).extract({ left: 40, top: 40, width: W, height: H }).toBuffer();
  const glare = a.packGlarePattern.replace("%03d", "009");
  const read = async (p: string) => sharp(p).ensureAlpha().png().toBuffer();
  return sharp(bgBuf)
    .composite([
      { input: await read(a.aura.path), left: a.aura.x, top: a.aura.y },
      { input: await read(a.packBody.path), left: a.packBody.x, top: a.packBody.y },
      { input: await read(a.packStrip.path), left: a.packStrip.x, top: a.packStrip.y },
      { input: await read(glare), left: a.packBody.x, top: a.packBody.y },
    ])
    .png()
    .toBuffer();
}

/** The back of the card on the dark stage. */
export async function compositeBackStill(a: TcAssets): Promise<Buffer> {
  const bgBuf = await sharp(a.bg).extract({ left: 40, top: 40, width: W, height: H }).toBuffer();
  const sweep = a.backShimmerPattern.replace("%03d", "010");
  const read = async (p: string) => sharp(p).ensureAlpha().png().toBuffer();
  return sharp(bgBuf)
    .composite([
      { input: await read(a.back.path), left: a.back.x, top: a.back.y },
      { input: await read(sweep), left: CARD.x, top: CARD.y },
    ])
    .png()
    .toBuffer();
}

// --- alignment check ----------------------------------------------------------------------------------------------------

export interface InkCheck {
  name: string;
  /** Expected axis (absolute x) and the measured centre of the ink. */
  axis: number;
  center: number;
  box: { x: number; y: number; w: number; h: number };
}

/** Measures the ink of the centred layers against the axis they should sit on (name band, FROM and TO cells, arrow, stats columns, meter). */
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
  await add("name band", a.name.path, a.name, CARD.x + AXIS);
  await add("FROM cell", a.clubFrom.path, a.clubFrom, CARD.x + LAY.xfer.leftCx);
  await add("TO cell", a.clubTo.path, a.clubTo, CARD.x + LAY.xfer.rightCx);
  await add("arrow (frame 4)", a.arrowPattern.replace("%03d", "004"), { ...a.card, x: Math.round(ARROW.cx - ARROW.w / 2), y: ARROW.y }, CARD.x + LAY.xfer.arrowCx);
  await add("stage meter", a.meterBase.path, a.meterBase, CARD.x + AXIS);
  const col = STATS.w / statsCols;
  const statsFile = a.statsPattern.replace("%03d", String(TT.statsFrames - 1).padStart(3, "0"));
  for (let i = 0; i < statsCols; i++) {
    const buf = await sharp(statsFile).extract({ left: Math.round(i * col), top: 0, width: Math.round(col), height: STATS.h }).png().toBuffer();
    const { info } = await sharp(buf).trim({ threshold: 24 }).toBuffer({ resolveWithObject: true });
    const x = STATS.x + Math.round(i * col) + Math.abs(info.trimOffsetLeft ?? 0);
    out.push({ name: `stats column ${i + 1}`, axis: STATS.x + i * col + col / 2, center: x + info.width / 2, box: { x, y: STATS.y + Math.abs(info.trimOffsetTop ?? 0), w: info.width, h: info.height } });
  }
  return out;
}

/** The finished card with its zones drawn on top: photo area, name band, transfer row, stats, meter, axis, safe zones and the ink boxes. */
export async function debugGridPng(a: TcAssets, statsCols: number): Promise<{ png: Buffer; report: InkCheck[] }> {
  const report = await alignmentReport(a, statsCols);
  const still = await compositeStill(a);
  const X = (rel: number) => CARD.x + rel;
  const Y = (rel: number) => CARD.y + rel;
  const line = (x1: number, y1: number, x2: number, y2: number, color: string, dash = "") => `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${color}" stroke-width="1.5" ${dash ? `stroke-dasharray="${dash}"` : ""}/>`;
  const label = (x: number, y: number, t: string, color: string, anchor = "start") => `<text x="${x}" y="${y}" font-family="Figtree" font-weight="700" font-size="14" fill="${color}" text-anchor="${anchor}" stroke="#000" stroke-width="3" paint-order="stroke">${t}</text>`;
  const parts: string[] = [];
  parts.push(`<rect x="${CARD.x}" y="${CARD.y}" width="${CARD.w}" height="${CARD.h}" fill="none" stroke="#fff" stroke-width="2" stroke-dasharray="10 6"/>`);
  const zones: [string, number][] = [["photo area bottom / band top", LAY.band.top], ["band bottom", LAY.band.bottom], ["transfer row", LAY.xfer.y], ["stats", LAY.stats.y], ["meter", LAY.meter.y]];
  for (const [name, rel] of zones) {
    parts.push(line(CARD.x - 20, Y(rel), CARD.x + CARD.w + 20, Y(rel), "#7CFF6B", "2 8"), label(CARD.x - 24, Y(rel) + 5, name, "#7CFF6B", "end"));
  }
  parts.push(line(X(AXIS), 0, X(AXIS), H, "#FF2BD6"));
  parts.push(line(0, SAFE.top, W, SAFE.top, "#FF4D4D", "12 8"), line(0, H - SAFE.bottom, W, H - SAFE.bottom, "#FF4D4D", "12 8"), line(W - SAFE.right, 0, W - SAFE.right, H, "#FF4D4D", "12 8"));
  parts.push(label(W - 8, SAFE.top - 6, "TOP SAFE 220", "#FF4D4D", "end"), label(W - 8, H - SAFE.bottom - 6, "BOTTOM SAFE 420", "#FF4D4D", "end"), label(W - SAFE.right - 6, 300, "RIGHT SAFE 150", "#FF4D4D", "end"));
  for (const c of report) {
    parts.push(`<rect x="${c.box.x}" y="${c.box.y}" width="${c.box.w}" height="${c.box.h}" fill="none" stroke="#FFD24A" stroke-width="1.2"/>`);
    parts.push(`<circle cx="${c.center}" cy="${c.box.y + c.box.h / 2}" r="3.5" fill="#FFD24A"/>`);
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">${parts.join("")}</svg>`;
  const overlay = await sharp(Buffer.from(svg), { density: 72 }).png().toBuffer();
  return { png: await sharp(still).composite([{ input: overlay, left: 0, top: 0 }]).png().toBuffer(), report };
}

// --- render -----------------------------------------------------------------------------------------------------------

export interface TransferCardResult {
  path: string;
  /** 1080x1920 frame of the finished card (stats counted, headline showing), just before the flip. */
  stillPath: string;
  /** The profile-grid cover (compositeCover) as PNG and as JPEG (for the Instagram cover_url). */
  coverPath: string;
  coverJpgPath: string;
  durationSec: number;
  bytes: number;
  voiced: boolean;
  spokenText: string;
  timeline: TcTimeline;
  /** Milliseconds per stage. */
  timings: { layers: number; voice: number; audio: number; ffmpeg: number; total: number };
  /** The drawn layers, for the debug grid and the pack / back stills. */
  assets: TcAssets;
  /** Effects only, loudness-normalised, for review. Null when sfx is off. */
  sfxOnlyPath: string | null;
  /** Loudness of the mix before the final normalisation (what ffmpeg measured). */
  loudness: Loudness | null;
}

export const TC_MAX_BYTES = 8 * 1024 * 1024;

export async function renderTransferCard(input: TransferCardInput, outDir: string, log: Logger): Promise<TransferCardResult> {
  const started = Date.now();
  mkdirSync(outDir, { recursive: true });
  const work = join(outDir, "layers");

  // Layers and (voice -> sound track) are independent until the final encode: run them side by side.
  const layersTask = prepareTransferCard(input, outDir);
  const audioTask = (async () => {
    const t0 = Date.now();
    let spoken: SpokenClip | null = null;
    const line = input.voiceover?.trim();
    const voiceStart = Date.now();
    if (input.voice && line) {
      log.info(`voice line: ${line}`);
      const res = await speakSegments([{ key: "line", chunks: transferScript(line) }], work, log, input.ttsVoice);
      spoken = res?.line ?? null;
    }
    const voiceMs = Date.now() - voiceStart;
    const tl = transferTimeline(spoken?.durationSec) ?? transferTimeline()!;
    if (input.sfx === false) return { spoken, tl, voiceMs, ms: Date.now() - t0, mix: null as string | null, sfxOnly: null as string | null, loudness: null as Loudness | null };
    const sfxWav = join(work, "sfx.wav");
    const withMusic = input.music ?? !spoken;
    const ev: SfxEvents = { ...sfxEvents(input.stage, tl), seed: input.seed, music: withMusic };
    await renderSfx(ev, sfxWav);
    let musicWav: string | undefined;
    if (withMusic) {
      musicWav = join(work, "music.wav");
      await renderMusic(ev, musicWav);
    }
    const mix = join(work, "mix.wav");
    const loudness = await mixAudio({ sfxWav, musicWav, voice: spoken ? { path: spoken.path, at: TT.voice } : undefined, duration: tl.total, out: mix });
    const sfxOnly = join(outDir, "sfx-only.wav");
    await exportSfxOnly(sfxWav, sfxOnly, tl.total);
    return { spoken, tl, voiceMs, ms: Date.now() - t0, mix, sfxOnly, loudness };
  })();
  const [{ assets, ms: layersMs }, audio] = await Promise.all([layersTask, audioTask]);
  const tl = audio.tl;

  const path = join(outDir, "transfer-card.mp4");
  const stillPath = join(outDir, "card.png");
  const t1 = Date.now();
  await runFfmpeg(buildTransferArgs({ assets, tl, audio: audio.mix, out: path }), 240_000);
  const ffmpegMs = Date.now() - t1;
  const bytes = statSync(path).size;
  if (bytes > TC_MAX_BYTES) throw new Error(`transfer card is ${(bytes / 1048576).toFixed(1)} MB, over the ${TC_MAX_BYTES / 1048576} MB limit`);
  await runFfmpeg(["-ss", f2(tl.flipAt - 0.25), "-i", path, "-frames:v", "1", stillPath], 30_000);
  const coverPath = join(outDir, "cover.png");
  const coverJpgPath = join(outDir, "cover.jpg");
  const cover = await compositeCover(assets, input.to.crestPath);
  await sharp(cover).toFile(coverPath);
  await sharp(cover).jpeg({ quality: 90 }).toFile(coverJpgPath);
  const durationSec = await probeDuration(path);
  return {
    path,
    stillPath,
    coverPath,
    coverJpgPath,
    durationSec,
    bytes,
    voiced: !!audio.spoken,
    spokenText: audio.spoken ? (input.voiceover ?? "") : "",
    timeline: tl,
    timings: { layers: layersMs, voice: audio.voiceMs, audio: audio.ms, ffmpeg: ffmpegMs, total: Date.now() - started },
    assets,
    sfxOnlyPath: audio.sfxOnly,
    loudness: audio.loudness,
  };
}

/** Final-state still of a card (PNG, no ffmpeg, no voice): for comparing the five stages side by side. */
export async function renderTransferStill(input: TransferCardInput, outDir: string): Promise<{ path: string; ms: number }> {
  const t0 = Date.now();
  mkdirSync(outDir, { recursive: true });
  const { assets } = await prepareTransferCard(input, outDir);
  const path = join(outDir, `still-${input.stage}.png`);
  await sharp(await compositeStill(assets)).toFile(path);
  return { path, ms: Date.now() - t0 };
}
