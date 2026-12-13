import assert from "node:assert/strict";
import { test } from "node:test";
import { badgeSvg, clubBadge } from "../src/render/clubBadge.js";
import { BORDER, FACE_FILL_MAX, FACE_SLOT, LAY, facePlacement } from "../src/render/transferCardLayers.js";

const eyeOnCard = (f: { eyeX: number; eyeY: number; h: number; srcW: number }, cutoutW: number, srcTop = 0) => {
  const p = facePlacement(f, cutoutW, srcTop);
  const k = cutoutW / f.srcW;
  return { x: p.left + f.eyeX * k * p.scale + BORDER, y: p.top + (f.eyeY * k - srcTop) * p.scale - 70, faceH: f.h * k * p.scale };
};

test("face slot: a small and a large photo put the eyes on the same spot with the same face size", () => {
  const small = eyeOnCard({ eyeX: 300, eyeY: 260, h: 180, srcW: 900 }, 900);
  const big = eyeOnCard({ eyeX: 420, eyeY: 350, h: 240, srcW: 900 }, 2400, 40);
  for (const e of [small, big]) {
    assert.ok(Math.abs(e.x - FACE_SLOT.eyeX) <= 1 && Math.abs(e.y - FACE_SLOT.eyeY) <= 1, JSON.stringify(e));
    assert.ok(Math.abs(e.faceH - FACE_SLOT.h) <= 1);
  }
});

test("face slot: a tiny face is enlarged at most maxUpscale; the eyes still sit on the line", () => {
  const e = eyeOnCard({ eyeX: 100, eyeY: 80, h: 40, srcW: 300 }, 300);
  assert.ok(e.faceH < FACE_SLOT.h && Math.abs(e.faceH - 40 * FACE_SLOT.maxUpscale) < 1);
  assert.ok(Math.abs(e.y - FACE_SLOT.eyeY) <= 1);
});

test("face slot: a half-length photo reaches the name band as is; a tight head shot is enlarged (a little) to reach it, never faded", () => {
  const half = facePlacement({ eyeX: 450, eyeY: 300, h: 200, srcW: 900 }, 900, 0, 1400);
  assert.equal(half.reaches, true);
  assert.ok(Math.abs(half.scale - FACE_SLOT.h / 200) < 1e-9);
  const tight = facePlacement({ eyeX: 450, eyeY: 300, h: 300, srcW: 900 }, 900, 0, 600);
  assert.equal(tight.reaches, false);
  const bottom = tight.top + 600 * tight.scale - 70;
  assert.ok(bottom >= LAY.band.top - 1, `bottom ${bottom}`);
  assert.ok(tight.scale <= (FACE_SLOT.h / 300) * FACE_FILL_MAX + 1e-9);
});

test("stand-in badge: a roundel with the club code, never a broken shape", () => {
  const svg = badgeSvg(clubBadge("Liverpool"), "t");
  assert.match(svg, /<circle/);
  assert.match(svg, />LIV</);
  assert.match(svg, /#C8102E/);
});
