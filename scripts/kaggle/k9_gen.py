# k9 portraits on a Kaggle GPU: FLUX.2 klein 4B (Apache-2.0) image edit. Pushed as a PRIVATE script kernel by scripts/tp-faces-kaggle.ts.
# Reads the queue dataset (private, attached as a dataset source): face_<uid>.png (the queued source faces) and job.json
#   {"uids": ["123", ...], "seeds": {"123": 1}, "tries": ["t1"], "steps": 4, "guidance": 1.0, "size": 768}
# Writes /kaggle/working/out/<uid>.<try>.png (the raw 768x768 model output, t1 = SKIN_PHRASE of k9Face.ts, t2 = SKIN_PHRASE_STRONG) and out/report.json.
# The skin check, correction and background key run afterwards in the job (src/transferpacks/k9Face.ts), not here. The source faces are only read from
# /kaggle/input and never copied into /kaggle/working (the kernel output holds nothing but generated illustrations). One model load per run; the weights go to
# /kaggle/temp (not part of the output).
import os, sys, time, json, glob, subprocess

os.environ.setdefault("HF_HOME", "/kaggle/temp/hf")
os.makedirs(os.environ["HF_HOME"], exist_ok=True)
subprocess.run([sys.executable, "-m", "pip", "install", "-q", "-U", "diffusers>=0.37", "transformers>=4.56", "accelerate", "sentencepiece"], check=False)

import torch
from PIL import Image
from diffusers import Flux2KleinPipeline

BASE_PROMPT = "Redraw the person in image 0 as a clean premium football trading-card illustration: bold confident ink outlines, flat cel shading with two tones per colour, smooth skin, keep the exact face shape, eyes, nose, mouth expression, facial hair exactly as in the photo (keep the beard, stubble or moustache if there is one, never add one if there is none), and the exact hairstyle and hair colour. Plain light grey background. No text."
PHRASES = {
    "t1": " Keep the skin tone and the hair colour exactly identical to the photo, do not lighten, tan or add orange or yellow, and do not add or remove facial hair.",
    "t2": " IMPORTANT: skin colour and hair colour must match image 0 exactly, same hue and same brightness, no colour shift at all, natural undertone preserved, no added facial hair.",
}
FACE_BOX = dict(x=36, y=72, w=440, h=440)

jobs = glob.glob("/kaggle/input/**/job.json", recursive=True)
assert jobs, "job.json not found in /kaggle/input"
JOB = json.load(open(jobs[0]))
D = os.path.dirname(jobs[0])
UIDS = [str(u) for u in JOB.get("uids", [])]
TRIES = JOB.get("tries", ["t1"])
SEEDS = JOB.get("seeds", {})
STEPS = int(JOB.get("steps", 4))
GUIDANCE = float(JOB.get("guidance", 1.0))
SIZE = int(JOB.get("size", 768))
OUT = "/kaggle/working/out"
os.makedirs(OUT, exist_ok=True)
print("uids", len(UIDS), "tries", TRIES, "gpus", torch.cuda.device_count(), torch.cuda.get_device_name(0), flush=True)


def face_input(uid):
    f = Image.open(f"{D}/face_{uid}.png").convert("RGBA").resize((FACE_BOX["w"], FACE_BOX["h"]), Image.LANCZOS)
    bg = Image.new("RGBA", (512, 512), (0xD9, 0xD9, 0xD9, 255))
    bg.alpha_composite(f, (FACE_BOX["x"], FACE_BOX["y"]))
    return bg.convert("RGB")


dtype = torch.bfloat16
t0 = time.time()
pipe = None
if torch.cuda.device_count() > 1:
    try:
        pipe = Flux2KleinPipeline.from_pretrained("black-forest-labs/FLUX.2-klein-4B", torch_dtype=dtype, device_map="balanced")
        print("placement balanced", getattr(pipe, "hf_device_map", None), flush=True)
    except Exception as e:
        print("balanced failed:", repr(e)[:300], flush=True)
        pipe = None
if pipe is None:
    pipe = Flux2KleinPipeline.from_pretrained("black-forest-labs/FLUX.2-klein-4B", torch_dtype=dtype)
    pipe.enable_model_cpu_offload()
    print("placement offload", flush=True)
print("load s", round(time.time() - t0, 1), flush=True)

report = {}
for uid in UIDS:
    try:
        img = face_input(uid)
    except Exception as e:
        report[uid] = {"status": "no-input", "error": repr(e)[:200]}
        print(uid, "input failed", repr(e)[:200], flush=True)
        continue
    for t in TRIES:
        outp = f"{OUT}/{uid}.{t}.png"
        if os.path.exists(outp):
            continue
        s = time.time()
        try:
            gen = torch.Generator("cpu").manual_seed(int(SEEDS.get(uid, 0)))
            res = pipe(prompt=BASE_PROMPT + PHRASES[t], image=[img], height=SIZE, width=SIZE, guidance_scale=GUIDANCE, num_inference_steps=STEPS, generator=gen).images[0]
            res.save(outp)
            report[uid] = {"status": "ok", "seconds": round(time.time() - s, 1)}
            print(f"{uid} {t} {time.time() - s:.1f}s", flush=True)
        except Exception as e:
            report[uid] = {"status": "error", "error": repr(e)[:200]}
            print(uid, t, "failed", repr(e)[:200], flush=True)

json.dump(report, open(f"{OUT}/report.json", "w"), indent=1)
ok = sum(1 for r in report.values() if r["status"] == "ok")
print("DONE", ok, "of", len(UIDS), round(time.time() - t0), "s total", flush=True)
if UIDS and not ok:
    sys.exit(1)
