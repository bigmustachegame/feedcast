#!/usr/bin/env python3
"""Background music of the transfer card Reel, one mood per deal stage. Everything is synthesised here with numpy and scipy (additive
and FM voices, filtered noise, no samples, no third-party audio), so there is nothing to license. The track is tempo-synced to the
animation: the beat grid is anchored on the pack tear and its beat length is chosen so that a whole number of beats lies between the
tear and the card flip. It is deterministic: the same events (including the "seed", derived from the post id) give the same file.

  cold    E minor, ~72 bpm   airy pad, glassy plucks, sub drone, no drums
  warm    G major, ~95 bpm   soft electric piano, warm pad, light shaker, soft sub
  hot     A minor, ~126 bpm  pulsing saw bass with a rising filter, ticking hats that speed up into the reveal, light kick
  sealed  B minor, ~116 bpm  stronger kick, claps, chord stabs, a lift (octave pad and crash) at the reveal
  packed  D major, ~120 bpm  bright pad, full hit and a short synth fanfare motif at the reveal, bell arpeggio

The groove is ducked under the pack hits (drop, tear, landing, stamp, flip). Accents (the hit at the reveal, the motif) are not ducked.
Usage: music.py events.json out.wav  (events.json is the sfx.py event file plus "seed")
"""

import json
import sys

import numpy as np
from scipy import signal
from scipy.io import wavfile

import sfx
from sfx import GLASS, N, SR, bell, dbg, filt, make_ir, reverb, stereo, tt, wide_noise

# --- theory -------------------------------------------------------------------------------------------------------------


def mtof(m):
    return 440.0 * 2.0 ** ((m - 69) / 12.0)


# (bass midi, upper-voice midi list). Progressions are cycled one chord per bar; the last chord of the track is the first one again.
STAGES = {
    "cold": dict(
        bpm=72,
        prog=[(40, [55, 59, 62, 66]), (36, [59, 62, 64, 67])],  # Em9, Cmaj9
        scale=[76, 79, 83, 86, 88, 91],
    ),
    "warm": dict(
        bpm=95,
        prog=[(43, [59, 62, 66, 69]), (40, [55, 59, 62, 64]), (36, [59, 64, 67, 71]), (38, [57, 62, 64, 66])],  # Gmaj9, Em7, Cmaj9, Dadd9
        scale=[71, 74, 76, 79, 81, 83],
    ),
    "hot": dict(
        bpm=126,
        prog=[(45, [57, 60, 64]), (41, [57, 60, 65]), (43, [55, 59, 62]), (40, [56, 59, 64])],  # Am, F, G, E
        scale=[69, 72, 74, 76, 79],
    ),
    "sealed": dict(
        bpm=116,
        prog=[(35, [59, 62, 66]), (31, [55, 59, 62]), (38, [57, 62, 66]), (33, [57, 61, 64])],  # Bm, G, D, A
        scale=[71, 74, 76, 78, 81],
    ),
    "packed": dict(
        bpm=120,
        prog=[(38, [62, 66, 69, 74]), (33, [61, 64, 69, 73]), (35, [62, 66, 71, 74]), (31, [62, 67, 71, 74])],  # D, A, Bm, G
        scale=[74, 76, 78, 81, 83, 86],
    ),
}

# --- voices -------------------------------------------------------------------------------------------------------------


def pad(notes, dur, cutoff, atk, rel, tilt=1.3, harm=12, det=0.006, gain=1.0):
    """Detuned additive saw pad, low-passed by weighting the harmonics, smooth attack and release."""
    n = N(dur + rel)
    t = tt(n)
    out = np.zeros((n, 2))
    for m in notes:
        f = mtof(m)
        for c, d in enumerate((-det, det)):
            ff = f * (1.0 + d)
            ks = np.arange(1, int(max(1, min(harm, 9000.0 // ff))) + 1)
            amps = (1.0 / ks ** tilt) / np.sqrt(1.0 + (ks * ff / cutoff) ** 4)
            out[:, c] += np.sin(np.outer(t, 2 * np.pi * ff * ks) + ks * 1.7) @ amps
    env = np.minimum(1.0, t / atk) ** 2 * np.clip((dur + rel - t) / rel, 0, 1) ** 2
    return out * env[:, None] * gain / np.sqrt(len(notes))


def ep(f, dur, vel=1.0):
    """Soft electric piano: FM with a decaying index plus a tine."""
    n = N(dur)
    t = tt(n)
    idx = 1.6 * vel * np.exp(-t / 0.22)
    y = np.sin(2 * np.pi * f * t + idx * np.sin(2 * np.pi * f * t)) * np.exp(-t / 0.8)
    y += 0.12 * np.sin(2 * np.pi * f * 4 * t) * np.exp(-t / 0.08)
    y *= np.minimum(1.0, t / 0.004)
    y[-N(0.03):] *= np.linspace(1, 0, N(0.03))
    return y * vel


def sub(f, dur, drive=0.3):
    """Sine bass with a soft second and third harmonic so that it stays audible on a phone."""
    n = N(dur)
    t = tt(n)
    y = np.sin(2 * np.pi * f * t) + drive * np.sin(4 * np.pi * f * t) + drive * 0.4 * np.sin(6 * np.pi * f * t)
    a, r = N(0.012), N(min(0.08, dur / 2))
    env = np.ones(n)
    env[:a] = np.linspace(0, 1, a)
    env[-r:] *= np.linspace(1, 0, r)
    return y * env


def saw_bass(f, dur, cutoff, gain=1.0):
    n = N(dur)
    t = tt(n)
    ks = np.arange(1, int(min(24, 6000 // f)) + 1)
    amps = (1.0 / ks) / np.sqrt(1.0 + (ks * f / cutoff) ** 4)
    y = np.sin(np.outer(t, 2 * np.pi * f * ks)) @ amps
    y += 0.8 * np.sin(2 * np.pi * f * t)
    a, r = N(0.004), N(min(0.05, dur / 2))
    env = np.exp(-t / (dur * 1.2))
    env[:a] *= np.linspace(0, 1, a)
    env[-r:] *= np.linspace(1, 0, r)
    return y * env * gain


def kick(level=1.0):
    n = N(0.45)
    t = tt(n)
    f = 46.0 + 120.0 * np.exp(-t / 0.028)
    y = np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-t / 0.15)
    y += sfx.R.standard_normal(n) * np.exp(-t / 0.003) * 0.12
    y[: N(0.001)] *= np.linspace(0, 1, N(0.001))
    return filt(y, "lowpass", 1800) * level


def hat(open_=False):
    dur = 0.28 if open_ else 0.06
    n = N(dur)
    t = tt(n)
    y = filt(sfx.R.standard_normal(n), "highpass", 7500) * np.exp(-t / (0.09 if open_ else 0.012))
    y[: N(0.0005)] *= np.linspace(0, 1, N(0.0005))
    return y


def shaker(level=1.0):
    n = N(0.14)
    t = tt(n)
    y = filt(sfx.R.standard_normal(n), "bandpass", [4500, 9500]) * np.exp(-t / 0.04)
    y *= np.minimum(1.0, t / 0.012)
    return y * level


def clap(level=1.0):
    n = N(0.3)
    t = tt(n)
    y = np.zeros(n)
    nz = filt(sfx.R.standard_normal(n), "bandpass", [1100, 3800])
    for d, a in ((0.0, 0.7), (0.011, 0.8), (0.024, 0.9)):
        s0 = N(d)
        y[s0:] += nz[: n - s0] * np.exp(-np.clip(t[: n - s0], 0, None) / 0.006) * a
    y += nz * np.exp(-t / 0.09) * np.minimum(1.0, t / 0.02) * 0.5
    return y * level


def stab(notes, dur=0.4, cutoff=2600.0):
    """Short saw chord stab with a plucked low-pass envelope."""
    n = N(dur)
    t = tt(n)
    out = np.zeros((n, 2))
    for m in notes:
        f = mtof(m)
        for c, d in enumerate((-0.004, 0.004)):
            ff = f * (1 + d)
            ks = np.arange(1, int(min(14, 8000 // ff)) + 1)
            amps = (1.0 / ks) / np.sqrt(1.0 + (ks * ff / cutoff) ** 4)
            out[:, c] += np.sin(np.outer(t, 2 * np.pi * ff * ks)) @ amps
    env = np.exp(-t / 0.16) * np.minimum(1.0, t / 0.004)
    env[-N(0.02):] *= np.linspace(1, 0, N(0.02))
    return out * env[:, None] / np.sqrt(len(notes))


def lead(f, dur, gain=1.0):
    """Synth lead for the fanfare motif: odd and even harmonics, slow vibrato, brightness follows the note's attack."""
    n = N(dur)
    t = tt(n)
    vib = 1.0 + 0.004 * np.sin(2 * np.pi * 5.5 * t) * np.clip((t - 0.12) / 0.2, 0, 1)
    ph = 2 * np.pi * np.cumsum(f * vib) / SR
    y = np.zeros(n)
    for k in range(1, 8):
        y += np.sin(k * ph + k) / k ** 1.15 * (1.0 if k * f < 7000 else 0.0)
    y += 0.7 * np.sin(0.5 * ph)  # octave below for body
    env = np.minimum(1.0, t / 0.012) * np.exp(-t / (dur * 2.2))
    r = N(min(0.18, dur / 2))
    env[-r:] *= np.linspace(1, 0, r)
    y = filt(y, "lowpass", 5200)
    return y * env * gain


def crash(dur=1.4, level=1.0):
    n = N(dur)
    t = tt(n)
    y = filt(wide_noise(n), "highpass", 4200) * (np.minimum(1.0, t / 0.01) * np.exp(-t / 0.55))[:, None]
    return y * level


def icy_air(dur):
    n = N(dur)
    y = filt(wide_noise(n), "bandpass", [5000, 9000])
    return y


class Bus:
    def __init__(self, dur):
        self.n = N(dur) + N(2.5)
        self.dry = np.zeros((self.n, 2))
        self.wet = np.zeros((self.n, 2))

    def add(self, sig, at, db=0.0, send=0.0, pan=0.0):
        sig = stereo(sig) if np.ndim(sig) == 1 else sig
        if pan:
            a = (pan + 1.0) * np.pi / 4.0
            sig = sig * np.array([np.cos(a) * 1.414, np.sin(a) * 1.414])
        i = N(at) if at > 0 else 0
        if at < 0:
            sig = sig[N(-at):]
        m = min(len(sig), self.n - i)
        if m <= 0:
            return
        g = dbg(db)
        self.dry[i:i + m] += sig[:m] * g
        if send > 0:
            self.wet[i:i + m] += sig[:m] * g * send


# --- arrangement --------------------------------------------------------------------------------------------------------


class Grid:
    """Beat grid anchored on the tear: beat k is at tear + k * b; flip beat is nB."""

    def __init__(self, ev, bpm):
        T = ev["t"]
        self.tear = T["tear"]
        span = max(1.0, T["flipAt"] - T["tear"])
        self.nB = max(4, int(round(span * bpm / 60.0)))
        self.b = span / self.nB
        self.D = ev["duration"]
        self.flip = T["flipAt"]

    def at(self, k):
        return self.tear + k * self.b

    def k_start(self, step):
        """First grid position (in beats, a multiple of `step`) with a time of at least 0.04 s."""
        k = -int(np.floor(self.tear / self.b / step)) * step
        while self.at(k) < 0.04:
            k += step
        return k

    def positions(self, k0, k1, step):
        k = k0
        while k < k1 - 1e-9:
            yield k
            k += step


def chord_for(prog, k, nB):
    if k >= nB:
        return prog[0]
    return prog[int(max(0, k) // 4) % len(prog)]


def bars(g):
    """(start beat, end beat, bar index) of the chord segments: the pre-tear chord, bars of 4 beats up to the flip, then the closing chord."""
    out = [(None, 0, 0)]
    k, i = 0, 0
    while k < g.nB:
        end = min(k + 4, g.nB)
        if g.nB - end < 2 and end < g.nB:
            end = g.nB
        out.append((k, end, i))
        k, i = end, i + 1
    out.append((g.nB, None, 0))
    return out


def lay_pad(bed, g, prog, cutoff, gain_db, atk=0.3, rel=0.5, tilt=1.3, send=0.5, extra_oct=0, gain=1.0):
    """One pad voice per chord segment; segments overlap by the release so the changes are smooth."""
    D = g.D
    for k0, k1, i in bars(g):
        t0 = 0.0 if k0 is None else g.at(k0)
        t1 = g.at(0) if k0 is None and k1 == 0 else (D + 0.5 if k1 is None else g.at(k1))
        chord = prog[i % len(prog)]
        notes = [m + 12 * extra_oct for m in chord[1]]
        a = atk if k0 is None else max(0.18, atk * 0.7)
        bed.add(pad(notes, t1 - t0 + 0.05, cutoff, a, rel, tilt=tilt, gain=gain), t0, gain_db, send)


def arrange(stage, ev, rng):
    spec = STAGES[stage]
    prog = spec["prog"]
    g = Grid(ev, spec["bpm"])
    D, b, tear = g.D, g.b, g.tear
    bed, acc = Bus(D), Bus(D)  # bed is ducked under the hits, acc (accents) is not
    nB = g.nB

    if stage == "cold":
        lay_pad(bed, g, prog, 2400, -6, atk=0.3, rel=0.7, tilt=1.1, send=0.7)
        lay_pad(bed, g, prog, 4200, -17, atk=0.3, rel=0.7, tilt=1.0, send=0.8, extra_oct=1)
        bed.add(sub(mtof(40), D + 0.5, 0.2), 0, -9, 0.0)
        tb = tt(N(D))
        bed.add(icy_air(D) * (0.5 + 0.5 * np.sin(2 * np.pi * 0.16 * tb))[:, None] * np.clip(tb / 1.0, 0, 1)[:, None], 0, -33, 0.5)
        # sparse glassy plucks on the eighth grid, away from the hits
        for k in g.positions(g.k_start(0.5), nB + 1.5, 0.5):
            if rng.random() < (0.5 if k >= 0 else 0.25):
                m = int(rng.choice(spec["scale"]))
                bed.add(bell(mtof(m), 1.6, 0.8, **GLASS) * rng.uniform(0.45, 1.0), g.at(k), -14, 0.8, pan=rng.uniform(-0.7, 0.7))

    elif stage == "warm":
        lay_pad(bed, g, prog, 1400, -9, atk=0.3, rel=0.6, tilt=1.6, send=0.5)
        for k0, k1, i in bars(g):
            if k0 is None:
                continue
            root = prog[i % len(prog)][0]
            for kk in (k0, k0 + 2):
                if kk < (k1 if k1 is not None else nB):
                    bed.add(sub(mtof(root), 1.7 * b, 0.35), g.at(kk), -8, 0.1)
        # electric piano broken chords on eighths from the reveal
        pat = [0, 1, 2, 3, 2, 1, 2, 3]
        for k in g.positions(0.0, nB, 0.5):
            ch = chord_for(prog, k, nB)[1]
            idx = pat[int(round(k * 2)) % 8] % len(ch)
            vel = rng.uniform(0.55, 0.9) * (1.0 if int(round(k * 2)) % 2 == 0 else 0.75)
            bed.add(ep(mtof(ch[idx] + 12), 1.2, vel), g.at(k) + rng.uniform(0, 0.006), -11, 0.4, pan=0.25 * (idx - 1.5) / 1.5)
        # light shaker: eighths, offbeats a touch louder; it arrives in the pack-wobble
        sh = shaker(1.0)
        for k in g.positions(g.k_start(0.5), nB, 0.5):
            off = int(round(k * 2)) % 2 == 1
            bed.add(sh, g.at(k), -21 if off else -26, 0.15, pan=0.2 if off else -0.2)
        bed.add(ep(mtof(prog[0][1][1] + 24), 2.2, 0.5), g.at(nB), -14, 0.7)

    elif stage == "hot":
        lay_pad(bed, g, prog, 1000, -10, atk=0.25, rel=0.4, tilt=1.4, send=0.3)
        # pulsing bass: eighths from the very start, the filter opens towards the reveal
        step = 0.5
        for k in g.positions(g.k_start(step), nB, step):
            ch = chord_for(prog, k, nB) if k >= 0 else prog[0]
            root = ch[0]
            j = int(round(k * 2)) % 8
            m = root + (12 if j in (3, 6) else 0)
            tcur = g.at(k)
            fc = 220.0 + 1900.0 * min(1.0, max(0.0, tcur / tear)) ** 1.5 if k < 0 else 1500.0 + (300 if j % 4 == 0 else 0)
            bed.add(saw_bass(mtof(m), 0.8 * b * step * 2, fc), tcur, -8 if j % 2 == 0 else -11, 0.05)
        # ticking hats: eighths, then sixteenths in the last beat before the reveal and after it
        h, ho = hat(), hat(True)
        for k in g.positions(g.k_start(0.25), nB, 0.25):
            tcur = g.at(k)
            if k < -1.0 and abs(k * 4 % 2) > 1e-6:
                continue  # eighths only in the pack-wobble
            ramp = 0.35 + 0.65 * min(1.0, tcur / tear) if k < 0 else 1.0
            accent = 1.0 if abs(k * 2 % 1) < 1e-6 else 0.55
            bed.add(h, tcur, -26 + 6 * ramp * accent - 6, 0.1, pan=0.35 * np.sin(k * 2.3))
        for k in g.positions(0.5, nB, 2.0):
            bed.add(ho, g.at(k + 0.5) if k + 0.5 < nB else g.at(k), -27, 0.2)
        kk = kick(1.0)
        for k in g.positions(0, nB, 1.0):
            bed.add(kk, g.at(k), -8 if int(k) % 2 == 0 else -14, 0.0)
        acc.add(sub(mtof(prog[0][0] - 12), 0.9, 0.3), g.at(0) + 0.02, -9, 0.0)

    elif stage == "sealed":
        lay_pad(bed, g, prog, 1500, -10, atk=0.25, rel=0.5, tilt=1.4, send=0.4)
        kk = kick(1.0)
        for k in g.positions(-2.0, nB, 1.0):
            if g.at(k) < 0.2:
                continue
            ramp = 0.25 + 0.2 * (k + 3) if k < 0 else 1.0
            bed.add(kk, g.at(k), -6 + 20 * np.log10(min(1.0, ramp)), 0.0)
        cl = clap(1.0)
        for k in g.positions(1.0, nB, 2.0):
            bed.add(cl, g.at(k), -17, 0.35)
        for k0, k1, i in bars(g):
            if k0 is None:
                continue
            ch = prog[i % len(prog)]
            end = k1 if k1 is not None else nB
            for off, lvl in ((0.0, -12), (1.5, -15), (3.0, -14)):
                if k0 + off < end:
                    bed.add(stab(ch[1] + [ch[1][0] + 12], 0.45), g.at(k0 + off), lvl, 0.35, pan=0.15 if off else -0.15)
            for kk2 in range(int(k0), int(end)):
                bed.add(sub(mtof(ch[0] + 12), 0.9 * b, 0.45), g.at(kk2), -10, 0.0)
        oh = hat(True)
        for k in g.positions(0.5, nB, 1.0):
            bed.add(oh, g.at(k), -28, 0.15, pan=0.3)
        # the lift at the reveal: an octave-up bright pad and a crash (accents, not ducked)
        acc.add(pad([m + 12 for m in prog[0][1]], nB * b, 3800, 0.15, 0.6, tilt=1.0, gain=1.0), tear, -15, 0.6)
        acc.add(crash(1.6, 1.0), tear + 0.03, -26, 0.3)
        acc.add(kk, g.flip, -7, 0.0)

    elif stage == "packed":
        lay_pad(bed, g, prog, 3200, -9, atk=0.25, rel=0.5, tilt=1.1, send=0.5)
        lay_pad(bed, g, prog, 5000, -17, atk=0.25, rel=0.5, tilt=1.0, send=0.6, extra_oct=1)
        # the full hit at the reveal (accent): big chord, sub boom, cymbal, then the fanfare motif
        hit = pad(prog[0][1] + [prog[0][1][0] + 12], 1.6, 4200, 0.004, 0.9, tilt=0.9, gain=1.0)
        acc.add(hit, tear, -6, 0.5)
        acc.add(sfx.stereo(sfx.sub_boom(80, 42, 0.5, 1.6, 0.05)), tear, -3, 0.0)
        acc.add(crash(1.8, 1.0), tear + 0.01, -22, 0.4)
        motif = [(0.0, 69, 0.5), (0.5, 74, 0.5), (1.0, 78, 0.5), (1.5, 81, 2.0)]  # A4 D5 F#5 A5
        for kk3, m, ln in motif:
            acc.add(lead(mtof(m), ln * b + 0.15, 1.0), g.at(kk3 + 0.0) + 0.02, -9, 0.45, pan=0.0)
        kk = kick(1.0)
        for k in g.positions(1.0, nB, 1.0):
            if int(k) % 2 == 0:
                bed.add(kk, g.at(k), -10, 0.0)
        sh = shaker(1.0)
        for k in g.positions(0.0, nB, 0.25):
            bed.add(sh, g.at(k), -27 if abs(k % 0.5) < 1e-6 else -31, 0.15, pan=0.25 * np.sin(k * 3))
        # bright bell arpeggio on eighths
        pat = [0, 2, 1, 3, 2, 3, 1, 2]
        for k in g.positions(2.0, nB, 0.5):
            ch = chord_for(prog, k, nB)[1]
            m = ch[pat[int(round(k * 2)) % 8] % len(ch)] + 12
            bed.add(bell(mtof(m), 1.0, 0.5, **GLASS) * rng.uniform(0.6, 1.0), g.at(k), -19, 0.6, pan=rng.uniform(-0.5, 0.5))
        for k in g.positions(0.0, nB, 2.0):
            bed.add(sub(mtof(chord_for(prog, k, nB)[0]), 1.9 * b, 0.45), g.at(k), -8, 0.1)
        # the closing motif: the last three notes an octave up
        for kk3, m, ln in ((0.0, 81, 0.5), (0.5, 86, 2.0)):
            acc.add(lead(mtof(m), ln * b + 0.2, 0.8), g.flip + 0.05 + kk3 * b, -14, 0.6)

    # the closing chord on the tonic (all stages), from the flip: a calm pad that fades with the master
    acc_t = g.flip
    closing = prog[0]
    bed_close = pad(closing[1], D - acc_t + 0.8, {"cold": 2400, "warm": 1500, "hot": 1200, "sealed": 1800, "packed": 3600}[stage], 0.25, 0.6, tilt=1.3)
    bed.add(bed_close, acc_t - 0.02, -9, 0.6)
    bed.add(sub(mtof(closing[0]), D - acc_t + 0.8, 0.3), acc_t, -11, 0.0)
    return bed, acc, g


def duck_curve(n, hits):
    """Sidechain-style gain: each hit pulls the bed down by `db` dB (fast attack, exponential recovery)."""
    t = np.arange(n) / SR
    g = np.ones(n)
    for h, db, rel in hits:
        depth = 1.0 - dbg(-abs(db))
        ramp = np.clip((t - (h - 0.02)) / 0.02, 0, 1)
        g *= 1.0 - depth * ramp * np.exp(-np.clip(t - h, 0, None) / rel)
    return g


def compose(ev):
    stage = ev["stage"]
    seed = int(ev.get("seed", 20260213)) & 0xFFFFFFFF
    sfx.R = np.random.default_rng(seed ^ 0x5A17)
    rng = np.random.default_rng(seed ^ 0xC0FFEE)
    D = ev["duration"]
    T = ev["t"]
    bed, acc, g = arrange(stage, ev, rng)
    ir = make_ir(2.0)
    d = bed.dry + reverb(bed.wet, ir) * 0.7
    a = acc.dry + reverb(acc.wet, ir) * 0.7
    hits = [(T["packDrop"], 4.0, 0.3), (T["tear"], 9.0, 0.7), (T["land"], 3.0, 0.3), (T["stamp"], 5.0, 0.4), (T["flipMid"], 4.5, 0.4), (T["flipEnd"], 3.0, 0.3)]
    n = len(d)
    mix = d * duck_curve(n, hits)[:, None] + a
    mix = filt(mix, "highpass", 30, 2)
    mix = mix[: N(D)]
    # soft glue, then the master fades: a short fade-in (0.25 s) and the cosine fade-out shared with the effects
    mix = np.tanh(mix * 0.9) / np.tanh(0.9)
    fi = N(0.25)
    mix[:fi] *= (0.5 - 0.5 * np.cos(np.linspace(0, np.pi, fi)))[:, None]
    fo = N(max(0.05, float(ev.get("fadeOut", 0.05))))
    mix[-fo:] *= (0.5 + 0.5 * np.cos(np.linspace(0, np.pi, fo)))[:, None]
    # level: the groove (tear..flip) sits at an RMS of musicRmsDb dBFS, the peak is capped at musicPeakDb dBFS
    i0, i1 = N(T["tear"] + 0.3), N(T["flipAt"])
    rms = float(np.sqrt(np.mean(mix[i0:i1] ** 2))) + 1e-9
    peak = float(np.max(np.abs(mix))) + 1e-9
    scale = min(dbg(float(ev.get("musicRmsDb", -26.0))) / rms, dbg(float(ev.get("musicPeakDb", -17.0))) / peak)
    return mix * scale


def main():
    ev = json.load(open(sys.argv[1]))
    mix = compose(ev)
    wavfile.write(sys.argv[2], SR, mix.astype(np.float32))


if __name__ == "__main__":
    main()
