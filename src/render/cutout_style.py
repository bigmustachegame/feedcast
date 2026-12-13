"""Colour treatment of the player cutout, so every transfer card looks like one designed series whatever kit the photo shows.

  python cutout_style.py <in.png> <out.png> <style> <dark-hex> <light-hex> <stage-hex>

style: duotone | mono | natural | game.  Deterministic filters only (numpy, scipy, OpenCV): no generative model, nothing is painted
or invented, the person and the kit keep their exact shape and likeness. The input is the rembg cutout (RGBA, cropped to the person);
the output has the same geometry (the lower, never visible part of the body is dropped to save time). The stage-colour rim light and the
drop shadow are added afterwards by cutoutLayer (transferCardLayers.ts); the styles here add an inner edge glow in the stage colour.

  duotone  gradient map from the club's dark colour to its light colour, fine halftone dots and film grain
  mono     high-contrast black and white, soft shadows, stage-colour edge glow (premium trading card)
  natural  real colours, local contrast, clarity and a skin-safe saturation lift
  game     video-game card art: edge-preserving smoothing, k-means colour planes in Lab, thin ink lines on strong edges only, specular
           highlights on the face, shirt and hair graded towards the club colours, faint halftone texture
"""
import sys

import cv2
import numpy as np
from scipy import ndimage as ndi

cv2.setRNGSeed(20260213)
cv2.setNumThreads(1)
WORK_W = 1100  # working width in px (the card shows the figure about 1060 px wide)


def hex_rgb(h):
    h = h.lstrip("#")
    return np.array([int(h[i:i + 2], 16) for i in (0, 2, 4)], dtype=np.float32) / 255.0


def lum(rgb):
    return 0.2126 * rgb[..., 0] + 0.7152 * rgb[..., 1] + 0.0722 * rgb[..., 2]


def club_pair(dark, light):
    """(dark, light) club colours made usable for a gradient map: clearly different in lightness, light one bright enough."""
    a, b = hex_rgb(dark), hex_rgb(light)
    if lum(a) > lum(b):
        a, b = b, a
    if lum(b) - lum(a) < 0.22:
        a = a * 0.45
    if lum(b) < 0.55:
        b = b + (1 - b) * (0.55 - lum(b)) / 0.6
    return np.clip(a, 0, 1), np.clip(b, 0, 1)


def gradient_map(l, stops):
    xs = [p for p, _ in stops]
    return np.stack([np.interp(l, xs, [c[i] for _, c in stops]) for i in range(3)], axis=-1).astype(np.float32)


def s_curve(x, amount):
    """Contrast around mid grey, 0 = none."""
    y = 0.5 + (x - 0.5) * (1 + amount)
    return np.clip(y + amount * 0.5 * np.sin(2 * np.pi * (x - 0.5)) * -0.15, 0, 1)


def clahe(l, clip=2.0, tiles=8):
    c = cv2.createCLAHE(clipLimit=clip, tileGridSize=(tiles, tiles))
    return c.apply((np.clip(l, 0, 1) * 255).astype(np.uint8)).astype(np.float32) / 255.0


def skin_mask(rgb):
    """Skin-coloured pixels (YCrCb box test), smoothed. Used to keep the grading off faces and to find the face for highlights."""
    ycc = cv2.cvtColor((rgb * 255).astype(np.uint8), cv2.COLOR_RGB2YCrCb)
    cr, cb = ycc[..., 1].astype(np.int32), ycc[..., 2].astype(np.int32)
    m = ((cr >= 133) & (cr <= 178) & (cb >= 75) & (cb <= 128)).astype(np.float32)
    m = cv2.GaussianBlur(m, (0, 0), 3)
    return np.clip((m - 0.35) / 0.4, 0, 1)


def halftone(shape, period=5.0, angle=0.7854):
    h, w = shape
    y, x = np.mgrid[0:h, 0:w].astype(np.float32)
    u = (x * np.cos(angle) + y * np.sin(angle)) / period
    v = (-x * np.sin(angle) + y * np.cos(angle)) / period
    return 0.5 + 0.25 * (np.cos(2 * np.pi * u) + np.cos(2 * np.pi * v))  # 0..1 dot field


def edge_glow(alpha, rgb, color, strength, width=16.0):
    """Inner glow in the stage colour along the silhouette (soft, screen-blended)."""
    inner = np.clip(alpha - ndi.grey_erosion(alpha, size=(3, 3)), 0, 1)
    dist = ndi.distance_transform_edt(alpha > 0.5)
    g = np.exp(-dist / (width * 0.45)) * (alpha > 0.02)
    g = cv2.GaussianBlur(g.astype(np.float32), (0, 0), 2.0) * strength
    glow = g[..., None] * color[None, None, :]
    return 1 - (1 - rgb) * (1 - np.clip(glow, 0, 1)), inner


def grain(shape, amount, seed):
    rng = np.random.default_rng(seed)
    g = rng.standard_normal(shape).astype(np.float32)
    g = cv2.GaussianBlur(g, (0, 0), 0.7)
    return g * amount


# --- the four looks -----------------------------------------------------------------------------------------------------


def duotone(rgb, alpha, dark, light, stage):
    l = clahe(lum(rgb), 2.2)
    l = np.clip(l * 1.08, 0, 1)
    shadow = dark * 0.16
    hi = light + (1 - light) * 0.5
    out = gradient_map(l, [(0.0, shadow), (0.32, dark * 0.85), (0.62, light * 0.92), (0.88, light), (1.0, hi)])
    dots = halftone(l.shape, 5.0)
    mid = 4 * l * (1 - l)  # halftone only where there are mid tones
    out = out * (1 + 0.07 * (dots - 0.5)[..., None] * mid[..., None] * 2.0)
    out = out + grain(l.shape, 0.018, 11)[..., None]
    out, _ = edge_glow(alpha, out, stage, 0.22)
    return np.clip(out, 0, 1)


def mono(rgb, alpha, dark, light, stage):
    l = lum(rgb)
    l = clahe(l, 2.6, 6)
    l = np.clip((l - 0.04) / 0.92, 0, 1)
    l = np.clip(l, 0, 1) ** 1.12  # soft, slightly lifted shadows keep detail
    l = 0.5 + (l - 0.5) * 1.28
    l = np.clip(0.07 + l * 0.9, 0, 1)
    out = np.repeat(l[..., None], 3, axis=2)
    out = out * np.array([1.0, 1.0, 1.02], dtype=np.float32)  # a hair of cool, so it does not look flat
    out = out + grain(l.shape, 0.012, 12)[..., None]
    out, _ = edge_glow(alpha, np.clip(out, 0, 1), stage, 0.55, 20.0)
    return np.clip(out, 0, 1)


def natural(rgb, alpha, dark, light, stage):
    lab = cv2.cvtColor(rgb, cv2.COLOR_RGB2LAB)
    L = lab[..., 0] / 100.0
    Lc = clahe(L, 1.8, 8)
    L2 = 0.65 * Lc + 0.35 * L  # clarity: local contrast, without the harsh CLAHE look
    # unsharp mask on lightness
    blur = cv2.GaussianBlur(L2, (0, 0), 3.0)
    L2 = np.clip(L2 + 0.55 * (L2 - blur), 0, 1)
    L2 = np.clip(0.5 + (L2 - 0.5) * 1.07, 0, 1)
    lab[..., 0] = L2 * 100.0
    out = np.clip(cv2.cvtColor(lab, cv2.COLOR_LAB2RGB), 0, 1)
    # saturation lift on everything except skin
    hsv = cv2.cvtColor(out, cv2.COLOR_RGB2HSV)
    sk = skin_mask(out)
    hsv[..., 1] = np.clip(hsv[..., 1] * (1 + 0.16 * (1 - sk)), 0, 1)
    out = np.clip(cv2.cvtColor(hsv, cv2.COLOR_HSV2RGB), 0, 1)
    out, _ = edge_glow(alpha, out, stage, 0.18)
    return np.clip(out, 0, 1)


def kmeans_planes(lab, mask, k):
    """k-means over the masked Lab pixels, returns (centres, label map). Deterministic: seeded RNG and fixed initialisation."""
    pts = lab[mask]
    if len(pts) < 200:
        return np.zeros((1, 3), np.float32), np.zeros(lab.shape[:2], np.uint8)
    sample = pts[:: max(1, len(pts) // 50000)].astype(np.float32)
    crit = (cv2.TERM_CRITERIA_EPS + cv2.TERM_CRITERIA_MAX_ITER, 30, 0.5)
    _c, _l, centres = cv2.kmeans(sample, k, None, crit, 3, cv2.KMEANS_PP_CENTERS)
    d = ((lab[..., None, :] - centres[None, None, :, :]) ** 2).sum(-1)
    return centres, d.argmin(-1).astype(np.uint8)


def game(rgb, alpha, dark, light, stage):
    h, w = alpha.shape
    solid = alpha > 0.5
    u8 = (rgb * 255).astype(np.uint8)
    # 1. edge-preserving smoothing; the shirt (busy fabric pattern) gets a much stronger pass than the face
    face_sm = cv2.bilateralFilter(cv2.bilateralFilter(u8, 9, 34, 9), 9, 26, 7)
    shirt_sm = cv2.pyrMeanShiftFiltering(cv2.bilateralFilter(u8, 15, 70, 15), 14, 38)
    smf = face_sm.astype(np.float32) / 255.0
    sk = skin_mask(smf)
    rows = np.where(solid.any(1))[0]
    top = rows.min() if len(rows) else 0
    widths = solid.sum(1)
    base = np.median(widths[int(top + 0.10 * h): int(top + 0.25 * h)]) if h > 40 else 1
    shoulder = next((y for y in range(int(top + 0.2 * h), h) if widths[y] > 1.45 * max(base, 1)), int(h * 0.5))
    yy = np.arange(h)[:, None] * np.ones((1, w))
    # zone A = face, neck and hair (kept detailed); zone B = everything else, the kit (flattened and graded to the club colours)
    skb = (sk > 0.4).astype(np.uint8)
    n0, comp0, st0, _ = cv2.connectedComponentsWithStats(skb, connectivity=8)
    zone_u8 = np.zeros((h, w), np.uint8)
    for i in range(1, n0):
        if st0[i, cv2.CC_STAT_AREA] >= 0.02 * solid.sum():  # face, neck: the convex hull also takes in the bright forehead and nose highlights
            cnts, _h = cv2.findContours((comp0 == i).astype(np.uint8), cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
            for c in cnts:
                cv2.fillConvexPoly(zone_u8, cv2.convexHull(c), 1)
    zone = ndi.binary_dilation(zone_u8 > 0, iterations=4) & solid
    Ls0 = lum(smf)
    hairz = (yy < shoulder) & (~zone) & solid & (Ls0 < 0.38)
    hairz = ndi.binary_dilation(hairz, iterations=2) & solid & (yy < shoulder) & (Ls0 < 0.5)
    cols = np.where(zone[: int(shoulder)].any(0))[0]
    if len(cols):
        xx = np.arange(w)[None, :] * np.ones((h, 1))
        neck = solid & (yy < shoulder + 0.04 * h) & (xx >= cols.min()) & (xx <= cols.max()) & (Ls0 < 0.55)
        zone = zone | ndi.binary_dilation(neck, iterations=2) & solid
    A = zone | hairz
    mA = cv2.GaussianBlur(A.astype(np.float32), (0, 0), 3.0)
    mB = np.clip(1 - mA, 0, 1)
    mix = (face_sm.astype(np.float32) * mA[..., None] + shirt_sm.astype(np.float32) * mB[..., None]) / 255.0
    lab = cv2.cvtColor(mix.astype(np.float32), cv2.COLOR_RGB2LAB)
    L = lab[..., 0] / 100.0
    L = np.clip(0.5 * clahe(L, 2.0, 6) + 0.5 * L, 0, 1)
    L = np.where(mA > 0.5, L - 0.4 * np.clip(L - 0.62, 0, 1), L)  # tame blown highlights on the face
    lab[..., 0] = L * 100.0
    # 2. k-means in Lab: 8 tones for the face and hair zone, 5 for the kit
    cA, lA = kmeans_planes(lab, A & solid, 10)
    cB, lB = kmeans_planes(lab, (~A) & solid, 5)
    inA = (mA > 0.5)
    planes = np.where(inA[..., None], cA[lA], cB[lB])
    lbl = np.where(inA, lA, lB + 10).astype(np.uint8)
    lbl = cv2.medianBlur(lbl, 5)
    lab_q = np.where(inA[..., None], 0.45 * planes + 0.55 * lab, 0.85 * planes + 0.15 * lab)
    lab_q[..., 1:] = lab_q[..., 1:] * (1 + 0.4 * mA[..., None])  # keep the skin warm
    lab_q = cv2.GaussianBlur(lab_q.astype(np.float32), (0, 0), 0.9)
    out = np.clip(cv2.cvtColor(lab_q, cv2.COLOR_LAB2RGB), 0, 1)
    # 3. club colours: the kit is graded through the club's duotone gradient, the hair leans a little towards the dark club colour
    Ls = lum(out)
    gm = gradient_map(np.clip(Ls * 1.12, 0, 1), [(0.0, dark * 0.2), (0.35, dark), (0.72, light), (1.0, light + (1 - light) * 0.55)])
    out = out * (1 - 0.88 * mB[..., None]) + gm * (0.88 * mB[..., None])
    hair = np.clip(mA * (1 - sk) * np.clip((0.3 - Ls) / 0.15, 0, 1) * (yy < shoulder), 0, 1)
    gh = gradient_map(np.clip(Ls * 1.4, 0, 1), [(0.0, dark * 0.12), (0.5, dark * 0.5), (1.0, dark)])
    out = out * (1 - 0.4 * hair[..., None]) + gh * (0.4 * hair[..., None])
    head = mA
    # 4. rendered feel: small specular glints on the brightest skin, a touch more contrast
    face = np.clip(sk * head, 0, 1)
    Lf = cv2.GaussianBlur(lum(out), (0, 0), 2.0)
    thr = np.percentile(Lf[face > 0.5], 96) if (face > 0.5).sum() > 500 else 1.0
    spec = np.clip((Lf - thr) / max(0.03, 1 - thr), 0, 1) * face
    spec = cv2.GaussianBlur(spec.astype(np.float32), (0, 0), 2.5)
    out = 1 - (1 - out) * (1 - np.clip(spec[..., None] * np.array([1.0, 0.97, 0.9]) * 0.32, 0, 1))
    out = np.clip(0.5 + (out - 0.5) * 1.08, 0, 1)
    # 5. ink: only strong plane boundaries, long strokes only (short ones are noise), thin and dark, fewer on skin than on hair and cloth
    cl = planes[..., 0]
    gx = cv2.Sobel(lbl.astype(np.float32), cv2.CV_32F, 1, 0)
    gy = cv2.Sobel(lbl.astype(np.float32), cv2.CV_32F, 0, 1)
    changed = (np.abs(gx) + np.abs(gy)) > 0
    dl = np.abs(cv2.Sobel(cl, cv2.CV_32F, 1, 0)) + np.abs(cv2.Sobel(cl, cv2.CV_32F, 0, 1))
    thr_l = np.where(sk > 0.5, 90.0, 55.0)
    strong = changed & (dl > thr_l) & ndi.binary_erosion(solid, iterations=3)
    n, comp, stats, _ = cv2.connectedComponentsWithStats(strong.astype(np.uint8), connectivity=8)
    keep = np.zeros_like(strong)
    for i in range(1, n):
        if stats[i, cv2.CC_STAT_AREA] >= 160:
            keep |= comp == i
    ink = cv2.GaussianBlur(keep.astype(np.float32), (0, 0), 0.9)
    ink = np.clip(ink * 1.1, 0, 0.8)
    out = out * (1 - ink[..., None]) + np.clip(out * 0.16, 0, 1) * ink[..., None]
    # silhouette line: a thin dark contour just inside the cut
    inner = cv2.GaussianBlur(np.clip(alpha - ndi.grey_erosion(alpha, size=(5, 5)), 0, 1), (0, 0), 0.9)
    out = out * (1 - 0.8 * inner[..., None]) + (out * 0.12) * (0.8 * inner[..., None])
    # 6. texture that matches the card: faint halftone dots and grain, then the stage-colour edge glow
    dots = halftone((h, w), 4.0)
    out = out * (1 + 0.04 * (dots - 0.5)[..., None] * 2.0) + grain((h, w), 0.009, 13)[..., None]
    out, _ = edge_glow(alpha, np.clip(out, 0, 1), stage, 0.2)
    return np.clip(out, 0, 1)


STYLES = {"duotone": duotone, "mono": mono, "natural": natural, "game": game}


def main():
    src, dst, style, dark_hex, light_hex, stage_hex = sys.argv[1:7]
    img = cv2.imread(src, cv2.IMREAD_UNCHANGED)
    if img is None or img.shape[2] != 4:
        raise SystemExit("cutout must be an RGBA PNG")
    rgb = cv2.cvtColor(img[..., :3], cv2.COLOR_BGR2RGB).astype(np.float32) / 255.0
    alpha = img[..., 3].astype(np.float32) / 255.0
    H0, W0 = alpha.shape
    # work at the size the card shows, drop the lower body that is hidden behind the name band anyway
    s = WORK_W / W0
    keep_h = int(H0 * 0.62)
    rgb, alpha = rgb[:keep_h], alpha[:keep_h]
    rgb = cv2.resize(rgb, None, fx=s, fy=s, interpolation=cv2.INTER_AREA)
    alpha = cv2.resize(alpha, None, fx=s, fy=s, interpolation=cv2.INTER_AREA)
    dark, light = club_pair(dark_hex, light_hex)
    stage = hex_rgb(stage_hex)
    out = STYLES[style](rgb, alpha, dark, light, stage)
    a8 = (np.clip(alpha, 0, 1) * 255).astype(np.uint8)
    o8 = (np.clip(out, 0, 1) * 255).astype(np.uint8)
    res = cv2.cvtColor(np.dstack([o8, a8]), cv2.COLOR_RGBA2BGRA)
    cv2.imwrite(dst, res)
    print(f"{dst} {res.shape[1]}x{res.shape[0]} {style}")


if __name__ == "__main__":
    main()
