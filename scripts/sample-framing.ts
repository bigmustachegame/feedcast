// Framing check for the Reel photo: renders a Reel per photo, measures the face centre and eye line on the rendered frame with an independent
// detector run, and writes debug frames (face centre, eye line, 30-34 % band marked) plus a contact sheet.
//   npx tsx scripts/sample-framing.ts <outDir> <photo.jpg>[::headline] ...      (needs python3 with opencv-python-headless)
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import sharp from "sharp";
import { KOKORO, REPO_ROOT } from "../src/config.js";
import { consoleLogger } from "../src/publish/http.js";
import { loadBrand } from "../src/render/card.js";
import { runFfmpeg } from "../src/render/ffmpeg.js";
import { pickMainFace, type Face } from "../src/render/face.js";
import { renderReel } from "../src/render/reel.js";

const [outArg, ...photos] = process.argv.slice(2);
if (!outArg || !photos.length) throw new Error("usage: sample-framing.ts <outDir> <photo.jpg>[::headline] ...");
const outDir = resolve(outArg);
mkdirSync(outDir, { recursive: true });
const brand = loadBrand();
const model = resolve(REPO_ROOT, "assets/models/face_detection_yunet_2023mar.onnx");
const py = process.env.FACE_PYTHON || KOKORO.python;
const SUMMARY = "The sources say talks are at an early stage, with the fee and the length of the contract still to be settled.";

function measure(framePath: string): { face: Face | null; w: number; h: number } {
  const out = execFileSync(py, [resolve(REPO_ROOT, "src/render/face_detect.py"), model, framePath], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  const j = JSON.parse(out.trim().split("\n").pop()!) as { w: number; h: number; faces: { x: number; y: number; w: number; h: number; score: number; eyes: [number, number][] }[] };
  const faces: Face[] = j.faces.map((f) => ({ x: f.x, y: f.y, w: f.w, h: f.h, score: f.score, eyeX: (f.eyes[0][0] + f.eyes[1][0]) / 2, eyeY: (f.eyes[0][1] + f.eyes[1][1]) / 2 }));
  return { face: pickMainFace(faces, j.w, j.h), w: j.w, h: j.h };
}

const tiles: Buffer[] = [];
const rows: string[] = [];
for (const arg of photos) {
  const [path, headline = "Galatasaray target Rafael Leão return against Feyenoord"] = arg.split("::");
  const name = basename(path).replace(/\.\w+$/, "");
  const dir = resolve(outDir, name);
  const r = await renderReel({ tag: "report", headline, summary: SUMMARY, highlight: undefined, photoPath: resolve(path), brand }, dir, consoleLogger, name);
  const cells: Buffer[] = [];
  for (const t of [1.0, 5.0]) {
    const frame = resolve(dir, `frame-${t}.png`);
    await runFfmpeg(["-ss", String(t), "-i", r.path, "-frames:v", "1", frame], 30_000);
    // measure on the clean frame (the headline sits below the face)
    const m = measure(frame);
    const f = m.face;
    const cxPct = f ? ((f.x + f.w / 2) / m.w) * 100 : NaN;
    const eyePct = f ? (f.eyeY / m.h) * 100 : NaN;
    if (t === 1.0) rows.push(`${name.padEnd(14)} ${f ? `face centre x ${cxPct.toFixed(1)} %  eye line y ${eyePct.toFixed(1)} %  head top ~${Math.round(f.y - 0.45 * f.h)} px  chin ${Math.round(f.y + f.h)} px` : "no face found in the rendered frame (attention crop)"}   render ${(r.renderMs / 1000).toFixed(1)} s`);
    const marks = `<svg xmlns="http://www.w3.org/2000/svg" width="${m.w}" height="${m.h}">
      <rect x="0" y="${0.3 * m.h}" width="${m.w}" height="${0.04 * m.h}" fill="#00ffff" fill-opacity="0.12"/>
      <line x1="${m.w / 2}" y1="0" x2="${m.w / 2}" y2="${m.h}" stroke="#00ffff" stroke-width="3" stroke-dasharray="14 10"/>
      <line x1="0" y1="${0.32 * m.h}" x2="${m.w}" y2="${0.32 * m.h}" stroke="#00ffff" stroke-width="2" stroke-dasharray="14 10"/>
      <line x1="0" y1="250" x2="${m.w}" y2="250" stroke="#ffff00" stroke-width="2" stroke-dasharray="6 8"/>
      ${f ? `<rect x="${f.x}" y="${f.y}" width="${f.w}" height="${f.h}" fill="none" stroke="#ff00ff" stroke-width="4"/>
      <circle cx="${f.x + f.w / 2}" cy="${f.y + f.h / 2}" r="12" fill="#ff00ff"/>
      <line x1="0" y1="${f.eyeY}" x2="${m.w}" y2="${f.eyeY}" stroke="#ff00ff" stroke-width="4"/>` : ""}
    </svg>`;
    const dbg = await sharp(frame).composite([{ input: Buffer.from(marks) }]).jpeg({ quality: 88 }).toBuffer();
    writeFileSync(resolve(outDir, `${name}-debug-${t}.jpg`), dbg);
    cells.push(await sharp(dbg).resize(300, 533).jpeg().toBuffer());
  }
  const tile = await sharp({ create: { width: 612, height: 533, channels: 3, background: "#222" } })
    .composite([{ input: cells[0], left: 0, top: 0 }, { input: cells[1], left: 312, top: 0 }])
    .jpeg()
    .toBuffer();
  tiles.push(tile);
}
// contact sheet: one tile (t=1 s | t=7 s) per photo, three per row
const per = 3;
const sheetRows = Math.ceil(tiles.length / per);
await sharp({ create: { width: per * 624 + 12, height: sheetRows * 545 + 12, channels: 3, background: "#111" } })
  .composite(tiles.map((input, i) => ({ input, left: 12 + (i % per) * 624, top: 12 + Math.floor(i / per) * 545 })))
  .jpeg({ quality: 88 })
  .toFile(resolve(outDir, "contact-sheet.jpg"));
console.log(rows.join("\n"));
writeFileSync(resolve(outDir, "measurements.txt"), rows.join("\n") + "\n");
void readFileSync;
