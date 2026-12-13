"""Kokoro TTS helper for the Reel voiceover (https://github.com/thewh1teagle/kokoro-onnx, model Apache-2.0).

Reads one JSON object on stdin and writes one 24 kHz mono WAV per segment:
  {"model": "...onnx", "voices": "...bin", "voice": "af_heart", "speed": 1.0,
   "segments": [{"out": "/path/a.wav", "chunks": [{"text": "Official.", "pause": 0.35}, {"text": "Inter, ", "pause": 0.25}]}]}
Every chunk (one sentence, or one comma phrase of it) is synthesized on its own and the chunks are joined with an explicit
silence of `pause` seconds, so the delivery breathes like a presenter. The silence Kokoro itself leaves at the start and end of a
chunk is trimmed first, which makes the pauses exact. The model is loaded once. Exit code 0 only when every file was written.
"""
import json
import sys

import numpy as np
import soundfile as sf
from kokoro_onnx import Kokoro


def trim(samples, rate, keep=0.03, floor=0.004):
    """Cut leading/trailing near-silence, keeping a few ms so consonants are not clipped."""
    loud = np.flatnonzero(np.abs(samples) > floor)
    if loud.size == 0:
        return samples
    pad = int(rate * keep)
    return samples[max(0, loud[0] - pad) : min(len(samples), loud[-1] + 1 + pad)]


def main():
    req = json.load(sys.stdin)
    voice = req.get("voice", "af_heart")
    speed = float(req.get("speed", 1.0))
    lang = "en-gb" if voice.startswith("b") else "en-us"
    kokoro = Kokoro(req["model"], req["voices"])
    for seg in req["segments"]:
        parts = []
        rate = 24000
        chunks = seg["chunks"]
        for i, chunk in enumerate(chunks):
            samples, rate = kokoro.create(chunk["text"], voice=voice, speed=speed, lang=lang)
            parts.append(trim(samples.astype(np.float32), rate))
            if i < len(chunks) - 1:
                parts.append(np.zeros(int(rate * float(chunk.get("pause", 0.0))), dtype=np.float32))
        if not parts:
            raise SystemExit("empty segment")
        sf.write(seg["out"], np.concatenate(parts), rate, subtype="PCM_16")


if __name__ == "__main__":
    main()
