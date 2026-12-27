// Writes WebP variants next to every JPEG/PNG under docs/blog/images/:
// <name>.webp at full size and <name>-640.webp at 640px wide. Blog pages serve
// them through <picture> only when both files exist, so run this after adding
// images for a new post. Existing variants are kept unless the source is newer;
// pass --force to rebuild them all.
import {readdir, stat} from "node:fs/promises";
import {join, relative, resolve} from "node:path";
import sharp from "sharp";

const root = resolve(import.meta.dirname, "..");
const imagesDir = join(root, "docs/blog/images");
const QUALITY = 78;
const SMALL_WIDTH = 640;
const force = process.argv.includes("--force");

async function sources(dir) {
  const out = [];
  for (const entry of await readdir(dir, {withFileTypes: true})) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...await sources(path));
    else if (/\.(?:jpe?g|png)$/i.test(entry.name)) out.push(path);
  }
  return out.sort();
}

async function mtime(path) {
  try { return (await stat(path)).mtimeMs; }
  catch { return null; }
}

const files = await sources(imagesDir);
const seen = new Map();
let written = 0;
let saved = 0;
for (const file of files) {
  const base = file.replace(/\.(?:jpe?g|png)$/i, "");
  if (seen.has(base)) {
    console.warn(`skip ${relative(root, file)}: shares its WebP name with ${relative(root, seen.get(base))}`);
    continue;
  }
  seen.set(base, file);
  const sourceTime = await mtime(file);
  const targets = [
    {path: `${base}.webp`, width: null},
    {path: `${base}-${SMALL_WIDTH}.webp`, width: SMALL_WIDTH},
  ];
  for (const target of targets) {
    const existing = await mtime(target.path);
    if (!force && existing !== null && existing >= sourceTime) continue;
    let pipeline = sharp(file);
    if (target.width) pipeline = pipeline.resize({width: target.width, withoutEnlargement: true});
    const info = await pipeline.webp({quality: QUALITY, effort: 6}).toFile(target.path);
    written++;
    if (!target.width) saved += (await stat(file)).size - info.size;
    console.log(`wrote ${relative(root, target.path)} (${info.width}x${info.height}, ${Math.round(info.size / 1024)} KB)`);
  }
}
console.log(written ? `Blog images: wrote ${written} WebP file(s)${saved ? `, full-size WebP ${Math.round(saved / 1024)} KB smaller than the originals` : ""}.` : `Blog images: all ${seen.size} image(s) already have WebP variants.`);
