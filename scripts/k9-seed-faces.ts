// Seeds the public media repo (MEDIA_REPO, folder k9faces/) with the generated k9 portraits from a local folder, in ONE push, so the CI run finds them
// instead of paying Cloudflare for them (the Kaggle batch writes accepted portraits into .cache/k9faces/<uid>.png).
//   npx tsx scripts/k9-seed-faces.ts --dry-run            # list what would be pushed, change nothing
//   npx tsx scripts/k9-seed-faces.ts                       # push (needs MEDIA_REPO and MEDIA_REPO_DEPLOY_KEY or MEDIA_REPO_TOKEN, from .env)
//   npx tsx scripts/k9-seed-faces.ts --dir D:/somewhere    # another folder (default: .cache/k9faces, or TP_K9_CACHE)
// Only `<uid>.png` files that are real PNG images are taken. FM originals (face_<uid>.png, in the private assets repo), fallbacks and everything else are
// never read from here and never uploaded. The push goes through the same media host code as the reels (fetch, add, one commit, lease-protected push).

import { resolve } from "node:path";
import { consoleLogger } from "../src/publish/http.js";
import { createMediaHost, type MediaFile } from "../src/publish/mediaHost.js";
import { k9CacheDir, k9RemotePath, listSeedFaces } from "../src/transferpacks/k9Face.js";

const has = (n: string) => process.argv.includes(n);
const arg = (n: string) => {
  const i = process.argv.indexOf(n);
  return i >= 0 ? process.argv[i + 1] : undefined;
};

async function main(): Promise<number> {
  const dryRun = has("--dry-run");
  const dir = arg("--dir") ? resolve(arg("--dir")!) : k9CacheDir();
  const { ok, refused } = await listSeedFaces(dir);
  consoleLogger.info(`k9 seed: ${dir}: ${ok.length} portrait(s) to seed, ${refused.length} file(s) skipped`);
  for (const r of refused) consoleLogger.warn(`  skipped ${r.file}: ${r.why}`);
  if (!ok.length) return 0;
  const files: MediaFile[] = ok.map((f) => ({ localPath: f.path, remotePath: k9RemotePath(f.uid), contentType: "image/png" }));
  const mb = ok.reduce((n, f) => n + f.bytes, 0) / 1048576;
  consoleLogger.info(`k9 seed: ${files.length} file(s), ${mb.toFixed(1)} MB -> ${dryRun ? "(dry run, nothing is pushed) " : ""}k9faces/`);
  await createMediaHost().upload(files, { dryRun, log: consoleLogger });
  return 0;
}

main().then(
  (c) => process.exit(c),
  (e) => {
    console.error(`seed failed: ${(e as Error).message}`);
    process.exit(1);
  },
);
