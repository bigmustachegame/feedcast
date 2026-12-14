#!/usr/bin/env python3
"""Sound design of the @transferpacks pack-opening Reel, synthesised from scratch (numpy + scipy only, no samples, no licences).

usage: sfx.py <events.json> <out.wav>

events.json (seconds): {"duration": 10.4, "stage": "hot", "t": {packDrop, tear, land, shimmer, stamp, meter, pill, flag, badge, name,
clubFrom, clubTo, arrow, stats, statsDur, flipAt, flipMid, flipEnd}, "meterSteps": [..], "glints": [..], "tickCount": 18}

Layers: soft ambient bed, pack drop thud, building riser (swept noise + rising tone + foil crinkle), foil tear (band-passed crackle),
reveal impact (sub boom + transient + reverb tail), card whoosh and landing, holo sparkle chimes, stage-flavoured stamp hit (icy crackle,
warm whoosh, short heat whoosh + thump, metal seal clank, celebration), soft counting ticks, FROM/TO hits, flip whoosh and a closing gold chime.
Everything goes through a stereo bus with a synthetic hall reverb send. Output: 48 kHz stereo 16-bit WAV, peak about -1 dBFS (loudness
is set later by ffmpeg).
"""
import json
import sys

import numpy as np
from scipy import signal
from scipy.io import wavfile

SR = 48000
R = np.random.default_rng(20260213)


def N(sec):
    return max(1, int(round(sec * SR)))


def tt(n):
    return np.arange(n) / SR


def dbg(x):
    return 10.0 ** (x / 20.0)


# --- building blocks ----------------------------------------------------------------------------------------------------


def exp_env(n, tau, attack=0.002):
    e = np.exp(-tt(n) / tau)
    a = min(N(attack), n)
    if a > 1:
        e[:a] *= np.linspace(0.0, 1.0, a)
    return e


def filt(x, kind, f, order=2):
    sos = signal.butter(order, f, btype=kind, fs=SR, output="sos")
    return signal.sosfilt(sos, x, axis=0)


def svf_bp(x, fc, q):
    """Band-pass with a swept centre frequency (Chamberlin state-variable filter, no zipper noise)."""
    fc = np.minimum(fc, 9000.0)
    f = (2.0 * np.sin(np.pi * fc / SR)).tolist()
    damp = 1.0 / q
    low = band = 0.0
    xs = x.tolist()
    out = [0.0] * len(xs)
    for i, s in enumerate(xs):
        low += f[i] * band
        high = s - low - damp * band
        band += f[i] * high
        out[i] = band
    return np.array(out)


def pan_mono(x, p):
    """Constant-power pan. p: -1 left .. 1 right, scalar or array."""
    a = (np.asarray(p) + 1.0) * np.pi / 4.0
    return np.stack([x * np.cos(a), x * np.sin(a)], axis=1)


def wide_noise(n):
    return np.stack([R.standard_normal(n), R.standard_normal(n)], axis=1)


def mixin(*parts):
    """Sum of stereo/mono arrays of different lengths (the longest wins)."""
    parts = [stereo(p) for p in parts]
    out = np.zeros((max(len(p) for p in parts), 2))
    for p in parts:
        out[: len(p)] += p
    return out


def stereo(x):
    return np.stack([x, x], axis=1) if x.ndim == 1 else x


def haas(x, ms=11.0):
    """Cheap width: delay the right channel a few ms (mono source in, stereo out)."""
    d = N(ms / 1000.0)
    r = np.concatenate([np.zeros(d), x[:-d]])
    return np.stack([x, r], axis=1)


def sub_boom(f_start, f_end, tau, dur, sweep_tau=0.04):
    n = N(dur)
    t = tt(n)
    f = f_end + (f_start - f_end) * np.exp(-t / sweep_tau)
    return np.sin(2 * np.pi * np.cumsum(f) / SR) * exp_env(n, tau, 0.003)


def noise_burst(dur, tau, lo=None, hi=None, attack=0.0005):
    n = N(dur)
    x = R.standard_normal(n) * exp_env(n, tau, attack)
    if lo and hi:
        x = filt(x, "bandpass", [lo, hi])
    elif lo:
        x = filt(x, "highpass", lo)
    elif hi:
        x = filt(x, "lowpass", hi)
    return x


def bell(f0, dur, tau=0.9, ratios=(1.0, 2.756, 5.404, 8.933), amps=(1.0, 0.5, 0.25, 0.12), taus=(1.0, 0.55, 0.32, 0.2)):
    n = N(dur)
    t = tt(n)
    y = np.zeros(n)
    for r, a, k in zip(ratios, amps, taus):
        f = f0 * r
        if f > SR * 0.45:
            continue
        y += a * np.sin(2 * np.pi * f * t + R.uniform(0, 6.283)) * np.exp(-t / (tau * k))
    at = min(N(0.0015), n)
    y[:at] *= np.linspace(0, 1, at)
    return y


GLASS = dict(ratios=(1.0, 2.0, 3.01, 4.17), amps=(1.0, 0.45, 0.22, 0.1), taus=(1.0, 0.6, 0.4, 0.25))


def crackle(dur, rates, lo, hi, amp_pow=2.0, kernel_ms=0.7):
    """Poisson clicks (rates: clicks per second, scalar or per-sample array), shaped and band-passed: foil, fire and ice."""
    n = N(dur)
    r = np.broadcast_to(np.asarray(rates, dtype=float), (n,))
    hits = R.random(n) < (r / SR)
    amps = (R.random(n) ** amp_pow) * hits * R.choice([-1.0, 1.0], n)
    k = np.exp(-tt(N(0.006)) / (kernel_ms / 1000.0))
    y = signal.fftconvolve(amps, k)[:n]
    return filt(y, "bandpass", [lo, hi])


def whoosh(dur, f0, f1, peak=0.4, q=1.7, pan0=0.0, pan1=0.0, air=0.25):
    n = N(dur)
    p = tt(n) / dur
    env = np.sin(np.pi * np.clip(p, 0, 1) ** (np.log(0.5) / np.log(peak))) ** 2
    fc = f0 * (f1 / f0) ** p
    l = svf_bp(R.standard_normal(n), fc, q)
    r = svf_bp(R.standard_normal(n), fc * 1.02, q)
    x = np.stack([l, r], axis=1)
    x += air * filt(wide_noise(n), "highpass", 2500) * 0.4
    x *= env[:, None]
    bal = pan0 + (pan1 - pan0) * p
    a = (bal + 1) * np.pi / 4
    x[:, 0] *= np.cos(a) * 1.4
    x[:, 1] *= np.sin(a) * 1.4
    return x


# --- bus and reverb -----------------------------------------------------------------------------------------------------


class Bus:
    def __init__(self, dur):
        self.n = N(dur + 3.0)
        self.dry = np.zeros((self.n, 2))
        self.wet = np.zeros((self.n, 2))

    def add(self, sig, at, db=0.0, send=0.0):
        sig = stereo(sig)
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


def make_ir(rt=1.7):
    n = N(rt * 1.15)
    t = tt(n)
    out = []
    for c in range(2):
        r = np.random.default_rng(100 + c)
        noise = r.standard_normal(n)
        bright = filt(noise, "lowpass", 7500)
        dark = filt(noise, "lowpass", 1800)
        w = np.clip(t / 1.1, 0, 1)
        tail = (bright * (1 - w) + dark * w) * np.exp(-t * 6.9 / rt)
        pre = N(0.014)
        ir = np.concatenate([np.zeros(pre), tail])[:n]
        for k in range(7):  # early reflections
            d = N(r.uniform(0.016, 0.07))
            if d < n:
                ir[d] += r.uniform(0.25, 0.6) * (1 if r.random() < 0.5 else -1) * (1 - k / 9)
        ir = filt(ir, "highpass", 140)
        out.append(ir / np.sqrt(np.sum(ir ** 2)))
    return out


def reverb(wet, ir):
    return np.stack([signal.fftconvolve(wet[:, c], ir[c])[: len(wet)] for c in range(2)], axis=1)


# --- sounds -------------------------------------------------------------------------------------------------------------


def pad_bed(dur):
    """Soft ambient drone: D major stack of detuned, slowly breathing partials (stereo)."""
    n = N(dur)
    t = tt(n)
    notes = [(73.42, 1.0), (110.0, 0.8), (146.83, 0.55), (185.0, 0.3), (220.0, 0.28), (293.66, 0.12)]
    out = np.zeros((n, 2))
    breath = 0.5 + 0.5 * np.sin(2 * np.pi * 0.085 * t + 0.7)
    for f, a in notes:
        for c, det in enumerate((0.9975, 1.0027)):
            ph = 2 * np.pi * f * det * t + R.uniform(0, 6.28)
            low = np.sin(ph) + 0.35 * np.sin(2 * ph)
            bright = sum(np.sin(k * ph) / k for k in range(3, 8))
            out[:, c] += a * (low + bright * (0.25 + 0.6 * breath))
    out = filt(out, "lowpass", 1100)
    out = filt(out, "highpass", 45)
    return out / np.max(np.abs(out))


def airy(dur):
    n = N(dur)
    x = filt(wide_noise(n), "bandpass", [600, 3200])
    x *= (0.6 + 0.4 * np.sin(2 * np.pi * 0.11 * tt(n)))[:, None]
    return x / np.max(np.abs(x))


def thud(f0=95, f1=44, tau=0.13, dur=0.5, body=420):
    n = N(dur)
    s = sub_boom(f0, f1, tau, dur, 0.05)
    b = noise_burst(dur, 0.035, None, body) * 0.9
    return s + b


def riser(dur):
    n = N(dur)
    t = tt(n)
    p = t / dur
    env = 0.04 + 0.96 * p ** 2.2
    fc = 250.0 * (7000.0 / 250.0) ** (p ** 1.3)
    noise = np.stack([svf_bp(R.standard_normal(n), fc, 2.2), svf_bp(R.standard_normal(n), fc * 1.04, 2.2)], axis=1) * env[:, None] * 1.5
    f = 170.0 * (1050.0 / 170.0) ** (p ** 1.15)
    ph = 2 * np.pi * np.cumsum(f) / SR
    trem = 1.0 - 0.45 * p * (0.5 + 0.5 * np.sin(2 * np.pi * (4.0 + 15.0 * p) * t))
    tone = np.zeros((n, 2))
    for c, det in enumerate((0.996, 1.004)):
        w = np.sin(ph * det) + 0.5 * np.sin(2 * ph * det + 0.3) + 0.22 * np.sin(3 * ph * det) + 0.35 * np.sin(1.5 * ph * det)
        tone[:, c] = w
    tone = filt(tone, "lowpass", 4200) * (env ** 1.4 * trem)[:, None] * 0.34
    rumble = filt(R.standard_normal(n), "lowpass", 110) * (p ** 1.6) * 2.2
    foil = crackle(dur, 20 + 220 * p ** 1.5, 3500, 9500, 2.5) * (0.2 + 0.8 * p) * 2.0
    out = noise + tone + haas(rumble, 6) * 0.6 + wide_noise(n) * 0 + haas(foil, 9) * 0.55
    # the last 25 ms are pulled down: a tiny breath of silence before the tear
    fade = N(0.025)
    out[-fade:] *= np.linspace(1, 0, fade)[:, None]
    return out


def tear(dur=0.34):
    """Crisp foil rip: dense band-passed crackle that thins out, a fast rising zip and a metallic edge."""
    n = N(dur)
    t = tt(n)
    rates = 5200 * np.exp(-t / 0.07) + 220
    c = crackle(dur, rates, 1800, 10500, 1.4, 0.45) * 7.0
    zip_ = np.stack([svf_bp(R.standard_normal(n), 1500 * (6500 / 1500) ** (t / 0.2).clip(0, 1), 3.0) for _ in range(2)], axis=1) * (exp_env(n, 0.07, 0.003))[:, None] * 1.1
    edge = filt(R.standard_normal(n), "highpass", 6000) * exp_env(n, 0.03, 0.001) * 0.6
    return haas(c, 8) + zip_ + stereo(edge)


def impact(strength=1.0):
    """The reveal: sub boom 48-60 Hz with a fast pitch drop, mid thump, transient crack and a bright metallic tail."""
    dur = 1.6
    n = N(dur)
    boom = sub_boom(84, 50, 0.55, dur, 0.07)
    boom2 = sub_boom(150, 100, 0.18, dur, 0.03) * 0.5
    thump = noise_burst(dur, 0.12, None, 260) * 1.3
    crack = noise_burst(0.12, 0.012, 1800, None) * 1.2
    click = noise_burst(0.02, 0.003, 4000, None) * 1.5
    metal = np.zeros(n)
    for f in (410.0, 983.0, 1670.0, 2790.0):
        metal += np.sin(2 * np.pi * f * tt(n) + R.uniform(0, 6.28)) * np.exp(-tt(n) / 0.22) * 0.1
    shimmer = filt(wide_noise(n), "highpass", 5200) * exp_env(n, 0.45, 0.004)[:, None] * 0.22
    mono = boom * 1.6 + boom2 + thump
    mono[: len(crack)] += crack
    mono[: len(click)] += click
    out = stereo(mono * strength) + stereo(metal) * 0.8 + shimmer
    return out


def card_whoosh():
    return whoosh(0.5, 380, 3800, 0.42, 1.5, -0.25, 0.25) * 0.9 + stereo(sub_boom(160, 300, 0.2, 0.5, 0.2) * np.sin(np.pi * np.clip(tt(N(0.5)) / 0.5, 0, 1)) * 0.12)


def landing():
    return stereo(thud(120, 54, 0.1, 0.4, 500)) * 0.9


def sparkle_run(f_start, count, gap, jitter=0.012, tail=1.1, gain=1.0, steps=None, kind="glass"):
    """Rising run of chimes (D major pentatonic), panned alternately; returns stereo, onset 0."""
    scale = steps or [1174.66, 1318.51, 1480.0, 1760.0, 1975.5, 2349.3, 2637.0, 2960.0, 3520.0]
    total = gap * count + tail
    out = np.zeros((N(total), 2))
    kw = GLASS if kind == "glass" else {}
    for i in range(count):
        f = scale[min(i, len(scale) - 1)] if f_start <= 0 else f_start * 2 ** (i / 5.0)
        b = bell(f, tail, 0.5 + 0.05 * i, **kw) * (0.55 + 0.45 * (i / max(1, count - 1))) * gain
        at = N(i * gap + R.uniform(0, jitter))
        sig = pan_mono(b, ((-1) ** i) * (0.25 + 0.5 * R.random()))
        m = min(len(sig), len(out) - at)
        out[at:at + m] += sig[:m]
    return out


def sparkle_sweep(dur=0.7):
    n = N(dur)
    p = tt(n) / dur
    fc = 4500 * (11000 / 4500) ** p
    x = np.stack([svf_bp(R.standard_normal(n), fc, 4.0) for _ in range(2)], axis=1) * (np.sin(np.pi * p) ** 2)[:, None]
    return x * 0.8


# --- stage stamps -------------------------------------------------------------------------------------------------------


def stamp_base(level=1.0, pitch=120.0, floor=55.0):
    return stereo(thud(pitch, floor, 0.1, 0.45, 600)) * level


def stamp_cold():
    n = N(1.1)
    t = tt(n)
    crack = crackle(1.1, 2600 * np.exp(-t / 0.22) + 40, 3800, 12000, 1.2, 0.35) * 5.0
    shatter = noise_burst(0.2, 0.05, 6500, None) * 0.9
    ping = np.zeros(n)
    for f, a, tau in ((2637.0, 1.0, 0.55), (3951.0, 0.6, 0.4), (5274.0, 0.35, 0.3), (7040.0, 0.2, 0.2)):
        ping += a * np.sin(2 * np.pi * f * t) * np.exp(-t / tau)
    ping *= np.minimum(1, t / 0.002)
    air = whoosh(0.5, 7000, 1800, 0.25, 2.0, 0.4, -0.2) * 0.35
    out = mixin(haas(crack, 10), stereo(shatter) * 0.7, stereo(ping) * 0.22)
    out[: len(air)] += air
    return mixin(out, stamp_base(0.6, 110, 62))


def stamp_warm():
    n = N(1.3)
    t = tt(n)
    sw = whoosh(0.7, 180, 1500, 0.5, 1.2, -0.3, 0.3, air=0.1) * 1.25
    chord = np.zeros(n)
    for f, a in ((110.0, 1.0), (164.81, 0.7), (220.0, 0.8), (277.18, 0.4)):
        chord += a * (np.sin(2 * np.pi * f * t) + 0.3 * np.sin(4 * np.pi * f * t)) * 1.0
    chord = filt(chord, "lowpass", 1400) * np.exp(-t / 0.55) * np.minimum(1, t / 0.03) * 0.16
    out = stereo(chord)
    out[: len(sw)] += sw
    return mixin(out, stamp_base(0.85, 105, 52))


def stamp_hot():
    """Short, clean heat: a soft low-passed whoosh rising into a warm low thump. No crackle, no bright noise."""
    dur = 0.58
    n = N(dur)
    t = tt(n)
    p = t / dur
    env = np.sin(np.pi * np.clip(p, 0, 1) ** 0.8) ** 2
    fc = 140.0 * (820.0 / 140.0) ** p
    sw = np.stack([svf_bp(R.standard_normal(n), fc, 1.1), svf_bp(R.standard_normal(n), fc * 1.03, 1.1)], axis=1)
    sw = filt(sw, "lowpass", 1100) * env[:, None] * 1.1
    warm = np.sin(2 * np.pi * np.cumsum(70 + 40 * p) / SR) * env * 0.35
    thump = stereo(sub_boom(92, 52, 0.16, dur, 0.05)) * 1.15
    body = stereo(noise_burst(dur, 0.04, None, 320)) * 0.5
    return mixin(sw, stereo(warm), thump, body)


def stamp_sealed():
    n = N(1.8)
    t = tt(n)
    metal = np.zeros(n)
    for f, a, tau in ((520.0, 0.8, 0.42), (1161.0, 1.0, 0.32), (1594.0, 0.7, 0.26), (2431.0, 0.55, 0.2), (3270.0, 0.4, 0.15), (4410.0, 0.25, 0.1)):
        metal += a * np.sin(2 * np.pi * f * t + R.uniform(0, 6.28)) * np.exp(-t / tau)
    strike = noise_burst(0.05, 0.006, 1200, None) * 1.6
    metal = metal * np.minimum(1, t / 0.0008)
    metal[: len(strike)] += strike
    out = stereo(metal) * 0.3
    # second, softer "chunk" like a seal locking, and a tiny latch click
    d = N(0.095)
    out[d:] += stereo(metal[: n - d]) * 0.12
    click = noise_burst(0.02, 0.003, 3000, 9000) * 1.1
    c0 = N(0.21)
    out[c0:c0 + len(click)] += stereo(click) * 0.5
    return mixin(out, stamp_base(1.0, 100, 50))


def stamp_packed():
    n = N(2.2)
    t = tt(n)
    big = stereo(sub_boom(90, 48, 0.5, 2.2, 0.06) * 1.5) + stereo(noise_burst(2.2, 0.1, None, 300) * 0.9)
    chord = np.zeros((n, 2))
    for f, a in ((146.83, 1.0), (220.0, 0.8), (293.66, 0.9), (369.99, 0.7), (440.0, 0.7), (587.33, 0.45)):
        for c, det in enumerate((0.9965, 1.0035)):
            ph = 2 * np.pi * f * det * t
            chord[:, c] += a * (np.sin(ph) + 0.5 * np.sin(2 * ph) + 0.33 * np.sin(3 * ph) + 0.2 * np.sin(4 * ph))
    chord = filt(chord, "lowpass", 3000) * (np.minimum(1, t / 0.006) * np.exp(-t / 0.75))[:, None] * 0.085
    cym = filt(wide_noise(n), "highpass", 4500) * exp_env(n, 0.7, 0.003)[:, None] * 0.3
    sp = sparkle_run(0, 9, 0.065, 0.02, 1.3, 0.55)
    out = big + chord + cym
    out[: len(sp)] += sp[: n]
    return mixin(out, stamp_base(0.5, 110, 52))


STAMPS = dict(cold=stamp_cold, warm=stamp_warm, hot=stamp_hot, sealed=stamp_sealed, packed=stamp_packed)


# --- small UI sounds ----------------------------------------------------------------------------------------------------


def tick(f=2200.0, gain=1.0):
    n = N(0.05)
    t = tt(n)
    y = (np.sin(2 * np.pi * f * t) + 0.4 * np.sin(2 * np.pi * f * 1.5 * t)) * np.exp(-t / 0.007)
    y += filt(R.standard_normal(n), "highpass", 3000) * np.exp(-t / 0.002) * 0.35
    y[:N(0.0006)] *= np.linspace(0, 1, N(0.0006))
    return y * gain


def swipe(dur=0.16, p0=0.0, p1=0.0, f0=2200, f1=5200, level=1.0):
    return whoosh(dur, f0, f1, 0.55, 2.0, p0, p1, air=0.15) * level


def slam_hit(pitch=90.0, level=1.0):
    return stereo(thud(pitch * 1.4, pitch * 0.62, 0.07, 0.3, 700)) * level


# --- composition --------------------------------------------------------------------------------------------------------


def frost():
    """COLD: a glassy frost shimmer, a few very high partials ringing out over an airy breath (after the tear)."""
    dur = 1.7
    n = N(dur)
    t = tt(n)
    out = np.zeros(n)
    for f, a, tau, dl in ((5274.0, 1.0, 0.55, 0.0), (6272.0, 0.7, 0.5, 0.035), (7902.0, 0.5, 0.42, 0.07), (4699.0, 0.6, 0.6, 0.1), (9397.0, 0.28, 0.32, 0.13)):
        s0 = N(dl)
        out[s0:] += a * np.sin(2 * np.pi * f * t[: n - s0] + R.uniform(0, 6.28)) * np.exp(-t[: n - s0] / tau) * np.minimum(1, t[: n - s0] / 0.003)
    air = filt(wide_noise(n), "highpass", 7000) * exp_env(n, 0.4, 0.02)[:, None] * 0.22
    return stereo(out) * 0.3 + air


def embers():
    """HOT: sparse ember crackle that thins out, with a few rising heat sparks on top."""
    dur = 1.2
    n = N(dur)
    t = tt(n)
    rates = 260.0 * np.exp(-t / 0.4) + 18.0
    c = haas(crackle(dur, rates, 2200, 8500, 2.4, 0.6) * 2.6, 7)
    sp = sparkle_run(0, 6, 0.07, 0.03, 0.9, 0.7)
    c[: len(sp)] += sp[:n] * 0.6
    return c


def lock_thump():
    """SEALED: the seal locks in with a heavy sub thump, a metallic clank and a softer second thump just behind it."""
    n = N(1.1)
    out = stereo(thud(78, 38, 0.2, 1.1, 300)) * 1.2
    d = N(0.11)
    out[d:] += stereo(thud(95, 46, 0.12, 1.1, 360))[: n - d] * 0.5
    clank = noise_burst(0.1, 0.014, 700, 4200) * 1.4
    out[: len(clank)] += stereo(clank) * 0.55
    return out


def burst():
    """PACKED: a celebratory burst, a bright sparkle shower, a cymbal-like wash and rising chime fifths."""
    n = N(2.0)
    wash = filt(wide_noise(n), "highpass", 3500) * exp_env(n, 0.8, 0.004)[:, None] * 0.28
    out = wash
    sp = sparkle_run(0, 14, 0.045, 0.015, 1.6, 0.9)
    out[: len(sp)] += sp[:n]
    for i, f in enumerate((1174.66, 1760.0, 2349.32, 3520.0)):
        b = stereo(bell(f, 1.6, 0.9, **GLASS)) * 0.5
        d = N(0.07 * i)
        out[d: d + len(b)] += b[: n - d]
    return out


def stage_extras(stage, bus, T):
    """Small stage-flavoured additions on top of the common effects (tasteful: all well below the main hits)."""
    if stage == "cold":
        bus.add(frost(), T["tear"] + 0.05, -21, 0.7)
        bus.add(frost(), T["stamp"] + 0.05, -26, 0.7)
    elif stage == "hot":
        bus.add(embers(), T["tear"] + 0.12, -25, 0.3)
        bus.add(embers(), T["stamp"] + 0.05, -24, 0.3)
        bus.add(sparkle_sweep(0.6), T["stamp"] + 0.08, -26, 0.3)
    elif stage == "sealed":
        bus.add(lock_thump(), T["stamp"], -9, 0.2)
    elif stage == "packed":
        bus.add(burst(), T["stamp"] + 0.04, -19, 0.6)
        bus.add(burst(), T["tear"] + 0.08, -26, 0.6)


def compose(ev):
    global R
    # per-post seed: the same post id always renders the same sound
    R = np.random.default_rng(int(ev.get("seed", 20260213)) & 0xFFFFFFFF)
    music = bool(ev.get("music"))
    D = ev["duration"]
    T = ev["t"]
    stage = ev["stage"]
    bus = Bus(D)
    ir = make_ir(1.8)

    # ambient bed: fades in, swells with the riser, dips under the reveal, blooms into the closing chord, fades out
    n_bed = N(D)
    tb = tt(n_bed)
    env = np.clip(tb / 1.3, 0, 1) ** 1.5 * 0.55
    env += 0.55 * np.clip((tb - T["packDrop"]) / (T["tear"] - T["packDrop"]), 0, 1) ** 2 * (tb < T["tear"])
    after = tb - T["tear"]
    env *= np.where(after > 0, 0.5 + 0.5 * (1 - np.exp(-np.clip(after, 0, None) / 0.9)), 1.0)
    env += 0.5 * np.clip((tb - T["flipMid"]) / 0.8, 0, 1) * (1 - np.clip((tb - (D - 1.4)) / 1.3, 0, 1)) * 0.6
    env *= 1 - np.clip((tb - (D - 1.3)) / 1.3, 0, 1)
    if not music:  # with a music bed the harmony comes from music.py
        bed = pad_bed(D) * env[:, None]
        bus.add(bed, 0, -17, 0.45)
        bus.add(airy(D) * (np.clip(tb / 1.5, 0, 1) * (1 - np.clip((tb - (D - 1.3)) / 1.3, 0, 1)))[:, None], 0, -38, 0.3)

    # pack drops, riser builds while it glows and shakes
    bus.add(thud(100, 46, 0.14, 0.6, 450) * 1.0, T["packDrop"], -9, 0.2)
    bus.add(thud(150, 70, 0.07, 0.3, 700) * 0.4, T["packDrop"] + 0.13, -17, 0.1)
    bus.add(haas(crackle(0.12, 900, 3000, 9000, 2.0) * 3.0, 6), T["packDrop"] + 0.01, -22, 0.2)
    rd = T["tear"] - 0.03 - (T["packDrop"] + 0.18)
    bus.add(riser(rd), T["packDrop"] + 0.18, -13, 0.28)

    # the tear and the reveal
    bus.add(tear(), T["tear"] - 0.02, -9, 0.22)
    bus.add(impact(), T["tear"], -4, 0.5)
    bus.add(card_whoosh(), T["tear"] + 0.02, -12, 0.3)
    bus.add(landing(), T["land"], -12, 0.2)

    # holographic shine: chime run + sparkle sweep
    bus.add(sparkle_run(0, 7, 0.055, 0.012, 1.4, 1.0), T["shimmer"], -20, 0.7)
    bus.add(sparkle_sweep(0.75), T["shimmer"], -27, 0.5)

    # stage stamp
    bus.add(STAMPS[stage](), T["stamp"], -8.5 if stage == "hot" else -7, 0.3 if stage != "sealed" else 0.25)
    stage_extras(stage, bus, T)
    # soft ticks on every meter step
    for i, tm in enumerate(ev.get("meterSteps", [])):
        bus.add(tick(1500 + 260 * i, 0.5), tm, -22, 0.2)
    # stage texture while the card is held
    hold0 = T["stamp"] + 0.4
    hold1 = T["flipAt"]
    if stage in ("cold", "packed", "sealed"):
        rate = {"cold": 2.4, "packed": 4.0, "sealed": 1.6}[stage]
        tm = hold0 + 0.2
        while tm < hold1 - 0.4:
            f = R.choice([3136.0, 3520.0, 3951.0, 4699.0, 5274.0]) * (1.0 if stage != "cold" else 1.2)
            b = bell(f, 0.7, 0.3, **GLASS) * R.uniform(0.4, 1.0)
            bus.add(pan_mono(b, R.uniform(-0.8, 0.8)), tm, -31, 0.6)
            tm += R.exponential(1.0 / rate) + 0.08

    # left column slides, name
    bus.add(swipe(0.16, -0.7, -0.5, 1800, 5200, 0.4), T["pill"], -28, 0.15)
    bus.add(swipe(0.16, -0.7, -0.5, 1800, 5200, 0.4), T["flag"], -28, 0.15)
    bus.add(swipe(0.16, -0.7, -0.5, 1800, 5200, 0.4), T["badge"], -28, 0.15)
    reveal = ev.get("reveal")
    if not reveal:
        bus.add(whoosh(0.4, 250, 2200, 0.5, 1.4, 0, 0, air=0.1) * 0.5, T["name"] - 0.05, -22, 0.2)
        bus.add(slam_hit(80, 0.5), T["name"] + 0.32, -20, 0.15)

    # FROM -> TO: two slams from the sides, chevron blips between them
    bus.add(whoosh(0.34, 300, 2600, 0.6, 1.5, -0.8, -0.05, air=0.1) * 0.85, T["clubFrom"], -18, 0.25)
    bus.add(slam_hit(92, 0.8), T["clubFrom"] + 0.26, -15, 0.25)
    bus.add(whoosh(0.34, 300, 2600, 0.6, 1.5, 0.8, 0.05, air=0.1) * 0.85, T["clubTo"], -18, 0.25)
    bus.add(slam_hit(105, 0.9), T["clubTo"] + 0.26, -14, 0.25)
    for i in range(3):
        b = np.sin(2 * np.pi * (620 + 160 * i) * tt(N(0.09))) * exp_env(N(0.09), 0.03, 0.002)
        bus.add(pan_mono(b + 0.3 * np.sin(2 * np.pi * (1240 + 320 * i) * tt(N(0.09))) * exp_env(N(0.09), 0.02, 0.002), -0.15 + 0.15 * i), T["arrow"] + 0.09 * i, -27, 0.3)

    if reveal:
        # one-by-one reveal (k9 theme): a clear tick for each stat, a small thud for the price tag, then the finale: the strongest hit of the Reel
        for i, tm in enumerate(reveal.get("statTicks", [])):
            bus.add(tick(2300 + 350 * i, 1.0) * 1.4, tm, -15, 0.2)
            bus.add(pan_mono(bell(1760.0 + 220 * i, 0.5, 0.2, **GLASS), 0.0), tm, -29, 0.4)
        if "money" in reveal:
            bus.add(slam_hit(120, 0.7), reveal["money"], -19, 0.2)
            bus.add(tick(3100, 1.0) * 1.2, reveal["money"] + 0.03, -19, 0.2)
        f = reveal["finale"]
        bus.add(whoosh(0.34, 250, 2600, 0.5, 1.5, 0, 0, air=0.1) * 0.9, f - 0.3, -17, 0.25)
        bus.add(impact(1.0), f, -4, 0.5)
        bus.add(slam_hit(68, 1.0), f + 0.02, -10, 0.3)
        bus.add(sparkle_run(0, 7, 0.05, 0.01, 1.4, 1.0), f + 0.05, -20, 0.7)
        bus.add(sparkle_sweep(0.85), f, -25, 0.5)
    else:
        # stats counting: soft ticks, thinning out like the counter, closed by a small bell
        k = ev.get("tickCount", 18)
        for i in range(1, k + 1):
            q = i / k
            p = 1 - (1 - q) ** (1 / 3.0)
            bus.add(tick(1900 + 900 * q, 0.7 + 0.3 * q) * 1.0, T["stats"] + p * T["statsDur"], -25, 0.15)
        bus.add(pan_mono(bell(1567.98, 1.4, 0.55, **GLASS), 0.1), T["stats"] + T["statsDur"] + 0.02, -24, 0.55)

    # glints (the visual light sweeps): short chime flickers
    for g in ev.get("glints", []):
        bus.add(sparkle_run(0, 4, 0.05, 0.01, 1.0, 0.8) * 1.0, g, -26, 0.6)
        bus.add(sparkle_sweep(0.5), g, -33, 0.4)

    # flip: whoosh up and over, soft landing on the back, closing chime and sparkle
    fl = T["flipEnd"] - T["flipAt"]
    bus.add(whoosh(fl + 0.1, 260, 3000, 0.5, 1.3, -0.5, 0.5, air=0.15) * 1.0, T["flipAt"], -13, 0.35)
    bus.add(landing(), T["flipEnd"] - 0.03, -14, 0.35)
    chord = np.zeros((N(D - T["flipMid"] + 1.0), 2))
    tc = tt(len(chord))
    for f, a in ((146.83, 1.0), (220.0, 0.8), (293.66, 0.8), (369.99, 0.5), (440.0, 0.6), (659.25, 0.3)):
        for c, det in enumerate((0.997, 1.003)):
            chord[:, c] += a * (np.sin(2 * np.pi * f * det * tc) + 0.25 * np.sin(4 * np.pi * f * det * tc))
    chord = filt(chord, "lowpass", 1800)
    cenv = np.clip(tc / 0.9, 0, 1) ** 2 * (1 - np.clip((tc - (D - T["flipMid"] - 1.0)) / 1.3, 0, 1))
    if not music:
        bus.add(chord * cenv[:, None] * 0.07, T["flipMid"], -8, 0.5)
    bus.add(pan_mono(bell(880.0, 3.0, 1.4, **GLASS) + bell(1318.5, 3.0, 1.1, **GLASS) * 0.6, 0.0), T["flipEnd"], -19, 0.8)
    bus.add(sparkle_run(0, 8, 0.07, 0.02, 1.6, 0.8), T["flipEnd"] + 0.02, -23, 0.7)
    bus.add(sparkle_sweep(0.9), T["flipEnd"], -28, 0.6)

    # reverb and master
    mix = bus.dry + reverb(bus.wet, ir) * 0.65
    mix = filt(mix, "highpass", 28, 2)
    mix = mix[: N(D)]
    # gentle glue: soft saturation, then normalise to -1 dBFS peak
    mix = np.tanh(mix * 1.15) / np.tanh(1.15)
    # short fade-in so nothing clicks; the end is a smooth cosine fade-out over ev["fadeOut"] seconds (default 0.05 s, the old hard
    # tail): the bells and the reverb ring out and then fade, never a cut
    a = N(0.01)
    mix[:a] *= np.linspace(0, 1, a)[:, None]
    fo = N(max(0.05, float(ev.get("fadeOut", 0.05))))
    mix[-fo:] *= (0.5 + 0.5 * np.cos(np.linspace(0, np.pi, fo)))[:, None]
    mix *= dbg(-3.0) / np.max(np.abs(mix))
    return mix


def main():
    ev = json.load(open(sys.argv[1]))
    mix = compose(ev)
    wavfile.write(sys.argv[2], SR, (mix * 32767).astype(np.int16))


if __name__ == "__main__":
    main()
