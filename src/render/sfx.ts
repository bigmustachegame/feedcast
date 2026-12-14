// Sound of the transfer card Reel: the synthesised effects track (sfx.py: numpy + scipy, no samples), the synthesised music bed
// (music.py, one mood per deal stage, same tools) and the final mix (music quietly under the effects, loudness normalised in two
// passes). An optional voice clip can still be mixed in (the sample script). Nothing here needs a licence or a network.

import { execFile } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { runFfmpeg } from "./ffmpeg.js";

// fileURLToPath, not .pathname: on Windows the latter is "/D:/..." and the python scripts are not found
const here = fileURLToPath(new URL(".", import.meta.url));

/** Python with numpy and scipy. */
export const SFX_PYTHON = process.env.SFX_PYTHON || "python3";
/** Loudness of the finished track (integrated LUFS), true peak ceiling in dBTP. */
export const MIX_LUFS = -14;
export const MIX_TP = -1.5;

export interface SfxEvents {
  duration: number;
  stage: string;
  /** Moments of the animation, seconds: packDrop, tear, land, shimmer, stamp, meter, pill, flag, badge, name, clubFrom, clubTo, arrow, stats, statsDur, flipAt, flipMid, flipEnd. */
  t: Record<string, number>;
  meterSteps: number[];
  glints: number[];
  tickCount: number;
  /** k9 one-by-one reveal: the stat ticks, the price tag and the finale (sfx.py then skips the name and the counter sounds). */
  reveal?: { statTicks: number[]; money?: number; finale: number };
  /** Seconds of smooth fade-out at the end of the track (default 0.05: the old short tail). */
  fadeOut?: number;
  /** Seed of the random choices (derive it from the post id): the same seed renders the same sound. */
  seed?: number;
  /** A music bed is mixed in: sfx.py leaves out its own pad and closing chord, music.py supplies the harmony. */
  music?: boolean;
}

/** Stable 32-bit seed from a string (FNV-1a), for the per-post sound. */
export function seedOf(id: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/** Synthesises the effects for the given moments into a 48 kHz stereo WAV. */
export async function renderSfx(ev: SfxEvents, outWav: string): Promise<void> {
  mkdirSync(dirname(outWav), { recursive: true });
  const evPath = `${outWav}.events.json`;
  writeFileSync(evPath, JSON.stringify(ev));
  await new Promise<void>((resolveRun, reject) => {
    execFile(SFX_PYTHON, [join(here, "sfx.py"), evPath, outWav], { timeout: 120_000 }, (err, _o, stderr) => {
      if (err) reject(new Error(`sfx failed (needs python3 with numpy and scipy, set SFX_PYTHON): ${String(stderr || err.message).trim().split("\n").slice(-3).join(" | ").slice(0, 300)}`));
      else resolveRun();
    });
  });
}

/** Synthesises the music bed (music.py) for the same moments: tempo-synced to them, ducked under the hits, stage mood from ev.stage. */
export async function renderMusic(ev: SfxEvents, outWav: string): Promise<void> {
  mkdirSync(dirname(outWav), { recursive: true });
  const evPath = `${outWav}.events.json`;
  writeFileSync(evPath, JSON.stringify(ev));
  await new Promise<void>((resolveRun, reject) => {
    execFile(SFX_PYTHON, [join(here, "music.py"), evPath, outWav], { timeout: 120_000 }, (err, _o, stderr) => {
      if (err) reject(new Error(`music failed (needs python3 with numpy and scipy, set SFX_PYTHON): ${String(stderr || err.message).trim().split("\n").slice(-3).join(" | ").slice(0, 300)}`));
      else resolveRun();
    });
  });
}

export interface Loudness {
  integrated: number;
  truePeak: number;
  range: number;
}

/** Two-pass loudnorm on a filter graph that ends in the [mix] label: measure, then apply linearly with the measured values. */
async function normalise(graph: string, inputs: string[], out: string, duration: number): Promise<Loudness> {
  const target = `I=${MIX_LUFS}:TP=${MIX_TP}:LRA=11`;
  const first = await runFfmpeg([...inputs, "-filter_complex", `${graph};[mix]loudnorm=${target}:print_format=json[o]`, "-map", "[o]", "-f", "null", "-"], 120_000);
  const json = first.stderr.slice(first.stderr.lastIndexOf("{"), first.stderr.lastIndexOf("}") + 1);
  const m = JSON.parse(json) as Record<string, string>;
  const measured = `measured_I=${m.input_i}:measured_TP=${m.input_tp}:measured_LRA=${m.input_lra}:measured_thresh=${m.input_thresh}:offset=${m.target_offset}:linear=true`;
  await runFfmpeg([...inputs, "-filter_complex", `${graph};[mix]loudnorm=${target}:${measured}:print_format=summary,alimiter=limit=0.6:attack=2:release=50:level=disabled,atrim=0:${duration.toFixed(2)}[o]`, "-map", "[o]", "-ar", "48000", "-c:a", "pcm_s16le", out], 120_000);
  return { integrated: Number(m.input_i), truePeak: Number(m.input_tp), range: Number(m.input_lra) };
}

/** Light glue on the effects: a gentle compressor, so the sub boom does not use up all the headroom. */
const SFX_CHAIN = "aresample=48000,aformat=channel_layouts=stereo,acompressor=threshold=0.25:ratio=2.2:attack=6:release=160:makeup=1.6";

/** The effects alone at the target loudness (for review: sfx-only.wav). Returns the loudness measured before normalising. */
export async function exportSfxOnly(sfxWav: string, out: string, duration: number): Promise<Loudness> {
  return normalise(`[0:a]${SFX_CHAIN}[mix]`, ["-i", sfxWav], out, duration);
}

/**
 * Effects plus one voice clip starting at `voiceAt` seconds. The voice is levelled first, the effects duck under it (side-chain
 * compressor), then the sum is loudness-normalised. Without a voice this equals exportSfxOnly.
 */
export async function mixAudio(opts: { sfxWav: string; musicWav?: string; voice?: { path: string; at: number }; duration: number; out: string }): Promise<Loudness> {
  const { sfxWav, musicWav, voice, duration, out } = opts;
  if (musicWav && !voice) {
    // The bed was rendered at its final level against the effects (about 14-18 dB under their peaks): a plain sum, no extra gain.
    const graph = [`[0:a]${SFX_CHAIN}[sfx]`, `[1:a]aresample=48000,aformat=channel_layouts=stereo[mus]`, `[sfx][mus]amix=inputs=2:duration=first:normalize=0:dropout_transition=0[mix]`].join(";");
    return normalise(graph, ["-i", sfxWav, "-i", musicWav], out, duration);
  }
  if (!voice) return exportSfxOnly(sfxWav, out, duration);
  const ms = Math.round(voice.at * 1000);
  const graph = [
    `[0:a]${SFX_CHAIN}[sfx]`,
    `[1:a]aresample=48000,aformat=channel_layouts=stereo,loudnorm=I=-16:TP=-1.5:LRA=9,adelay=${ms}|${ms},apad=whole_dur=${duration.toFixed(2)},atrim=0:${duration.toFixed(2)},asplit=2[vsc][vm]`,
    `[sfx][vsc]sidechaincompress=threshold=0.02:ratio=7:attack=12:release=450:makeup=1[duck]`,
    `[duck][vm]amix=inputs=2:duration=first:normalize=0:dropout_transition=0[mix]`,
  ].join(";");
  return normalise(graph, ["-i", sfxWav, "-i", voice.path], out, duration);
}
