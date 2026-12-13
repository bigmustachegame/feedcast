"""Background removal for the transfer card (rembg, free and offline once the model is downloaded).

  python cutout.py <in.jpg> <out.png> [model]

model defaults to isnet-general-use (u2net_human_seg is the alternative). Models are cached in $U2NET_HOME (the caller points it
at .cache/rembg, gitignored). The matte is refined so the player sits cleanly on a dark card:
  1. rembg soft mask (post-processed),
  2. a 1 px choke + a light blur, so no halo of the old background survives on the edge,
  3. colour decontamination: edge pixels take the colour of the nearest solid player pixels instead of the old background,
  4. the PNG is cropped to the player.
"""
import sys

import numpy as np
from PIL import Image, ImageFilter
from rembg import new_session, remove
from scipy import ndimage as ndi


def refine(rgb: np.ndarray, matte: np.ndarray) -> np.ndarray:
    a = matte.astype(np.float32) / 255.0
    # choke: a 1 px erosion of the mask core, softened again so the edge stays anti-aliased
    core = ndi.grey_erosion(a, size=(3, 3))
    a = np.clip(0.5 * a + 0.5 * core, 0, 1)
    a = ndi.gaussian_filter(a, 0.8)
    a = np.clip((a - 0.04) / 0.92, 0, 1)
    # decontaminate colours: the solid interior (alpha > 0.95) is spread outwards into the edge band
    solid = (a > 0.95).astype(np.float32)
    w = ndi.gaussian_filter(solid, 6) + 1e-4
    spread = np.stack([ndi.gaussian_filter(rgb[..., c] * solid, 6) / w for c in range(3)], axis=-1)
    edge = ((a > 0.02) & (a < 0.95))[..., None]
    out = np.where(edge, spread, rgb)
    return np.dstack([np.clip(out, 0, 255), a * 255.0]).astype(np.uint8)


def main():
    src, dst = sys.argv[1], sys.argv[2]
    model = sys.argv[3] if len(sys.argv) > 3 else "isnet-general-use"
    img = Image.open(src).convert("RGB")
    session = new_session(model)
    mask = remove(img, session=session, only_mask=True, post_process_mask=True)
    rgba = refine(np.asarray(img, dtype=np.float32), np.asarray(mask))
    out = Image.fromarray(rgba, "RGBA")
    bbox = out.getchannel("A").point(lambda v: 255 if v > 8 else 0).getbbox()
    if bbox:
        out = out.crop(bbox)
    out.save(dst)
    print(f"{dst} {out.width}x{out.height}")


if __name__ == "__main__":
    main()
