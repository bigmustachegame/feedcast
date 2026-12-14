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

import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";
import type { Logger } from "../publish/http.js";
import { crestBadgePng } from "./clubCrest.js";
import { STAGE_THEMES, stageIndex, type DealStage } from "./dealStage.js";
import { probeDuration, runFfmpeg } from "./ffmpeg.js";
import {
  K9,
  K9_LAY,
  isK9Theme,
  k9ArrowFrames,
  k9BackgroundPng,
  k9BadgeLayer,
  k9BeamsPng,
  k9CardBack,
  k9CardBase,
  k9CardCanvas,
  k9ClubCellLayer,
  k9FigureLayer,
  k9BlankLayer,
  k9FlashPng,
  k9MeterLayer,
  k9MoneyLayer,
  k9NameLayer,
  k9NationChipLayer,
  k9PackCover,
  k9PackLayers,
  k9ShimmerFrames,
  k9StageFxFrames,
  k9StatItemLayers,
  k9StatsFrames,
} from "./k9Theme.js";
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
  type Drawn,
  type Layer,
} from "./transferCardLayers.js";
import { EMBLEM_BOX, cardBackLayer, coverEmblemBox, packCoverLayer, packLayers } from "./transferCardPack.js";
import { TP } from "./transferPacksBrand.js";
import { speakSegments, type SpokenClip } from "./voice.js";

export const TC_FPS = 30;
/** Longest single-card Reel. The k9 reveal runs to about 15 s: the finished card is held for K9_FINALE_HOLD before the flip. */
export const TC_MAX_SEC = 16.5;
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
  /** k9 reveal only (0 = off): one-by-one beats for AGE, CM, POS, FOOT and the finale (name and portrait together). */
  reveal: 0,
  age: 0,
  cm: 0,
  pos: 0,
  foot: 0,
  finale: 0,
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

/** k9 single card: seconds the finished card (portrait and name shown) stays on screen before it flips to the back. */
export const K9_FINALE_HOLD = 3.2;
/** k9 multi-card pack: the same hold for every card of the pack (the last one before its flip, the others before they are swiped away). */
export const K9_PACK_FINALE_HOLD = 2.25;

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
  /** Cards in the pack (1..3): the k9 pack is labelled "N CARDS INSIDE" (renderTransferPack sets it). */
  packCards?: number;
  /** Frames of the stats counter (default TT.statsFrames); a shorter counter for the cards of a multi-card pack. */
  statsFrameCount?: number;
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
export function transferTimeline(voiceSec?: number | null, minFlip: number = TT.minFlip): TcTimeline | null {
  const voiceEnd = voiceSec ? TT.voice + voiceSec : 0;
  const flipAt = +Math.max(minFlip, voiceEnd + 0.4).toFixed(2);
  const flipEnd = +(flipAt + TT.flipDur).toFixed(2);
  const total = +Math.max(TC_MIN_SEC, flipEnd + TT.backHold).toFixed(2);
  if (total > TC_MAX_SEC) return null;
  return { total, flipAt, flipMid: +(flipAt + TT.flipDur / 2).toFixed(2), flipEnd, voiceAt: voiceSec ? TT.voice : undefined };
}

/** Moments for the sound track (sfx.py), derived from the same choreography. */
export function sfxEvents(stage: DealStage, tl: TcTimeline, tt: TtTimes = TT): SfxEvents {
  const steps = stage === "packed" ? [0, 1, 2, 3, 4] : Array.from({ length: stageIndex(stage) + 1 }, (_v, i) => i);
  const statsDur = tt.statsFrames / TC_FPS;
  const rv = tt.reveal ? { statTicks: [tt.age, tt.cm, tt.pos, tt.foot], money: tt.money, finale: tt.finale } : undefined;
  return {
    duration: tl.total,
    stage,
    t: {
      packDrop: tt.packDrop,
      tear: tt.tear,
      land: tt.land,
      shimmer: tt.shimmer1,
      stamp: tt.stamp,
      meter: tt.meter,
      pill: tt.pill,
      flag: rv ? -10 : tt.flag,
      badge: rv ? -10 : tt.badge,
      name: tt.name,
      clubFrom: tt.clubFrom,
      clubTo: tt.clubTo,
      arrow: tt.arrow,
      stats: tt.stats,
      statsDur,
      flipAt: tl.flipAt,
      flipMid: tl.flipMid,
      flipEnd: tl.flipEnd,
    },
    meterSteps: steps.map((i) => +(tt.meter + 0.14 * i).toFixed(2)),
    glints: [+((rv ? tt.finale + 0.9 : tt.stats + statsDur + 0.1)).toFixed(2), +(tl.flipEnd + 0.95).toFixed(2)],
    tickCount: 18,
    fadeOut: tt.audioFade,
    ...(rv ? { reveal: rv } : {}),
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
const holdTilt = (tv: string, land: number = TT.land) => {
  const ramp = clamp01(`(${tv}-${f2(land)})/0.9`);
  return { th: `7.5*${ramp}*sin(1.45*(${tv}-${f2(land)}))`, ph: `3.4*${ramp}*sin(1.05*(${tv}-${f2(land)})+0.9)` };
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
  /** Top-left of the arrow and stats frames when the theme puts them elsewhere than ARROW and STATS (k9 theme). */
  arrowPos?: { x: number; y: number };
  statsPos?: { x: number; y: number };
  /** The lit meter steps stay on while the meter climbs (k9: boxes 0..stage all lit) instead of flashing and dimming. */
  meterKeep?: boolean;
  /** k9 reveal: the black silhouette that stands in for the portrait until the finale, and one layer per stats column (each with its slash). */
  reveal?: { silhouette: Layer; stats: Layer[] };
}

/** The choreography times of one clip. */
export type TtTimes = typeof TT;

/** One card of a multi-card pack rendered as its own clip (packSegments): its own times, with or without the pack, ending in a flip or a swipe away. */
export interface TcSegment {
  tt: TtTimes;
  /** The pack drop, wobble and tear are part of this clip (the first card of a pack only). */
  pack: boolean;
  exit: "flip" | "swipe";
  swipeDur?: number;
}

/**
 * Times of the k9 one-by-one reveal. After the landing the card shows a black silhouette and an empty name band; then, one beat at a time: the stage
 * badge and the heat meter, AGE, CM, POS, FOOT (each with its slash), FROM club, the arrow, TO club, the price tag, the nation flag and finally the
 * name together with the portrait. `compact` squeezes the beats for the second and third card of a pack.
 */
export function revealTT(compact: boolean, land: number = TT.land, tear: number = TT.tear): TtTimes {
  const o = compact
    ? { stamp: 0.25, meter: 0.4, age: 0.55, cm: 0.63, pos: 0.71, foot: 0.79, clubFrom: 1.1, arrow: 1.2, clubTo: 1.3, money: 1.5, pill: 1.75, finale: 2.25 }
    : { stamp: 0.3, meter: 0.45, age: 0.95, cm: 1.4, pos: 1.85, foot: 2.3, clubFrom: 2.85, arrow: 3.15, clubTo: 3.7, money: 4.1, pill: 4.7, finale: 5.55 };
  const at = (k: keyof typeof o) => +(land + o[k]).toFixed(2);
  return {
    ...TT,
    reveal: 1,
    tear,
    land,
    shimmer1: +(land + 0.05).toFixed(2),
    fx: +(land - 0.15).toFixed(2),
    cutout: at("finale"),
    stamp: at("stamp"),
    meter: at("meter"),
    pill: at("pill"),
    flag: at("pill"),
    badge: at("stamp"),
    name: at("finale"),
    money: at("money"),
    clubFrom: at("clubFrom"),
    clubTo: at("clubTo"),
    arrow: at("arrow"),
    stats: at("age"),
    age: at("age"),
    cm: at("cm"),
    pos: at("pos"),
    foot: at("foot"),
    finale: at("finale"),
    ...(compact ? { settleAt: 0.4, settleDur: 0.9, backHold: PACK_BACK_HOLD } : {}),
  };
}

export interface TcPlan {
  assets: TcAssets;
  tl: TcTimeline;
  seg?: TcSegment;
  /** Finished audio track (WAV) or null for silence. */
  audio: string | null;
  out: string;
}

/** The full ffmpeg argument list. Exported for tests (shape of the filter graph). */
export function buildTransferArgs(p: TcPlan): string[] {
  const { assets: a, tl } = p;
  /** Times of this clip: the plain TT, or a compressed / shifted copy for one card of a multi-card pack (see packSegments). */
  const tt: TtTimes = p.seg?.tt ?? TT;
  const hasPack = p.seg?.pack !== false;
  const swipe = p.seg?.exit === "swipe";
  const swipeDur = p.seg?.swipeDur ?? 0.4;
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

  const tear = tt.tear;
  const pk = a.packBody;
  still("bg", a.bg);
  still("beams", a.beams);
  if (hasPack) still("aura", a.aura.path, tear + 0.7);
  still("card", a.card.path);
  still("cardG", a.card.path);
  if (hasPack) {
    still("packBody", a.packBody.path, tear + 0.7);
    still("packStrip", a.packStrip.path, tear + 0.8);
    still("packBodyG", a.packBody.path, tear + 0.2);
    still("packStripG", a.packStrip.path, tear + 0.2);
    seq("glare", a.packGlarePattern);
    still("rays1", a.rays, 1.2);
  }
  seq("sh1", a.shimmerPattern);
  seq("sh2", a.shimmerPattern);
  if (!swipe) {
    seq("shb1", a.backShimmerPattern);
    seq("shb2", a.backShimmerPattern);
  }
  seq("fx", a.fxPattern);
  still("cutout", a.cutout.path);
  still("pill", a.pill.path);
  still("flag", a.flag.path);
  still("name", a.name.path);
  if (a.reveal) {
    still("sil", a.reveal.silhouette.path);
    a.reveal.stats.forEach((l, i) => still(`st${i}`, l.path));
  }
  if (a.money) still("money", a.money.path);
  still("clubFrom", a.clubFrom.path);
  still("clubTo", a.clubTo.path);
  seq("arrow", a.arrowPattern);
  if (!a.reveal) seq("stats", a.statsPattern);
  still("stamp", a.stamp.path);
  if (bigStamp) still("rays2", a.rays, 1.2);
  still("meterBase", a.meterBase.path);
  for (const i of Object.keys(a.meterLit)) still(`lit${i}`, a.meterLit[Number(i)].path);
  if (!swipe) still("back", a.back.path);
  if (hasPack) still("flash1", a.flash, tear + 1.0);
  still("flash2", a.flash, tt.land + 1.0);
  still("flash3", a.flash, tt.stamp + 1.4);
  if (a.reveal) still("flash5", a.flash, tt.finale + 1.0);
  if (!swipe) still("flash4", a.flash, tl.flipEnd + 1.0);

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
  const sX = shakeX(tt.land, 17);
  const sY = shakeY(tt.land, 17);
  const main = chain("base", "o", 0, 0, "rgb");
  f.push(`[${names.bg}:v]format=rgba[bgf]`);
  main.ov("bgf", `-40+0.35*(${sX})+0.5*(0.3+8*${prog(tt.packDrop, tear - tt.packDrop)})*sin(70*t)*(1-${prog(tear, 0.1)})`, `-40+0.35*(${sY})`);
  f.push(`[${names.beams}:v]format=rgba${hasPack ? ",fade=t=in:st=0.1:d=1.2:alpha=1" : ""}[bm]`);
  main.ov("bm", `-160+55*sin(0.5*min(t,${f2(tl.flipEnd + tt.settleAt + tt.settleDur)}))`, "0");

  if (hasPack) {
  // --- pack phase: drops in (thud), wobbles in 3D with specular glints, shakes harder and harder, tears open at tt.tear
  const dropE = `pow(1-${prog(0, tt.packDrop)},3)`;
  const dx = `(0.4+9*${prog(tt.packDrop, tear - tt.packDrop)})*sin(75*t)*(1-${prog(tear, 0.1)})`;
  const dy = `0.6*(0.4+9*${prog(tt.packDrop, tear - tt.packDrop)})*cos(63*t)*(1-${prog(tear, 0.1)})-110*${dropE}`;
  f.push(`[${names.aura}:v]format=rgba,fade=t=in:st=0.1:d=0.3:alpha=1,fade=t=out:st=${f2(tear + 0.05)}:d=0.35:alpha=1,scale=w='trunc(${a.aura.w}*(0.9+0.1*sin(11*t)+0.25*${prog(tear, 0.4)}))':h='trunc(${a.aura.h}*(0.9+0.1*sin(11*t)+0.25*${prog(tear, 0.4)}))':eval=frame[aur]`);
  main.ov("aur", `${PACK.cx}-w/2`, `${PACK.cy}-h/2`);

  // the whole pack (seal strip + body + glare) on its own canvas, then tilted; the wobble dies away exactly at the tear
  const wob = (tv: string) => `${prog(tt.packDrop + 0.05, 0.45, tv)}*(1-${prog(tear - 0.32, 0.32, tv)})`;
  f.push(`color=c=black@0:s=${PACK.canvasW}x${PACK.canvasH}:r=${TC_FPS}:d=${f2(tear + 0.05)},format=rgba[pg0]`);
  f.push(`[${names.packBodyG}:v]format=rgba[pgb]`);
  f.push(`[${names.packStripG}:v]format=rgba[pgs]`);
  f.push(`[${names.glare}:v]format=rgba,loop=loop=-1:size=${a.packGlareFrames}:start=0,setpts=N/(${TC_FPS}*TB)+0.55/TB[pgg]`);
  f.push(`[pg0][pgb]overlay=0:0:format=auto[pg1]`);
  f.push(`[pg1][pgs]overlay=0:0:format=auto[pg2]`);
  f.push(`[pg2][pgg]overlay=0:0:format=auto:enable='gte(t,0.55)'[pg3]`);
  const pth = `13*${wob("(in/30)")}*sin(10*((in/30)-${f2(tt.packDrop)}))`;
  const pph = `5*${wob("(in/30)")}*sin(7.5*((in/30)-${f2(tt.packDrop)})+1.2)`;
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
  }

  // --- the card flies out of the pack (below the pack body), scale 0.42 -> 1 with a small overshoot, then the group takes over
  const P = prog(tear, tt.flyDur);
  const E = ease3(P);
  const sc = `(0.42+0.58*${E}+0.07*sin(3.14159*${P}))`;
  f.push(`[${names.card}:v]format=rgba,fade=t=in:st=${f2(tear)}:d=0.1:alpha=1,scale=w='trunc(${a.card.w}*${sc})':h='trunc(${a.card.h}*${sc})':eval=frame:flags=bicubic[cs]`);
  main.ov("cs", `${a.card.x + a.card.w / 2}-w/2+(${sX})`, `${a.card.y + a.card.h / 2}+${f2(PACK.cy - (a.card.y + a.card.h / 2))}*(1-${E})-50*sin(3.14159*${P})-h/2+(${sY})`, `:enable='between(t,${f2(tear)},${f2(tt.land)})'`);

  // --- FRONT group: everything on the card, on one transparent canvas that is tilted as a whole
  const gf = chain("g0", "g", GRP.x, GRP.y, "auto");
  f.push(`color=c=black@0:s=${GRP.w}x${GRP.h}:r=${TC_FPS}:d=${f2(D)},format=rgba[g0]`);
  const hold = holdTilt("t", tt.land);
  const flipP = prog(tl.flipAt, 0.4);
  const par = { x: `-130*sin((${hold.th})*PI/180)*(1-${flipP})`, y: `55*sin((${hold.ph})*PI/180)*(1-${flipP})` };
  f.push(`[${names.cardG}:v]format=rgba[gcard]`);
  gf.ov("gcard", String(a.card.x), String(a.card.y));
  const shimmer = (c: ReturnType<typeof chain>, name: string, at: number, frames: number, x: number, y: number) => {
    f.push(`[${names[name]}:v]format=rgba,setpts=PTS-STARTPTS+${f2(at)}/TB[${name}f]`);
    c.ov(`${name}f`, String(x), String(y), `:enable='between(t,${f2(at)},${f2(at + frames / TC_FPS)})'`);
  };
  f.push(`[${names.fx}:v]format=rgba,loop=loop=-1:size=${a.fxFrames}:start=0,setpts=N/(${TC_FPS}*TB)+${f2(tt.fx)}/TB,fade=t=in:st=${f2(tt.fx)}:d=0.6:alpha=1[fxf]`);
  gf.ov("fxf", String(a.card.x), String(a.card.y), `:enable='gte(t,${f2(tt.fx)})'`);
  shimmer(gf, "sh1", tt.shimmer1, 22, CARD.x, CARD.y);
  // the cutout fades in without moving or parallax: its cut edges (name band, card border) must stay exactly on the artwork
  if (a.reveal) {
    // reveal: a solid black silhouette of the same shape stands in until the finale, then the portrait snaps in over it
    gf.layer("sil", a.reveal.silhouette, tt.land + 0.05, 0.35, 0, 0, 0, tt.finale + 0.12);
    gf.layer("cutout", a.cutout, tt.cutout, 0.14);
  } else gf.layer("cutout", a.cutout, tt.cutout, 1.05);
  gf.layer("pill", a.pill, tt.pill, 0.45, -40, 0);
  gf.layer("flag", a.flag, tt.flag, 0.45, 40, 0);
  gf.layer("name", a.name, tt.name, a.reveal ? 0.28 : 0.7, 0, a.reveal ? 90 : 60);
  // static text: it fades in and slides, the figures themselves never change, so any paused frame is right
  if (a.money) gf.layer("money", a.money, tt.money, 0.5, 0, 26);
  gf.layer("clubFrom", a.clubFrom, tt.clubFrom, 0.65, -70, 0);
  gf.layer("clubTo", a.clubTo, tt.clubTo, 0.65, 70, 0);
  f.push(`[${names.arrow}:v]format=rgba,loop=loop=-1:size=${ARROW.frames}:start=0,setpts=N/(${TC_FPS}*TB)+${f2(tt.arrow)}/TB,fade=t=in:st=${f2(tt.arrow)}:d=0.35:alpha=1[arrf]`);
  const arrowAt = a.arrowPos ?? { x: Math.round(ARROW.cx - ARROW.w / 2), y: ARROW.y };
  gf.ov("arrf", String(arrowAt.x), String(arrowAt.y), `:enable='gte(t,${f2(tt.arrow)})'`);
  if (a.reveal) {
    // one-by-one: each stat pops in with its own slash, in the order AGE, CM, POS, FOOT
    const beats = [tt.age, tt.cm, tt.pos, tt.foot];
    a.reveal.stats.forEach((l, i) => gf.layer(`st${i}`, l, beats[Math.min(i, beats.length - 1)], 0.25, 0, 16));
    shimmer(gf, "sh2", tt.finale + 0.1, 22, CARD.x, CARD.y);
  } else {
  // stats counter: one frame per 1/30 s, the last frame holds
  f.push(`[${names.stats}:v]format=rgba,setpts=PTS-STARTPTS+${f2(tt.stats)}/TB,fade=t=in:st=${f2(tt.stats)}:d=0.3:alpha=1[stf]`);
  const statsAt = a.statsPos ?? { x: STATS.x, y: STATS.y };
  gf.ov("stf", String(statsAt.x), String(statsAt.y), `:enable='gte(t,${f2(tt.stats)})'`);
  shimmer(gf, "sh2", tt.stats + tt.statsFrames / TC_FPS + 0.1, 22, CARD.x, CARD.y);
  }
  // deal stage: stamp slams on (scale 1.9 -> 1), heat meter fills step by step up to the active one
  const S = tt.stamp;
  const SS = `(1+0.9*pow(1-${prog(S, 0.16)},3))`;
  f.push(`[${names.stamp}:v]format=rgba,fade=t=in:st=${f2(S)}:d=0.06:alpha=1,scale=w='trunc(${a.stamp.w}*${SS})':h='trunc(${a.stamp.h}*${SS})':eval=frame[stp]`);
  gf.ov("stp", `${a.stamp.x + a.stamp.w / 2}-w/2+${shakeX(S + 0.16, 10)}`, `${a.stamp.y + a.stamp.h / 2}-h/2+${shakeY(S + 0.16, 10)}`);
  gf.layer("meterBase", a.meterBase, tt.meter, 0.35, 0, 0);
  const keep = a.stage === "packed" || !!a.meterKeep;
  for (const i of litSteps(a.stage).length > 1 ? [0, 1, 2, 3, 4] : Array.from({ length: stageIdx + 1 }, (_v, k) => k)) {
    const at = tt.meter + 0.14 * i;
    // steps below the active one flash as the meter climbs, then dim again; the active step (or every step at PACKED) stays lit
    gf.layer(`lit${i}`, a.meterLit[i], at, 0.12, 0, 0, 0, keep || i === stageIdx ? null : at + 0.3);
  }
  // tilt: gentle while held, then over onto the back (a swiped-away card turns the other way and leaves to the left); the front is gone once edge-on
  const flipDone = swipe ? tl.total : tl.flipMid;
  const e = easeIO(prog(tl.flipAt, 0.4, "(in/30)"));
  const fph = `(${holdTilt("(in/30)", tt.land).ph})*(1-${e})`;
  const fthIn = swipe ? `(${holdTilt("(in/30)", tt.land).th})*(1-${e})-38*${e}` : `(${holdTilt("(in/30)", tt.land).th})*(1-${e})+88.5*${e}`;
  f.push(`[${gf.c.prev}]perspective=${perspectiveOpts(GRP.w, GRP.h, fthIn, fph)}:enable='between(t,${f2(tt.land)},${f2(flipDone)})'[gfront]`);
  const leave = swipe ? `-1500*pow(${prog(tl.flipAt, swipeDur)},2)` : "";
  const leaveY = swipe ? `-140*pow(${prog(tl.flipAt, swipeDur)},2)` : "";
  main.ov("gfront", `${GRP.x}+(${sX})${leave}`, `${GRP.y}+(${sY})${leaveY}`, `:enable='between(t,${f2(tt.land)},${f2(flipDone)})'`);

  if (!swipe) {
  // --- BACK group: the gold back with the emblem, tilted in as the card turns over, with two light sweeps
  const gb = chain("b0", "k", GRP.x, GRP.y, "auto");
  f.push(`color=c=black@0:s=${GRP.w}x${GRP.h}:r=${TC_FPS}:d=${f2(D)},format=rgba[b0]`);
  f.push(`[${names.back}:v]format=rgba[bcard]`);
  gb.ov("bcard", String(a.back.x), String(a.back.y));
  shimmer(gb, "shb1", tl.flipEnd + 0.05, 22, CARD.x, CARD.y);
  shimmer(gb, "shb2", tl.flipEnd + 0.85, 22, CARD.x, CARD.y);
  const pbk = prog(tl.flipMid, 0.4, "(in/30)");
  const bhold = holdTilt("(in/30)", tt.land);
  // the sway eases to a standstill (settle), so the end frame is a still hold
  const rest = `(1-${easeIO(prog(tl.flipEnd + tt.settleAt, tt.settleDur, "(in/30)"))})`;
  const bth = `-88.5*(1-${easeIO(pbk)})+(${bhold.th})*${easeIO(pbk)}*${rest}`;
  const bph = `(${bhold.ph})*${easeIO(pbk)}*${rest}`;
  f.push(`[${gb.c.prev}]perspective=${perspectiveOpts(GRP.w, GRP.h, bth, bph)}:enable='gte(t,${f2(tl.flipMid)})'[gback]`);
  main.ov("gback", String(GRP.x), String(GRP.y), `:enable='gte(t,${f2(tl.flipMid)})'`);
  }

  // --- flashes: the tear, the landing, the stamp, the back; big stamps (SEALED, PACKED) also burst rays
  if (bigStamp) {
    f.push(`[${names.rays2}:v]format=rgba,setpts=PTS-STARTPTS+${f2(S + 0.12)}/TB,fade=t=out:st=${f2(S + 0.35)}:d=0.6:alpha=1,scale=w='trunc(1100*(0.3+1.0*${ease3(prog(S + 0.12, 0.9))}))':h='trunc(1100*(0.3+1.0*${ease3(prog(S + 0.12, 0.9))}))':eval=frame[r2]`);
    main.ov("r2", `${a.stamp.x + a.stamp.w / 2}-w/2`, `${a.stamp.y + a.stamp.h / 2}-h/2`, `:enable='between(t,${f2(S + 0.12)},${f2(S + 1.0)})'`);
  }
  const flash = (key: string, at: number, strength: number, tail: number) => {
    f.push(`[${names[key]}:v]format=rgba,colorchannelmixer=aa=${strength},fade=t=in:st=${f2(at)}:d=0.03:alpha=1,fade=t=out:st=${f2(at + 0.03)}:d=${f2(tail)}:alpha=1[${key}f]`);
    main.ov(`${key}f`, "0", "0", `:enable='between(t,${f2(at)},${f2(at + 0.03 + tail)})'`);
  };
  if (hasPack) flash("flash1", tear - 0.02, 1, 0.5);
  flash("flash2", tt.land - 0.02, 0.5, 0.35);
  flash("flash3", S + 0.14, bigStamp ? 0.8 : 0.45, 0.4);
  if (a.reveal) flash("flash5", tt.finale, 0.9, 0.45);
  if (!swipe) flash("flash4", tl.flipEnd - 0.02, 0.35, 0.4);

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
  if (isK9Theme()) return prepareK9Card(input, outDir);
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
    statsFrames(input.stats, input.statsFrameCount ?? TT.statsFrames),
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
 * The same layers as prepareTransferCard, drawn in the k9 theme (k9Theme.ts, env TP_THEME=k9): red/black pack with the buying club's crest, the card
 * built from card-local k9 pieces (the portrait is `input.cutoutPath`, an ink-style PNG; crests are `crestPath` files), the k9 card back and k9 effects.
 */
async function prepareK9Card(input: TransferCardInput, outDir: string): Promise<PreparedCard> {
  const t0 = Date.now();
  const work = join(outDir, "layers");
  mkdirSync(work, { recursive: true });
  const save = (name: string, buf: Buffer) => writeFile(work, name, buf);
  const saveSeq = (name: string, bufs: Buffer[]) => {
    bufs.forEach((b, i) => writeFile(join(work, name), `${String(i).padStart(3, "0")}.png`, b));
    return join(work, name, "%03d.png");
  };
  /** A layer already in frame coordinates. */
  const abs = (name: string, l: Drawn): Layer => ({ path: save(name, l.buf), x: l.x, y: l.y, w: l.w, h: l.h });
  /** A card-local layer: moved to where the card sits in the frame. */
  const loc = (name: string, l: Drawn): Layer => ({ path: save(name, l.buf), x: CARD.x + l.x, y: CARD.y + l.y, w: l.w, h: l.h });

  const stageIdx = stageIndex(input.stage);
  const face = readFileSync(input.cutoutPath);
  const [figure, silhouette, pill, flag, name, clubFrom, clubTo, stats, pack, cardFront, back] = await Promise.all([
    k9FigureLayer(face),
    k9FigureLayer(face, true),
    k9NationChipLayer(input),
    k9BlankLayer(),
    k9NameLayer(input),
    k9ClubCellLayer(input.from.name, "left", input.from.crestPath),
    k9ClubCellLayer(input.to.name, "right", input.to.crestPath),
    k9StatsFrames(input, input.statsFrameCount ?? TT.statsFrames),
    k9PackLayers(input.to.crestPath, input.to.name, input.packCards ?? 1),
    k9CardCanvas(k9CardBase()),
    k9CardCanvas(k9CardBack()),
  ]);
  const money = k9MoneyLayer(input.money?.[0]);
  const meterLit: Record<number, Layer> = {};
  for (let i = 0; i <= stageIdx; i++) meterLit[i] = loc(`meter-lit${i}.png`, k9MeterLayer(i));
  const fx = k9StageFxFrames(input.stage, 16);
  const assets: TcAssets = {
    stage: input.stage,
    bg: save("bg.png", k9BackgroundPng()),
    beams: save("beams.png", k9BeamsPng()),
    aura: abs("aura.png", pack.aura),
    packBody: abs("pack-body.png", pack.body),
    packStrip: abs("pack-strip.png", pack.strip),
    packGlarePattern: saveSeq("glare", pack.glare),
    packGlareFrames: pack.glare.length,
    card: abs("card.png", cardFront),
    back: abs("back.png", back),
    flash: save("flash.png", k9FlashPng(W / 2, PACK.cy - 100)),
    rays: save("rays.png", raysPng(K9.red)),
    shimmerPattern: saveSeq("shimmer", k9ShimmerFrames(22, 0.55)),
    shimmerFrames: 22,
    backShimmerPattern: saveSeq("shimmer-back", k9ShimmerFrames(22, 0.6)),
    fxPattern: saveSeq("fx", fx),
    fxFrames: fx.length,
    cutout: loc("cutout.png", figure),
    pill: loc("pill.png", pill),
    flag: loc("flag.png", flag),
    name: loc("name.png", name),
    ...(money ? { money: loc("money.png", money) } : {}),
    stamp: loc("stamp.png", k9BadgeLayer(input.stage)),
    meterBase: loc("meter-base.png", k9MeterLayer(-1)),
    meterLit,
    clubFrom: loc("club-from.png", clubFrom),
    clubTo: loc("club-to.png", clubTo),
    arrowPattern: saveSeq("arrow", k9ArrowFrames(ARROW.frames)),
    statsPattern: saveSeq("stats", stats),
    arrowPos: { x: CARD.x + K9_LAY.arrow.x, y: CARD.y + K9_LAY.arrow.y },
    statsPos: { x: CARD.x + K9_LAY.stats.x, y: CARD.y + K9_LAY.stats.y },
    meterKeep: true,
    reveal: {
      silhouette: loc("silhouette.png", silhouette),
      stats: k9StatItemLayers(input).map((b, i) => ({ path: save(`stat${i}.png`, b), x: CARD.x + K9_LAY.stats.x, y: CARD.y + K9_LAY.stats.y, w: K9_LAY.stats.w, h: K9_LAY.stats.h })),
    },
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
  const arrowAt = a.arrowPos ?? { x: Math.round(ARROW.cx - ARROW.w / 2), y: ARROW.y };
  const statsAt = a.statsPos ?? { x: STATS.x, y: STATS.y };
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
    { path: arrowFile, l: { ...a.card, ...arrowAt } },
    { path: lastStats, l: { ...a.card, ...statsAt } },
    { path: a.stamp.path, l: a.stamp },
    { path: a.meterBase.path, l: a.meterBase },
    ...(a.meterKeep ? Object.keys(a.meterLit).map(Number) : litSteps(a.stage)).map((i) => ({ path: a.meterLit[i].path, l: a.meterLit[i] })),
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
export async function compositeCover(a: TcAssets, toCrestPath?: string, toClub = "", cards = 1): Promise<Buffer> {
  // k9 theme: the red pack with the buying club's crest on its own red stage, drawn to the full 1080x1920 (no player)
  if (isK9Theme()) return k9PackCover(toCrestPath, toClub, 1920, cards);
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

  // k9 theme: the one-by-one reveal choreography (the default theme keeps TT)
  const k9 = isK9Theme();
  const tt: TtTimes = k9 ? revealTT(false) : TT;
  const seg: TcSegment | undefined = k9 ? { tt, pack: true, exit: "flip" } : undefined;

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
    const tl = transferTimeline(spoken?.durationSec, k9 ? tt.finale + K9_FINALE_HOLD : TT.minFlip) ?? transferTimeline(null, k9 ? tt.finale + K9_FINALE_HOLD : TT.minFlip)!;
    if (input.sfx === false) return { spoken, tl, voiceMs, ms: Date.now() - t0, mix: null as string | null, sfxOnly: null as string | null, loudness: null as Loudness | null };
    const sfxWav = join(work, "sfx.wav");
    const withMusic = input.music ?? !spoken;
    const ev: SfxEvents = { ...sfxEvents(input.stage, tl, tt), seed: input.seed, music: withMusic };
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
  await runFfmpeg(buildTransferArgs({ assets, tl, seg, audio: audio.mix, out: path }), 480_000);
  const ffmpegMs = Date.now() - t1;
  const bytes = statSync(path).size;
  if (bytes > TC_MAX_BYTES) throw new Error(`transfer card is ${(bytes / 1048576).toFixed(1)} MB, over the ${TC_MAX_BYTES / 1048576} MB limit`);
  await runFfmpeg(["-ss", f2(tl.flipAt - 0.25), "-i", path, "-frames:v", "1", stillPath], 30_000);
  const coverPath = join(outDir, "cover.png");
  const coverJpgPath = join(outDir, "cover.jpg");
  const cover = await compositeCover(assets, input.to.crestPath, input.to.name);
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

// --- multi-card pack ----------------------------------------------------------------------------------------------------

/** Speed of one card of a multi-card pack relative to the single-card Reel (everything after the landing runs this much faster). */
const PACK_CARD_PACE = 0.55;
/** How long a card is held after its stats before it is swiped away / flips to the back. */
const PACK_CARD_HOLD = 0.9;
/** Seconds the back is shown at the end of a multi-card pack. */
const PACK_BACK_HOLD = 2.6;
/** A multi-card pack may run longer than a single card Reel (TC_MAX_SEC); 3 cards stay under this. */
export const PACK_MAX_SEC = 21.5;

/** One clip of a pack: its timeline, times and the audio events. */
export interface PackClip {
  tl: TcTimeline;
  seg: TcSegment;
}

/**
 * Clips of a pack with `n` cards (1..3). Card 1 keeps the pack drop, wobble and tear; every card afterwards pops out at once. After landing every
 * card runs at PACK_CARD_PACE; all but the last are swiped away to the left, the last one flips to the back. Times are clip-local.
 */
export function packClips(n: number): PackClip[] {
  const clips: PackClip[] = [];
  const k9 = isK9Theme();
  for (let i = 0; i < n; i++) {
    const first = i === 0;
    const last = i === n - 1;
    const tear = first ? TT.tear : 0.05;
    const land = first ? TT.land : +(tear + (TT.land - TT.tear)).toFixed(2);
    const at = (t: number) => +(land + (t - TT.land) * PACK_CARD_PACE).toFixed(2);
    const tt: TtTimes = k9 ? revealTT(true, land, tear) : {
      ...TT,
      tear,
      land,
      shimmer1: at(TT.shimmer1),
      fx: at(TT.fx),
      cutout: at(TT.cutout),
      stamp: at(TT.stamp),
      meter: at(TT.meter),
      pill: at(TT.pill),
      flag: at(TT.flag),
      badge: at(TT.badge),
      name: at(TT.name),
      money: at(TT.money),
      clubFrom: at(TT.clubFrom),
      clubTo: at(TT.clubTo),
      arrow: at(TT.arrow),
      stats: at(TT.stats),
      statsFrames: n > 1 ? 21 : TT.statsFrames,
      settleAt: 0.4,
      settleDur: 0.9,
      backHold: PACK_BACK_HOLD,
    };
    const exitAt = k9 ? +(tt.finale + K9_PACK_FINALE_HOLD).toFixed(2) : +(tt.stats + PACK_CARD_HOLD).toFixed(2);
    if (last) {
      const flipEnd = +(exitAt + tt.flipDur).toFixed(2);
      clips.push({ tl: { total: +(flipEnd + PACK_BACK_HOLD).toFixed(2), flipAt: exitAt, flipMid: +(exitAt + tt.flipDur / 2).toFixed(2), flipEnd }, seg: { tt, pack: first, exit: "flip" } });
    } else {
      const swipeDur = 0.4;
      const end = +(exitAt + swipeDur).toFixed(2);
      clips.push({ tl: { total: +(end + 0.05).toFixed(2), flipAt: exitAt, flipMid: end, flipEnd: end }, seg: { tt, pack: first, exit: "swipe", swipeDur } });
    }
  }
  return clips;
}

/**
 * A pack with 1..3 cards as one Reel: the pack opens once, then the cards come out one after another (each with its own landing, stage badge,
 * price tag, clubs and stats), the first ones swipe away, the last flips to the card back. Every card is rendered as its own clip with the same
 * machinery as a single card (buildTransferArgs with a segment), the clips are joined and one sound track (per-clip effects, one music bed) is laid
 * under them. One card = renderTransferCard.
 */
export async function renderTransferPack(inputs: TransferCardInput[], outDir: string, log: Logger): Promise<TransferCardResult> {
  if (inputs.length < 1 || inputs.length > 3) throw new Error(`a pack holds 1 to 3 cards, got ${inputs.length}`);
  const n = inputs.length;
  if (n === 1) return renderTransferCard({ ...inputs[0], packCards: 1 }, outDir, log);
  const started = Date.now();
  mkdirSync(outDir, { recursive: true });
  const clips = packClips(n);
  const total = +clips.reduce((x, c) => x + c.tl.total, 0).toFixed(2);
  if (total > PACK_MAX_SEC) throw new Error(`pack Reel would run ${total} s, over ${PACK_MAX_SEC} s`);
  const prepared = await Promise.all(inputs.map((inp, i) => prepareTransferCard({ ...inp, packCards: n, statsFrameCount: clips[i].seg.tt.statsFrames }, join(outDir, `card${i + 1}`))));
  const work = join(outDir, "layers");
  mkdirSync(work, { recursive: true });

  // sound: effects per clip (clip-local events, so each card has its own landing, stamp and clubs), joined; one music bed over the whole Reel
  const sfxParts: string[] = [];
  for (let i = 0; i < n; i++) {
    const ev: SfxEvents = { ...sfxEvents(inputs[i].stage, clips[i].tl, clips[i].seg.tt), seed: (inputs[i].seed ?? 1) + i, music: true };
    if (!clips[i].seg.pack) ev.t.packDrop = -1;
    ev.t.statsDur = clips[i].seg.tt.statsFrames / TC_FPS;
    ev.fadeOut = i === n - 1 ? TT.audioFade : 0.12;
    const wav = join(work, `sfx${i + 1}.wav`);
    await renderSfx(ev, wav);
    sfxParts.push(wav);
  }
  const list = join(work, "sfx-list.txt");
  writeFileSync(list, sfxParts.map((f) => `file '${f.replace(/\\/g, "/")}'`).join("\n"));
  const sfxAll = join(work, "sfx-all.wav");
  await runFfmpeg(["-f", "concat", "-safe", "0", "-i", list, "-c", "copy", sfxAll], 60_000);
  const last = clips[n - 1];
  const lastStart = clips.slice(0, n - 1).reduce((x, c) => x + c.tl.total, 0);
  const musicEv: SfxEvents = {
    ...sfxEvents(inputs[0].stage, { total, flipAt: +(lastStart + last.tl.flipAt).toFixed(2), flipMid: +(lastStart + last.tl.flipMid).toFixed(2), flipEnd: +(lastStart + last.tl.flipEnd).toFixed(2) }, clips[0].seg.tt),
    seed: inputs[0].seed,
    music: true,
  };
  const musicWav = join(work, "music.wav");
  await renderMusic(musicEv, musicWav);
  const mix = join(work, "mix.wav");
  const loudness = await mixAudio({ sfxWav: sfxAll, musicWav, duration: total, out: mix });

  // video: one clip per card, joined without re-encoding, then the sound track
  const t1 = Date.now();
  const parts: string[] = [];
  for (let i = 0; i < n; i++) {
    const part = join(work, `clip${i + 1}.mp4`);
    await runFfmpeg(buildTransferArgs({ assets: prepared[i].assets, tl: clips[i].tl, seg: clips[i].seg, audio: null, out: part }), 360_000);
    parts.push(part);
  }
  const vlist = join(work, "clips.txt");
  writeFileSync(vlist, parts.map((f) => `file '${f.replace(/\\/g, "/")}'`).join("\n"));
  const path = join(outDir, "transfer-card.mp4");
  await runFfmpeg(["-f", "concat", "-safe", "0", "-i", vlist, "-i", mix, "-map", "0:v", "-map", "1:a", "-c:v", "copy", "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-ac", "2", "-t", total.toFixed(2), "-movflags", "+faststart", path], 120_000);
  const ffmpegMs = Date.now() - t1;
  const bytes = statSync(path).size;
  if (bytes > TC_MAX_BYTES) throw new Error(`pack Reel is ${(bytes / 1048576).toFixed(1)} MB, over the ${TC_MAX_BYTES / 1048576} MB limit`);
  const stillPath = join(outDir, "card.png");
  await runFfmpeg(["-ss", f2(lastStart + last.tl.flipAt - 0.25), "-i", path, "-frames:v", "1", stillPath], 30_000);
  const coverPath = join(outDir, "cover.png");
  const coverJpgPath = join(outDir, "cover.jpg");
  const cover = await compositeCover(prepared[0].assets, inputs[0].to.crestPath, inputs[0].to.name, n);
  await sharp(cover).toFile(coverPath);
  await sharp(cover).jpeg({ quality: 90 }).toFile(coverJpgPath);
  return {
    path,
    stillPath,
    coverPath,
    coverJpgPath,
    durationSec: await probeDuration(path),
    bytes,
    voiced: false,
    spokenText: "",
    timeline: { total, flipAt: +(lastStart + last.tl.flipAt).toFixed(2), flipMid: +(lastStart + last.tl.flipMid).toFixed(2), flipEnd: +(lastStart + last.tl.flipEnd).toFixed(2) },
    timings: { layers: 0, voice: 0, audio: 0, ffmpeg: ffmpegMs, total: Date.now() - started },
    assets: prepared[0].assets,
    sfxOnlyPath: null,
    loudness,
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
