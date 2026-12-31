// Writes WebP variants that pages serve through <picture>/srcset:
// - every JPEG/PNG under docs/blog/images/ and docs/demos/posters/ gets
//   <name>.webp at full size and <name>-640.webp at 640px wide. Blog pages use
//   them only when both files exist, so run this after adding images for a post.
// - every PNG master in docs/logos/ gets <name>-40.webp and <name>-64.webp
//   (40px and 64px tall), the smaller candidates next to the existing 80px
//   <name>.webp in the homepage logo srcsets.
// - docs/app-icon.png is resized into the site icons the page heads link:
//   favicon-48/96/192/512.png, apple-touch-icon.png (180px on white) and
//   favicon.ico (16, 32 and 48px PNGs). Google only shows a site icon whose
//   size is a multiple of 48px. Bump ICON_VERSION in server/blog.js and the
//   ?v= on the docs/*.html icon links when these change.
// Existing variants are kept unless the source is newer; pass --force to
// rebuild them all.
import {readdir, stat, writeFile} from "node:fs/promises";
import {join, relative, resolve} from "node:path";
import sharp from "sharp";

const root = resolve(import.meta.dirname, "..");
const SMALL_WIDTH = 640;
const PHOTO_WEBP = {quality: 78, effort: 6};
const LOGO_WEBP = {quality: 80, alphaQuality: 90, effort: 6, smartSubsample: true};
const force = process.argv.includes("--force");

const photoTargets = base => [
  {path: `${base}.webp`, full: true},
  {path: `${base}-${SMALL_WIDTH}.webp`, resize: {width: SMALL_WIDTH}},
];
const JOBS = [
  {label: "Blog images", dir: "docs/blog/images", source: /\.(?:jpe?g|png)$/i, targets: photoTargets, webp: PHOTO_WEBP},
  {label: "Demo posters", dir: "docs/demos/posters", source: /\.(?:jpe?g|png)$/i, targets: photoTargets, webp: PHOTO_WEBP},
  {label: "School logos", dir: "docs/logos", source: /\.png$/i, targets: base => [40, 64].map(height => ({path: `${base}-${height}.webp`, resize: {height}})), webp: LOGO_WEBP},
];

async function sources(dir, pattern) {
  const out = [];
  for (const entry of await readdir(dir, {withFileTypes: true})) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...await sources(path, pattern));
    else if (pattern.test(entry.name)) out.push(path);
  }
  return out.sort();
}

async function mtime(path) {
  try { return (await stat(path)).mtimeMs; }
  catch { return null; }
}

for (const job of JOBS) {
  const files = await sources(join(root, job.dir), job.source);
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
    for (const target of job.targets(base)) {
      const existing = await mtime(target.path);
      if (!force && existing !== null && existing >= sourceTime) continue;
      let pipeline = sharp(file);
      if (target.resize) pipeline = pipeline.resize({...target.resize, withoutEnlargement: true});
      const info = await pipeline.webp(job.webp).toFile(target.path);
      written++;
      if (target.full) saved += (await stat(file)).size - info.size;
      console.log(`wrote ${relative(root, target.path)} (${info.width}x${info.height}, ${Math.round(info.size / 1024)} KB)`);
    }
  }
  console.log(written ? `${job.label}: wrote ${written} WebP file(s)${saved ? `, full-size WebP ${Math.round(saved / 1024)} KB smaller than the originals` : ""}.` : `${job.label}: all ${seen.size} image(s) already have WebP variants.`);
}

const ICON_SOURCE = join(root, "docs/app-icon.png");
const ICON_PNG = {palette: true, quality: 95, effort: 10, compressionLevel: 9};
const iconPng = (size, background) => {
  let pipeline = sharp(ICON_SOURCE).resize(size, size, {fit: "contain", background: {r: 0, g: 0, b: 0, alpha: 0}});
  if (background) pipeline = pipeline.flatten({background});
  return pipeline.png(ICON_PNG).toBuffer();
};
// An .ico file is a directory of images; every current browser reads PNG entries.
function ico(images) {
  const header = Buffer.alloc(6 + 16 * images.length);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  let offset = header.length;
  images.forEach(({size, data}, index) => {
    const entry = 6 + 16 * index;
    header.writeUInt8(size >= 256 ? 0 : size, entry);
    header.writeUInt8(size >= 256 ? 0 : size, entry + 1);
    header.writeUInt16LE(1, entry + 4);
    header.writeUInt16LE(32, entry + 6);
    header.writeUInt32LE(data.length, entry + 8);
    header.writeUInt32LE(offset, entry + 12);
    offset += data.length;
  });
  return Buffer.concat([header, ...images.map(image => image.data)]);
}
const ICONS = [
  ...[48, 96, 192, 512].map(size => ({path: `docs/favicon-${size}.png`, build: () => iconPng(size)})),
  {path: "docs/apple-touch-icon.png", build: () => iconPng(180, "#ffffff")},
  {path: "docs/favicon.ico", build: async () => ico(await Promise.all([16, 32, 48].map(async size => ({size, data: await iconPng(size)}))))},
];
const iconTime = await mtime(ICON_SOURCE);
let iconsWritten = 0;
for (const icon of ICONS) {
  const target = join(root, icon.path);
  const existing = await mtime(target);
  if (!force && existing !== null && existing >= iconTime) continue;
  const data = await icon.build();
  await writeFile(target, data);
  iconsWritten++;
  console.log(`wrote ${icon.path} (${Math.round(data.length / 1024)} KB)`);
}
console.log(iconsWritten ? `Site icons: wrote ${iconsWritten} file(s) from docs/app-icon.png.` : `Site icons: all ${ICONS.length} icon(s) are up to date.`);
