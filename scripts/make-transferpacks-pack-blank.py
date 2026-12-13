"""Writes brand/transferpacks/pack-blank.png: the owner's pack (pack.png) with the printed TP emblem and TRANSFERPACKS wordmark taken off,
so the renderer can lay the buying club's crest big in the middle and the logo small under it (transferCardPack.ts draws both).

The logo sits on plain dark foil with a faint square grid. The logo pixels (brighter than the foil, or saturated: the yellow / cyan arrow
and the gold PACKS) are masked inside the two logo boxes and refilled: the low-frequency foil shade comes from a normalised Gaussian
convolution of the unmasked pixels around them, then the grid lines that cross the mask are drawn back with the same contrast they have
outside it, and a little noise matching the foil grain is added. Run once after changing pack.png:

    python3 scripts/make-transferpacks-pack-blank.py
"""
import os
import numpy as np
from PIL import Image
import cv2

HERE = os.path.dirname(os.path.abspath(__file__))
DIR = os.path.join(HERE, "..", "brand", "transferpacks")
# logo boxes in pack.png pixels (730x1041): emblem, wordmark
BOXES = [(198, 280, 540, 678), (60, 700, 675, 770)]


def main() -> None:
    im = np.array(Image.open(os.path.join(DIR, "pack.png")).convert("RGBA")).astype(np.float32)
    rgb, alpha = im[..., :3], im[..., 3]
    h, w = alpha.shape
    lum = rgb.mean(-1)
    sat = rgb.max(-1) - rgb.min(-1)
    box = np.zeros((h, w), bool)
    for x0, y0, x1, y1 in BOXES:
        box[y0:y1, x0:x1] = True
    mask = box & ((lum > 78) | (sat > 40))
    mask = cv2.dilate(mask.astype(np.uint8), np.ones((9, 9), np.uint8)) > 0
    mask &= box

    # 1. smooth foil shade under the logo: normalised convolution of the unmasked pixels
    keep = (~mask).astype(np.float32)
    # leave grid lines and bright streaks out of the shade estimate
    base_src = cv2.medianBlur(np.clip(rgb, 0, 255).astype(np.uint8), 5).astype(np.float32)
    sig = 14
    num = cv2.GaussianBlur(base_src * keep[..., None], (0, 0), sig)
    den = cv2.GaussianBlur(keep, (0, 0), sig)[..., None]
    shade = num / np.maximum(den, 1e-3)
    # larger fallback where the mask is wide
    num2 = cv2.GaussianBlur(base_src * keep[..., None], (0, 0), 40)
    den2 = cv2.GaussianBlur(keep, (0, 0), 40)[..., None]
    shade2 = num2 / np.maximum(den2, 1e-3)
    wgt = np.clip(den / 0.25, 0, 1)
    fill = shade * wgt + shade2 * (1 - wgt)

    # 2. grid lines: find them on the unmasked foil (peaks of the column / row profile), add their contrast back inside the mask
    detail = rgb - base_src
    out = rgb.copy()
    out[mask] = fill[mask]
    foil = (~box) & (lum < 75) & (sat < 30)

    def peaks(profile: np.ndarray) -> list[int]:
        sm = cv2.GaussianBlur(profile.reshape(-1, 1).astype(np.float32), (1, 0), 6).ravel()
        d = profile - sm
        return [i for i in range(2, len(d) - 2) if d[i] > 2.5 and d[i] == d[i - 2 : i + 3].max()]

    colp = np.where(foil[120:290], lum[120:290], np.nan)
    cols = np.nanmean(colp, 0)
    rowp = np.where(foil[:, 40:210], lum[:, 40:210], np.nan)
    with np.errstate(all="ignore"):
        rows = np.nanmean(rowp, 1)
    vx = [x for x in peaks(np.nan_to_num(cols, nan=np.nanmean(cols))) if 60 < x < w - 60]
    hy = [y for y in peaks(np.nan_to_num(rows, nan=np.nanmean(rows))) if 120 < y < h - 120]
    # the grid is regular: keep the lines that sit on the spacing of the vertical ones
    if len(vx) >= 2 and hy:
        d = [b - a for a, b in zip(hy, hy[1:]) if 0.8 * np.median(np.diff(vx)) < b - a < 1.2 * np.median(np.diff(vx))]
        step = float(np.median(d)) if d else float(np.median(np.diff(vx)))
        hy = [y for y in hy if min(abs((y - hy[0]) - round((y - hy[0]) / step) * step), 99) <= 2.5]
    line_rgb = np.zeros_like(rgb)
    for x in vx:
        for dx, k in ((0, 1.0), (1, 0.6), (-1, 0.35)):
            xx = x + dx
            seg = foil[:, xx]
            if seg.sum() < 20:
                continue
            c = (rgb[seg, xx] - fill[seg, xx]).mean(0)
            line_rgb[:, xx] = np.maximum(line_rgb[:, xx], c * k)
    for y in hy:
        for dy, k in ((0, 1.0), (1, 0.6), (-1, 0.35)):
            yy = y + dy
            seg = foil[yy, :]
            if seg.sum() < 20:
                continue
            c = (rgb[yy, seg] - fill[yy, seg]).mean(0)
            line_rgb[yy, :] = np.maximum(line_rgb[yy, :], c * k)
    out[mask] += np.clip(line_rgb[mask], 0, 40)

    # 3. grain like the foil around it
    rng = np.random.default_rng(7)
    grain = detail[foil].std()
    noise = rng.normal(0, grain * 0.6, (h, w, 1)).astype(np.float32)
    noise = cv2.GaussianBlur(noise, (0, 0), 0.7)[..., None] if noise.ndim == 3 else noise
    out[mask] += np.repeat(noise, 3, axis=2)[mask]

    # soften the seam
    soft = cv2.GaussianBlur(mask.astype(np.float32), (0, 0), 1.5)[..., None]
    out = out * soft + rgb * (1 - soft)
    res = np.dstack([np.clip(out, 0, 255), alpha]).astype(np.uint8)
    Image.fromarray(res, "RGBA").save(os.path.join(DIR, "pack-blank.png"), optimize=True)
    print(f"pack-blank.png: {mask.sum()} px refilled, grid x {vx}, y {hy}")


if __name__ == "__main__":
    main()
