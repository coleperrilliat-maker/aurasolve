// Blog pages rendered from Markdown files in content/blog/. Adding a post means
// adding one file; the index, article page, RSS feed and sitemap pick it up on
// the next request, with no build step.
import {readFileSync, statSync} from "node:fs";
import {access, readdir, readFile, stat} from "node:fs/promises";
import nodePath from "node:path";
import {fileURLToPath} from "node:url";
import {Marked, Renderer} from "marked";
import {renderFooterGuides, renderGuidesBlock, renderHomeGuides} from "./guides.js";

const docsRoot = nodePath.resolve(fileURLToPath(new URL("../docs/", import.meta.url)));
const defaultContentDir = nodePath.resolve(fileURLToPath(new URL("../content/blog/", import.meta.url)));
const BLOG_TITLE = "AuraSolve Blog";
const BLOG_INDEX_TITLE = "Canvas, Google Forms & MyLab Quiz Help Guides | AuraSolve";
const BLOG_DESCRIPTION = "Guides to AI quiz solver extensions, Canvas quizzes, Google Forms and MyLab: honest comparisons, safety checks and how-tos, updated for 2026.";
const DEFAULT_AUTHOR = "AuraSolve Team";
const DEFAULT_IMAGE = "/blog/images/og-default.png";
const DEFAULT_IMAGE_ALT = "AuraSolve Blog";
export const CHROME_STORE = "https://chromewebstore.google.com/detail/aurasolve/fmmkeamfcjpnmjcbgmmofejajeeogncm";
export const ALTERNATE_NAMES = ["Aura Solve", "AuraSolve AI", "aurasolve"];
const STYLE_VERSION = "81";
const BLOG_STYLE_VERSION = "10";
const INSTALL_BAR_VERSION = "1";
const ANALYTICS_VERSION = "7";
const MOBILE_CTA_VERSION = "1";
const ICON_VERSION = "4";
// docs/*.html heads repeat these lines; tests/site-icons.test.js keeps them in step.
export const ICON_LINKS = [
  '<link rel="icon" href="/favicon.ico" sizes="any">',
  `<link rel="icon" type="image/png" sizes="48x48" href="/favicon-48.png?v=${ICON_VERSION}">`,
  `<link rel="icon" type="image/png" sizes="96x96" href="/favicon-96.png?v=${ICON_VERSION}">`,
  `<link rel="icon" type="image/png" sizes="192x192" href="/favicon-192.png?v=${ICON_VERSION}">`,
  `<link rel="apple-touch-icon" href="/apple-touch-icon.png?v=${ICON_VERSION}">`,
  '<link rel="manifest" href="/site.webmanifest">',
];
const WORDS_PER_MINUTE = 220;
const TOC_MIN_HEADINGS = 4;
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const FIELDS = new Set(["title", "seoTitle", "description", "date", "updated", "author", "cover", "coverAlt", "tags", "draft", "sample", "canonical", "faq"]);
const SCHEMA_SUFFIX = ".schema.json";
// Emitted by renderPost for every post, so a sidecar can't add a second copy.
const TEMPLATE_SCHEMA = new Set(["BlogPosting", "Article", "NewsArticle", "BreadcrumbList", "FAQPage"]);

export function siteUrl() {
  return (process.env.SITE_URL || "https://aurasolve.io").replace(/\/$/, "");
}
function contentDir() {
  return process.env.BLOG_CONTENT_DIR ? nodePath.resolve(process.env.BLOG_CONTENT_DIR) : defaultContentDir;
}
// Local preview only: shows drafts and future-dated posts.
function previewDrafts() {
  return process.env.BLOG_DRAFTS === "1";
}
function today() {
  return new Date().toISOString().slice(0, 10);
}

export function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, ch => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"})[ch]);
}
function absolute(path) {
  return /^https?:\/\//.test(path) ? path : siteUrl() + path;
}
export function slugify(value) {
  return String(value).toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}
function validDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}
export function formatDate(value) {
  return new Date(`${value}T00:00:00Z`).toLocaleDateString("en-US", {year: "numeric", month: "long", day: "numeric", timeZone: "UTC"});
}

// Reads the small YAML subset the post template uses: `key: value`, quoted
// strings, true/false, and lists as `[a, b]` or as `- item` lines.
export function parseFrontmatter(source) {
  const match = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)([\s\S]*)$/.exec(source);
  if (!match) throw new Error("must start with a frontmatter block between --- lines");
  const data = {};
  let listKey = null;
  for (const line of match[1].split(/\r?\n/)) {
    if (!line.trim() || line.trim().startsWith("#")) continue;
    const item = /^\s*-\s+(.*)$/.exec(line);
    if (item) {
      if (!listKey) throw new Error(`list item "${line.trim()}" has no key above it`);
      data[listKey].push(scalar(item[1]));
      continue;
    }
    const pair = /^([A-Za-z][\w-]*):(?:\s+(.*))?$/.exec(line.trimEnd());
    if (!pair) throw new Error(`can't read frontmatter line "${line.trim()}"`);
    const [, key, raw = ""] = pair;
    const value = raw.trim();
    if (!value) {
      data[key] = [];
      listKey = key;
      continue;
    }
    listKey = null;
    data[key] = value.startsWith("[") && value.endsWith("]")
      ? value.slice(1, -1).split(",").map(scalar).filter(entry => entry !== "")
      : scalar(value);
  }
  return {data, body: match[2]};
}
function scalar(raw) {
  const value = raw.trim();
  if (/^"(.*)"$/.test(value)) return value.slice(1, -1).replace(/\\"/g, '"');
  if (/^'(.*)'$/.test(value)) return value.slice(1, -1).replace(/''/g, "'");
  if (value === "true") return true;
  if (value === "false") return false;
  return value;
}

// Pixel size of a PNG, JPEG or WebP, read from its header, or null.
export function imageSize(buffer) {
  try {
    if (buffer.length > 24 && buffer.readUInt32BE(0) === 0x89504e47) return {width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20)};
    if (buffer.length > 30 && buffer.toString("ascii", 0, 4) === "RIFF" && buffer.toString("ascii", 8, 12) === "WEBP") {
      const chunk = buffer.toString("ascii", 12, 16);
      if (chunk === "VP8 ") return {width: buffer.readUInt16LE(26) & 0x3fff, height: buffer.readUInt16LE(28) & 0x3fff};
      if (chunk === "VP8L") {
        const bits = buffer.readUInt32LE(21);
        return {width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1};
      }
      if (chunk === "VP8X") return {width: 1 + buffer.readUIntLE(24, 3), height: 1 + buffer.readUIntLE(27, 3)};
      return null;
    }
    if (buffer[0] === 0xff && buffer[1] === 0xd8) {
      let offset = 2;
      while (offset + 9 < buffer.length) {
        if (buffer[offset] !== 0xff) { offset++; continue; }
        const marker = buffer[offset + 1];
        if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { offset += 2; continue; }
        if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
          return {width: buffer.readUInt16BE(offset + 7), height: buffer.readUInt16BE(offset + 5)};
        }
        offset += 2 + buffer.readUInt16BE(offset + 2);
      }
    }
  } catch {}
  return null;
}
const sizeCache = new Map();
// Size of an image stored under docs/, so pages can reserve its space before it loads.
export function localImageSize(src) {
  const path = String(src || "").split(/[?#]/)[0];
  if (!path.startsWith("/") || path.startsWith("//") || path.includes("..")) return null;
  const file = nodePath.join(docsRoot, path);
  if (!file.startsWith(docsRoot + nodePath.sep)) return null;
  try {
    const {mtimeMs} = statSync(file);
    const cached = sizeCache.get(file);
    if (cached?.mtimeMs === mtimeMs) return cached.size;
    const size = imageSize(readFileSync(file));
    sizeCache.set(file, {mtimeMs, size});
    return size;
  } catch {
    return null;
  }
}
export function sizeAttrs(src) {
  const size = localImageSize(src);
  return size?.width && size?.height ? ` width="${size.width}" height="${size.height}"` : "";
}

// "<name>-640.webp 640w, <name>.webp 1280w" for a blog JPEG/PNG whose variants
// from `npm run images` are on disk, or "" so the page keeps the plain <img>.
export function webpSrcset(src) {
  const match = /^(\/blog\/images\/[\w./-]+)\.(?:jpe?g|png)$/i.exec(String(src || ""));
  if (!match || match[1].includes("..")) return "";
  const variants = [`${match[1]}-640.webp`, `${match[1]}.webp`].map(path => ({path, size: localImageSize(path)}));
  if (variants.some(variant => !variant.size?.width)) return "";
  const widths = new Set();
  return variants.filter(variant => !widths.has(variant.size.width) && widths.add(variant.size.width))
    .map(variant => `${variant.path} ${variant.size.width}w`).join(", ");
}
// Wraps an <img> for `src` in <picture> with its WebP variants, when they exist.
export function pictureHtml(src, img, sizes) {
  const srcset = webpSrcset(src);
  return srcset ? `<picture><source type="image/webp" srcset="${escapeHtml(srcset)}" sizes="${escapeHtml(sizes)}">${img}</picture>` : img;
}
const PROSE_SIZES = "(max-width: 800px) 100vw, 760px";
const COVER_SIZES = "(max-width: 720px) 100vw, 760px";
const CARD_SIZES = "(max-width: 720px) 100vw, 420px";
const FEATURED_SIZES = "(max-width: 960px) 100vw, 640px";

export function renderMarkdown(body) {
  const ids = new Map();
  let lastHeading = "";
  const marked = new Marked({gfm: true});
  marked.use({
    renderer: {
      heading({tokens, depth}) {
        const html = this.parser.parseInline(tokens);
        lastHeading = plainText(html);
        const base = slugify(lastHeading) || "section";
        const count = ids.get(base) || 0;
        ids.set(base, count + 1);
        const id = count ? `${base}-${count}` : base;
        return `<h${depth} id="${id}">${html}</h${depth}>\n`;
      },
      image({href, title, text}) {
        const titleAttr = title ? ` title="${escapeHtml(title)}"` : "";
        return pictureHtml(href, `<img src="${escapeHtml(href)}" alt="${escapeHtml(text)}"${titleAttr}${sizeAttrs(href)} loading="lazy" decoding="async">`, PROSE_SIZES);
      },
      link({href, title, tokens}) {
        const text = this.parser.parseInline(tokens);
        const titleAttr = title ? ` title="${escapeHtml(title)}"` : "";
        const external = /^https?:\/\//.test(href) && !href.startsWith(siteUrl());
        return `<a href="${escapeHtml(href)}"${titleAttr}${external ? ' rel="noopener"' : ""}>${text}</a>`;
      },
      table(token) {
        const html = Renderer.prototype.table.call(this, token);
        return `<div class="table-wrap" role="region" aria-label="${escapeHtml(lastHeading || "Table")}" tabindex="0">\n${html}</div>\n`;
      },
    },
  });
  return marked.parse(body);
}

// Collects the article's <h2>s for the "On this page" list. Existing ids are kept
// as-is (readers and other pages link to them); a heading without one gets a
// slug id that does not collide with any id already in the article.
export function collectHeadings(html) {
  const used = new Set([...html.matchAll(/\sid="([^"]*)"/g)].map(match => match[1]));
  const headings = [];
  const out = html.replace(/<h2(\s[^>]*)?>([\s\S]*?)<\/h2>/g, (whole, attrs = "", inner) => {
    const text = plainText(inner);
    let id = (attrs.match(/\sid="([^"]*)"/) || [])[1];
    if (!id) {
      const base = slugify(text) || "section";
      id = base;
      for (let n = 1; used.has(id); n++) id = `${base}-${n}`;
      used.add(id);
      whole = `<h2 id="${id}"${attrs}>${inner}</h2>`;
    }
    headings.push({id, text});
    return whole;
  });
  return {html: out, headings};
}

export function renderToc(headings) {
  if (headings.length < TOC_MIN_HEADINGS) return "";
  return `<nav class="post-toc" aria-label="On this page">
<details open>
<summary>On this page</summary>
<ol>
${headings.map(heading => `<li><a href="#${escapeHtml(heading.id)}">${escapeHtml(heading.text)}</a></li>`).join("\n")}
</ol>
</details>
</nav>
`;
}

// The list goes right before the first <h2>, so the intro paragraphs stay on top.
export function withToc(html, headings) {
  const toc = renderToc(headings);
  if (!toc) return html;
  const at = html.indexOf("<h2");
  return at < 0 ? html : html.slice(0, at) + toc + html.slice(at);
}

export function renderInlineCta() {
  return `<aside class="inline-cta" aria-label="Get AuraSolve">
<div class="inline-cta-copy">
<p class="inline-cta-title">Get unstuck on tonight’s homework</p>
<p>AuraSolve fills supported answers right on the page and shows the steps. Start free, no card required.</p>
</div>
<a class="btn btn-primary" href="${CHROME_STORE}" target="_blank" rel="noopener" data-link-location="inline_cta">${CHROME_ICON}Add to Chrome</a>
</aside>
`;
}

// One install card mid-article: before the second top-level <h2> (the first
// when there is only one), never inside the TOC, <details>, tables or quotes.
// `pick` chooses among the top-level <h2> offsets; undefined means no card.
export function withInlineCta(html, pick = spots => spots[1] ?? spots[0]) {
  const spots = [];
  let depth = 0;
  for (const match of html.matchAll(/<(\/?)(details|nav|aside|blockquote|table|figure)\b[^>]*>|<h2[\s>]/gi)) {
    if (match[2]) depth = Math.max(0, depth + (match[1] ? -1 : 1));
    else if (!depth) spots.push(match.index);
  }
  const at = pick(spots);
  return at === undefined ? html : html.slice(0, at) + renderInlineCta() + html.slice(at);
}

export function plainText(html) {
  return html.replace(/<\/?(?:p|li|ul|ol|h\d|blockquote|table|tr|td|th|pre|br|hr|div)\b[^>]*>/gi, " ").replace(/<[^>]+>/g, "")
    .replace(/&(?:#(\d+)|#x([\da-f]+)|(amp|lt|gt|quot|apos|nbsp));/gi, (_, dec, hex, name) => dec ? String.fromCodePoint(Number(dec)) : hex ? String.fromCodePoint(parseInt(hex, 16)) : {amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " "}[name.toLowerCase()])
    .replace(/\s+/g, " ").trim();
}

// FAQ structured data is read from the visible article, so it always matches
// what readers see: each `###` heading under the `##` section whose anchor is
// `anchor` is a question, and the text below it, up to the next heading, is the answer.
export function extractFaq(body, anchor) {
  const marked = new Marked({gfm: true});
  const tokens = marked.lexer(body);
  const headingText = token => plainText(marked.parseInline(token.text));
  const start = tokens.findIndex(token => token.type === "heading" && token.depth === 2 && slugify(headingText(token)) === anchor);
  if (start < 0) return null;
  const faq = [];
  for (let i = start + 1; i < tokens.length; i++) {
    const token = tokens[i];
    if (token.type !== "heading") continue;
    if (token.depth <= 2) break;
    if (token.depth !== 3) continue;
    const answer = [];
    for (let j = i + 1; j < tokens.length && tokens[j].type !== "heading"; j++) answer.push(tokens[j]);
    answer.links = tokens.links;
    faq.push({question: headingText(token), answer: plainText(marked.parser(answer))});
  }
  return faq.length && faq.every(entry => entry.question && entry.answer) ? faq : null;
}

function countWords(markdown) {
  return markdown.replace(/<[^>]+>/g, " ").replace(/[#>*_`[\]()!|-]/g, " ").split(/\s+/).filter(Boolean).length;
}

// Extra JSON-LD for one post, read from content/blog/<slug>.schema.json: a node,
// a list of nodes, or {"@graph": [...]}. Types the page already emits are rejected.
export function parseSchema(source, fileName = "schema.json") {
  let parsed;
  try { parsed = JSON.parse(source); }
  catch (error) { throw new Error(`${fileName}: ${error.message}`); }
  const nodes = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.["@graph"]) ? parsed["@graph"] : [parsed];
  const errors = [];
  for (const node of nodes) {
    const type = node?.["@type"];
    if (!node || typeof node !== "object" || Array.isArray(node) || typeof type !== "string" || !type) errors.push('every node needs an "@type"');
    else if (TEMPLATE_SCHEMA.has(type)) errors.push(`"${type}" is already on every post page; remove it`);
  }
  if (!nodes.length) errors.push("no nodes");
  if (errors.length) throw new Error(`${fileName}: ${[...new Set(errors)].join("; ")}`);
  return nodes.map(({"@context": _, ...node}) => ({"@context": "https://schema.org", ...node}));
}

export function buildPost(fileName, source, schemaSource = null) {
  const slug = fileName.replace(/\.md$/, "");
  const {data, body} = parseFrontmatter(source);
  const errors = [];
  if (!SLUG.test(slug)) errors.push("file name must be lowercase words joined by hyphens, like study-tips.md");
  for (const key of Object.keys(data)) if (!FIELDS.has(key)) errors.push(`unknown field "${key}"`);
  for (const key of ["title", "description", "date"]) if (typeof data[key] !== "string" || !data[key].trim()) errors.push(`"${key}" is required`);
  if (typeof data.date === "string" && data.date && !validDate(data.date)) errors.push('"date" must be a real date written YYYY-MM-DD');
  if (data.updated !== undefined && !validDate(data.updated)) errors.push('"updated" must be a real date written YYYY-MM-DD');
  if (data.author !== undefined && (typeof data.author !== "string" || !data.author.trim())) errors.push('"author" must be text');
  if (data.cover !== undefined && (typeof data.cover !== "string" || !/^\/[\w./-]+\.(?:png|jpe?g|webp)$/i.test(data.cover) || data.cover.includes(".."))) errors.push('"cover" must be a site path like /blog/images/study-tips/cover.png (PNG, JPG or WebP)');
  if (data.cover !== undefined && (typeof data.coverAlt !== "string" || !data.coverAlt.trim())) errors.push('"coverAlt" is required when "cover" is set');
  if (data.tags !== undefined && (!Array.isArray(data.tags) || data.tags.some(tag => typeof tag !== "string" || !slugify(tag)))) errors.push('"tags" must be a list of words, like [study tips, math]');
  for (const key of ["draft", "sample"]) if (data[key] !== undefined && typeof data[key] !== "boolean") errors.push(`"${key}" must be true or false`);
  if (data.canonical !== undefined && (typeof data.canonical !== "string" || !/^https:\/\/\S+$/.test(data.canonical))) errors.push('"canonical" must be a full https:// URL');
  if (data.seoTitle !== undefined && (typeof data.seoTitle !== "string" || !data.seoTitle.trim())) errors.push('"seoTitle" must be text');
  if (!body.trim()) errors.push("the post has no body text");
  let faq = null;
  if (data.faq !== undefined) {
    if (typeof data.faq !== "string" || !SLUG.test(data.faq)) errors.push('"faq" must be the anchor of the FAQ section, like frequently-asked-questions');
    else if (!(faq = extractFaq(body, data.faq))) errors.push(`"faq": no "## " heading with the anchor #${data.faq} followed by "### " questions with answers`);
  }
  if (errors.length) throw new Error(`${fileName}: ${errors.join("; ")}`);
  const tags = [...new Map((data.tags || []).map(tag => [slugify(tag), {name: tag, slug: slugify(tag)}])).values()];
  const {html, headings} = collectHeadings(renderMarkdown(body));
  return {
    slug,
    url: `/blog/${slug}`,
    title: data.title.trim(),
    seoTitle: data.seoTitle?.trim() || null,
    description: data.description.trim(),
    date: data.date,
    updated: data.updated && data.updated > data.date ? data.updated : null,
    author: data.author?.trim() || DEFAULT_AUTHOR,
    cover: data.cover || null,
    coverAlt: data.coverAlt?.trim() || "",
    tags,
    draft: data.draft === true,
    sample: data.sample === true,
    canonical: data.canonical || null,
    faq,
    readingMinutes: Math.max(1, Math.round(countWords(body) / WORDS_PER_MINUTE)),
    html,
    headings,
    images: [...new Set([...html.matchAll(/<img src="(\/[^"/][^"]*)"/g)].map(match => plainText(match[1])))],
    schema: schemaSource === null ? [] : parseSchema(schemaSource, `${slug}${SCHEMA_SUFFIX}`),
  };
}

let cache = {key: "", result: null};
// Every post in the content folder, newest first, plus any files that failed
// validation. Re-reads only when a file in the folder changes.
export async function loadAllPosts(dir = contentDir()) {
  let files = [];
  try {
    files = (await readdir(dir)).filter(name => (name.endsWith(".md") || name.endsWith(SCHEMA_SUFFIX)) && !name.startsWith("_")).sort();
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  const stats = await Promise.all(files.map(name => stat(nodePath.join(dir, name))));
  const key = `${dir}|${files.map((name, i) => `${name}:${stats[i].mtimeMs}:${stats[i].size}`).join(",")}`;
  if (cache.key === key) return cache.result;
  const names = files.filter(name => name.endsWith(".md"));
  const schemaFiles = new Set(files.filter(name => name.endsWith(SCHEMA_SUFFIX)));
  const posts = [];
  const errors = [];
  for (const name of schemaFiles) {
    if (!names.includes(name.slice(0, -SCHEMA_SUFFIX.length) + ".md")) errors.push(`${name}: no post named ${name.slice(0, -SCHEMA_SUFFIX.length)}.md`);
  }
  for (const name of names) {
    try {
      const schemaName = name.replace(/\.md$/, SCHEMA_SUFFIX);
      const schemaSource = schemaFiles.has(schemaName) ? await readFile(nodePath.join(dir, schemaName), "utf8") : null;
      const post = buildPost(name, await readFile(nodePath.join(dir, name), "utf8"), schemaSource);
      if (post.cover) {
        try { await access(nodePath.join(docsRoot, post.cover)); }
        catch { throw new Error(`${name}: cover image ${post.cover} was not found in docs/`); }
      }
      posts.push(post);
    } catch (error) {
      errors.push(error.message.startsWith(name) ? error.message : `${name}: ${error.message}`);
    }
  }
  posts.sort((a, b) => b.date.localeCompare(a.date) || a.title.localeCompare(b.title));
  if (errors.length) console.error(`Blog: skipped ${errors.length} post(s) that need fixing. ${errors.join(" | ")}`);
  cache = {key, result: {posts, errors}};
  return cache.result;
}

// Posts readers can open: no drafts, nothing dated in the future.
export async function visiblePosts() {
  const {posts} = await loadAllPosts();
  if (previewDrafts()) return posts;
  const now = today();
  return posts.filter(post => !post.draft && post.date <= now);
}
// Posts search engines should index: visible, not samples, not cross-posts.
function indexable(post) {
  return !post.draft && !post.sample && !post.canonical;
}

const GENERIC_TERMS = new Set(["aurasolve", "ai", "vs", "extension", "extensions", "chrome", "free", "best", "quiz", "homework", "solver", "helper", "answer", "answers", "how", "to", "for", "with", "and", "the", "in", "on", "of", "can", "are", "a", "an", "that", "screen", "questions", "is", "it", "or", "there", "what", "which", "does", "do", "you", "your", "have", "each", "use", "not"]);

function topicTerms(post) {
  return new Set(`${post.slug} ${post.title}`.toLowerCase().match(/[a-z0-9]+/g)?.filter(term => !GENERIC_TERMS.has(term) && !/^\d+$/.test(term)) ?? []);
}

// Ties rotate from the post's own position instead of falling to the newest posts, so
// "Keep reading" links spread across the whole library. Deterministic: same input, same HTML.
export function relatedPosts(post, posts, limit = 3) {
  const ordered = [...posts].sort((a, b) => b.date.localeCompare(a.date) || a.slug.localeCompare(b.slug));
  const n = ordered.length;
  const self = ordered.findIndex(other => other.slug === post.slug);
  const tags = new Set(post.tags.map(tag => tag.slug));
  const terms = topicTerms(post);
  return ordered
    .map((other, index) => ({
      other,
      shared: other.tags.filter(tag => tags.has(tag.slug)).length,
      overlap: [...topicTerms(other)].filter(term => terms.has(term)).length,
      offset: self < 0 ? index : (index - self + n) % n,
    }))
    .filter(entry => entry.other.slug !== post.slug)
    .sort((a, b) => b.shared - a.shared || b.overlap - a.overlap || a.offset - b.offset)
    .slice(0, limit)
    .map(entry => entry.other);
}

export function organization() {
  return {"@type": "Organization", name: "AuraSolve", alternateName: ALTERNATE_NAMES, url: `${siteUrl()}/`, logo: {"@type": "ImageObject", url: `${siteUrl()}/app-icon.png`}, sameAs: [CHROME_STORE]};
}
export function website() {
  return {"@type": "WebSite", name: "AuraSolve", alternateName: ALTERNATE_NAMES, url: `${siteUrl()}/`};
}

export function jsonLd(value) {
  return `<script type="application/ld+json">${JSON.stringify(value).replace(/</g, "\\u003c")}</script>`;
}

export const ARROW = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14m0 0-5-5m5 5-5 5"/></svg>';
export const CHROME_ICON = '<svg class="icon-fill" viewBox="0 0 24 24" aria-hidden="true"><path d="M20.5 11H19V7a2 2 0 0 0-2-2h-4V3.5a2.5 2.5 0 0 0-5 0V5H4a2 2 0 0 0-2 2v3.8h1.5a2.7 2.7 0 1 1 0 5.4H2V20a2 2 0 0 0 2 2h3.8v-1.5a2.7 2.7 0 1 1 5.4 0V22H17a2 2 0 0 0 2-2v-4h1.5a2.5 2.5 0 0 0 0-5z"/></svg>';

function imageSizeMeta(image, meta) {
  if (/property="og:image:(?:width|height)"/.test(meta)) return "";
  const size = localImageSize(image);
  return size?.width && size?.height ? `  <meta property="og:image:width" content="${size.width}">\n  <meta property="og:image:height" content="${size.height}">\n` : "";
}

export function layout({title, socialTitle = title, description, canonical, robots = "index,follow", type = "website", image = DEFAULT_IMAGE, imageAlt = DEFAULT_IMAGE_ALT, meta = "", structured = [], current = "blog", preloadImage = "", preloadSizes = "", scripts = "", path = null, body}) {
  const preloadSrcset = preloadImage && preloadSizes ? webpSrcset(preloadImage) : "";
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(title)}</title>
  <meta name="description" content="${escapeHtml(description)}">
  <meta name="robots" content="${robots}">
  <meta name="theme-color" content="#ffffff">
  <link rel="canonical" href="${escapeHtml(canonical)}">
  <link rel="alternate" type="application/rss+xml" title="${BLOG_TITLE}" href="${siteUrl()}/blog/feed.xml">
  <meta property="og:site_name" content="AuraSolve">
  <meta property="og:locale" content="en_US">
  <meta property="og:type" content="${type}">
  <meta property="og:title" content="${escapeHtml(socialTitle)}">
  <meta property="og:description" content="${escapeHtml(description)}">
  <meta property="og:url" content="${escapeHtml(canonical)}">
  <meta property="og:image" content="${escapeHtml(absolute(image))}">
  <meta property="og:image:alt" content="${escapeHtml(imageAlt)}">
${imageSizeMeta(image, meta)}${meta}  <meta name="twitter:card" content="summary_large_image">
  <meta name="twitter:title" content="${escapeHtml(socialTitle)}">
  <meta name="twitter:description" content="${escapeHtml(description)}">
  <meta name="twitter:image" content="${escapeHtml(absolute(image))}">
  <meta name="twitter:image:alt" content="${escapeHtml(imageAlt)}">
${ICON_LINKS.map(link => `  ${link}\n`).join("")}  <link rel="preload" href="/fonts/inter-v21-latin-wght.woff2" as="font" type="font/woff2" crossorigin>
  <link rel="stylesheet" href="/style.css?v=${STYLE_VERSION}">
  <link rel="stylesheet" href="/blog.css?v=${BLOG_STYLE_VERSION}">
${preloadImage ? `  <link rel="preload" as="image" href="${escapeHtml(preloadImage)}"${preloadSrcset ? ` imagesrcset="${escapeHtml(preloadSrcset)}" imagesizes="${escapeHtml(preloadSizes)}" type="image/webp"` : ""} fetchpriority="high">\n` : ""}  ${structured.map(jsonLd).join("\n  ")}
</head>
<body class="blog-body">
  <header class="topbar">
    <div class="topbar-left">
      <a class="brand" href="/" aria-label="AuraSolve home">
        <img src="/icon.png?v=3" alt="" width="28" height="28">
        <span>AuraSolve</span>
      </a>
      <a class="nav-extension" href="${CHROME_STORE}" target="_blank" rel="noopener">Extension</a>
    </div>
    <nav class="nav-center" aria-label="Sections">
      <a href="/#how">How it works</a>
      <a href="/#features">Features</a>
      <a href="/#pricing">Pricing</a>
      <a href="/tools"${current === "tools" ? ' aria-current="page"' : ""}>Tools</a>
      <a href="/blog"${current === "blog" ? ' aria-current="page"' : ""}>Blog</a>
      <a href="/#faq">FAQ</a>
    </nav>
    <div class="topbar-actions">
      <button class="nav-signin" id="nav-account" type="button" hidden>Sign in</button>
      <a class="btn btn-primary btn-sm" href="/start" data-start>Get started</a>
    </div>
  </header>

${body}

  <footer class="footer">
${renderFooterGuides(path)}
    <div class="footer-left">
      <span class="brand brand-sm"><img src="/icon.png?v=3" alt="" width="20" height="20">AuraSolve</span>
      <span>Chrome extension for quizzes and homework.</span>
    </div>
    <nav class="footer-links" aria-label="Footer">
      <a href="/#how">How it works</a>
      <a href="/install">Install AuraSolve</a>
      <a href="/tools">Tools</a>
      <a href="/compare">Compare</a>
      <a href="/blog">Blog</a>
      <a href="/#faq">FAQ</a>
      <a href="/terms">Terms</a>
      <a href="/privacy">Privacy</a>
    </nav>
    <span>AuraSolve, also searched as Aura Solve. © 2026 aurasolve.io</span>
  </footer>

  <aside class="install-bar" id="install-bar" aria-label="Add AuraSolve to Chrome" aria-hidden="true">
    <div class="install-bar-inner">
      <img src="/icon.png?v=3" alt="" width="28" height="28">
      <p class="install-bar-copy"><strong>AuraSolve</strong><span class="install-bar-text"> · AI homework helper for Canvas, Google Forms &amp; MyLab</span><span class="install-bar-note"> · No card required</span></p>
      <a class="btn btn-primary btn-sm" href="${CHROME_STORE}" target="_blank" rel="noopener">${CHROME_ICON}Add to Chrome</a>
      <button type="button" class="install-bar-close" id="install-bar-close" aria-label="Dismiss">×</button>
    </div>
  </aside>

  <script type="module" src="/nav.js?v=4"></script>
  <script src="/install-bar.js?v=${INSTALL_BAR_VERSION}" defer></script>
  <script src="/analytics.js?v=${ANALYTICS_VERSION}" defer></script>
  <script src="/mobile-cta.js?v=${MOBILE_CTA_VERSION}" defer></script>
${scripts}</body>
</html>
`;
}

function badges(post) {
  return [
    post.sample ? '<span class="post-badge is-sample">Sample post</span>' : "",
    post.draft ? '<span class="post-badge is-draft">Draft</span>' : "",
  ].join("");
}
function tagList(post, className = "post-tags") {
  if (!post.tags.length) return "";
  return `<ul class="${className}" aria-label="Tags">${post.tags.map(tag => `<li><a href="/blog?tag=${tag.slug}">${escapeHtml(tag.name)}</a></li>`).join("")}</ul>`;
}
function metaLine(post) {
  return `<time datetime="${post.date}">${formatDate(post.date)}</time><span aria-hidden="true">·</span><span>${post.readingMinutes} min read</span>`;
}
function coverArt(post, {eager = false, sizes = CARD_SIZES} = {}) {
  if (!post.cover) return `<div class="post-card-art is-placeholder" aria-hidden="true"><img src="/icon.png?v=3" alt="" width="128" height="128"></div>`;
  return `<div class="post-card-art">${pictureHtml(post.cover, `<img src="${escapeHtml(post.cover)}" alt="${escapeHtml(post.coverAlt)}"${sizeAttrs(post.cover)} sizes="${sizes}" ${eager ? 'fetchpriority="high"' : 'loading="lazy"'} decoding="async">`, sizes)}</div>`;
}
function card(post, {featured = false, heading = "h2"} = {}) {
  return `<li class="post-card${featured ? " is-featured" : ""}">
        <a class="post-card-link" href="${post.url}">
          ${coverArt(post, {eager: featured, sizes: featured ? FEATURED_SIZES : undefined})}
          <div class="post-card-body">
            <div class="post-card-top">${badges(post)}${post.tags.slice(0, 2).map(tag => `<span class="post-card-tag">${escapeHtml(tag.name)}</span>`).join("")}</div>
            <${heading} class="post-card-title">${escapeHtml(post.title)}</${heading}>
            <p class="post-card-excerpt">${escapeHtml(post.description)}</p>
            <p class="post-meta">${metaLine(post)}</p>
          </div>
        </a>
      </li>`;
}

export function renderIndex(posts, {tag = ""} = {}) {
  const tags = [...new Map(posts.flatMap(post => post.tags).map(entry => [entry.slug, entry])).values()].sort((a, b) => a.name.localeCompare(b.name));
  const active = tags.find(entry => entry.slug === tag);
  const shown = active ? posts.filter(post => post.tags.some(entry => entry.slug === tag)) : posts;
  const canonical = `${siteUrl()}/blog`;
  const filters = tags.length ? `<nav class="blog-tags" aria-label="Filter by tag">
        <a href="/blog"${active ? "" : ' aria-current="page"'}>All posts</a>
        ${tags.map(entry => `<a href="/blog?tag=${entry.slug}"${active?.slug === entry.slug ? ' aria-current="page"' : ""}>${escapeHtml(entry.name)}</a>`).join("\n        ")}
      </nav>` : "";
  const [first, ...rest] = shown;
  const list = shown.length
    ? `<ul class="post-grid">
      ${card(first, {featured: !active})}
      ${rest.map(post => card(post)).join("\n      ")}
    </ul>`
    : `<div class="blog-empty">
      <h2>${active ? "No posts with this tag yet" : "First articles are on the way"}</h2>
      <p>${active ? '<a href="/blog">See all posts</a>' : "Check back soon for study guides and product updates."}</p>
    </div>`;
  const structured = [{
    "@context": "https://schema.org",
    "@type": "Blog",
    name: BLOG_TITLE,
    description: BLOG_DESCRIPTION,
    url: canonical,
    publisher: organization(),
    blogPost: posts.filter(indexable).slice(0, 20).map(post => ({
      "@type": "BlogPosting",
      headline: post.title,
      url: siteUrl() + post.url,
      datePublished: post.date,
      dateModified: post.updated || post.date,
      image: absolute(post.cover || DEFAULT_IMAGE),
    })),
  }, {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: [
      {"@type": "ListItem", position: 1, name: "Home", item: `${siteUrl()}/`},
      {"@type": "ListItem", position: 2, name: "Blog", item: canonical},
    ],
  }];
  return layout({
    title: active ? `${active.name} · ${BLOG_TITLE}` : BLOG_INDEX_TITLE,
    description: BLOG_DESCRIPTION,
    canonical,
    robots: active ? "noindex,follow" : "index,follow,max-image-preview:large",
    structured,
    preloadImage: (!active && first?.cover) || "",
    preloadSizes: FEATURED_SIZES,
    body: `  <main class="blog">
    <header class="blog-head">
      <p class="blog-kicker">AuraSolve Blog</p>
      <h1>${active ? `Posts about <em>${escapeHtml(active.name)}</em>` : "Study smarter, <em>not longer</em>"}</h1>
      <p class="section-lead">${BLOG_DESCRIPTION}</p>
      ${filters}
    </header>
    <aside class="post-install" aria-label="Get AuraSolve">
      <img src="/icon.png?v=3" alt="" width="40" height="40">
      <p><strong>AuraSolve</strong> fills supported answers right on the page and shows the steps. Start free, no card required.</p>
      <a class="btn btn-primary" href="${CHROME_STORE}" target="_blank" rel="noopener" data-link-location="blog_index_top">${CHROME_ICON}Add to Chrome</a>
    </aside>
    ${list}
${renderGuidesBlock()}

    <section class="cta post-cta">
      <h2>Get unstuck on tonight’s <em>homework</em></h2>
      <p class="section-lead">AuraSolve fills supported answers right on the page and shows the steps. Start free, no card required.</p>
      <div class="actions">
        <a class="btn btn-primary btn-lg" href="/start" data-start><span data-start-label>Get started</span>${ARROW}</a>
        <a class="btn btn-ghost btn-lg" href="${CHROME_STORE}" target="_blank" rel="noopener" data-link-location="blog_index_cta">Add to Chrome</a>
      </div>
    </section>
  </main>`,
  });
}

export function renderPost(post, posts) {
  const canonical = post.canonical || siteUrl() + post.url;
  const image = post.cover || DEFAULT_IMAGE;
  const imageAlt = post.cover ? post.coverAlt : DEFAULT_IMAGE_ALT;
  const related = relatedPosts(post, posts);
  const modified = post.updated || post.date;
  const meta = [
    `<meta property="article:published_time" content="${post.date}">`,
    `<meta property="article:modified_time" content="${modified}">`,
    `<meta property="article:author" content="${escapeHtml(post.author)}">`,
    ...post.tags.map(tag => `<meta property="article:tag" content="${escapeHtml(tag.name)}">`),
  ].map(line => `  ${line}\n`).join("");
  const structured = [
    {
      "@context": "https://schema.org",
      "@type": "BlogPosting",
      mainEntityOfPage: {"@type": "WebPage", "@id": canonical},
      headline: post.title,
      description: post.description,
      image: [...new Set([image, ...post.images].map(absolute))],
      datePublished: post.date,
      dateModified: modified,
      author: post.author === DEFAULT_AUTHOR ? {"@type": "Organization", name: post.author, url: `${siteUrl()}/`} : {"@type": "Person", name: post.author},
      publisher: {"@id": `${siteUrl()}/#organization`, ...organization()},
      ...(post.tags.length ? {keywords: post.tags.map(tag => tag.name).join(", ")} : {}),
      url: canonical,
    },
    {
      "@context": "https://schema.org",
      "@type": "BreadcrumbList",
      itemListElement: [
        {"@type": "ListItem", position: 1, name: "Home", item: `${siteUrl()}/`},
        {"@type": "ListItem", position: 2, name: "Blog", item: `${siteUrl()}/blog`},
        {"@type": "ListItem", position: 3, name: post.title, item: canonical},
      ],
    },
    ...(post.faq ? [{
      "@context": "https://schema.org",
      "@type": "FAQPage",
      mainEntity: post.faq.map(entry => ({"@type": "Question", name: entry.question, acceptedAnswer: {"@type": "Answer", text: entry.answer}})),
    }] : []),
    ...post.schema,
  ];
  const notice = post.sample
    ? `<aside class="post-notice" role="note"><strong>Sample post.</strong> This placeholder shows how articles look. It is hidden from search engines and the sitemap. Delete <code>content/blog/${post.slug}.md</code> once real articles are published.</aside>`
    : post.draft ? `<aside class="post-notice is-draft" role="note"><strong>Draft.</strong> Only visible in local preview. Remove <code>draft: true</code> to publish.</aside>` : "";
  return layout({
    title: post.seoTitle || `${post.title} · ${BLOG_TITLE}`,
    socialTitle: post.title,
    description: post.description,
    canonical,
    robots: post.draft || post.sample ? "noindex,follow" : "index,follow,max-image-preview:large",
    type: "article",
    image,
    imageAlt,
    meta,
    structured,
    preloadImage: post.cover || "",
    preloadSizes: COVER_SIZES,
    path: post.url,
    body: `  <main class="blog">
    <article class="post">
      <nav class="post-crumbs" aria-label="Breadcrumb"><ol><li><a href="/">Home</a></li><li><a href="/blog">Blog</a></li><li aria-current="page">${escapeHtml(post.title)}</li></ol></nav>
      ${notice}
      <header class="post-head">
        <h1>${escapeHtml(post.title)}</h1>
        <p class="post-lead">${escapeHtml(post.description)}</p>
        <div class="post-byline">
          <span class="post-avatar" aria-hidden="true"><img src="/icon.png?v=3" alt="" width="128" height="128"></span>
          <div>
            <strong>${escapeHtml(post.author)}</strong>
            <p class="post-meta">${metaLine(post)}${post.updated ? `<span aria-hidden="true">·</span><span>Updated <time datetime="${post.updated}">${formatDate(post.updated)}</time></span>` : ""}</p>
          </div>
        </div>
      </header>
      <aside class="post-install" aria-label="Get AuraSolve">
        <img src="/icon.png?v=3" alt="" width="40" height="40">
        <p><strong>AuraSolve</strong> fills supported answers right on the page and shows the steps. Start free, no card required.</p>
        <a class="btn btn-primary" href="${CHROME_STORE}" target="_blank" rel="noopener">${CHROME_ICON}Add to Chrome</a>
      </aside>
      ${post.cover ? `<figure class="post-cover">${pictureHtml(post.cover, `<img src="${escapeHtml(post.cover)}" alt="${escapeHtml(post.coverAlt)}"${sizeAttrs(post.cover)} fetchpriority="high" decoding="async">`, COVER_SIZES)}</figure>` : ""}
      <div class="prose">
${withInlineCta(withToc(post.html, post.headings))}
      </div>
      <footer class="post-foot">
        ${tagList(post)}
        <a class="post-back" href="/blog"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19 12H5m0 0 5-5m-5 5 5 5"/></svg>All posts</a>
      </footer>
    </article>
${renderGuidesBlock(post)}

    <section class="cta post-cta">
      <h2>Get unstuck on tonight’s <em>homework</em></h2>
      <p class="section-lead">AuraSolve fills supported answers right on the page and shows the steps. Start free, no card required.</p>
      <div class="actions">
        <a class="btn btn-primary btn-lg" href="/start" data-start><span data-start-label>Get started</span>${ARROW}</a>
        <a class="btn btn-ghost btn-lg" href="${CHROME_STORE}" target="_blank" rel="noopener">Add to Chrome</a>
      </div>
    </section>
${related.length ? `
    <section class="related" aria-labelledby="related-title">
      <h2 id="related-title">Keep <em>reading</em></h2>
      <ul class="post-grid is-related">
      ${related.map(other => card(other, {heading: "h3"})).join("\n      ")}
      </ul>
    </section>` : ""}
    ${extensionReviewsRow(post)}
  </main>`,
  });
}

// Fixed on every post, independent of date, tags and related-post rotation.
const EXTENSION_REVIEWS = [
  {path: "/blog/question-ai-extension", title: "Question AI extension"},
  {path: "/blog/answer-ai-extension", title: "Answer AI extension comparison"},
  {path: "/blog/can-pearson-mylab-detect-ai", title: "Can Pearson MyLab detect AI?"},
  {path: "/blog/canvas-quiz-loader", title: "Canvas Quiz Loader"},
];

function extensionReviewsRow(post) {
  const links = EXTENSION_REVIEWS.filter(entry => entry.path !== post.url);
  return `<p class="guide-row"><span class="guide-row-label">Extension reviews</span>${links.map(entry => `<a href="${entry.path}">${escapeHtml(entry.title)}</a>`).join("")}</p>`;
}

function renderNotFound() {
  return layout({
    title: `Post not found · ${BLOG_TITLE}`,
    description: BLOG_DESCRIPTION,
    canonical: `${siteUrl()}/blog`,
    robots: "noindex,follow",
    body: `  <main class="blog">
    <div class="blog-empty is-missing">
      <p class="blog-kicker">404</p>
      <h1>We couldn’t find that post</h1>
      <p>It may have moved or been unpublished.</p>
      <a class="btn btn-primary btn-lg" href="/blog">Browse the blog${ARROW}</a>
    </div>
  </main>`,
  });
}

export function renderSiteNotFound() {
  return layout({
    title: "Page not found · AuraSolve",
    description: "This page doesn’t exist. Find AuraSolve, the Chrome extension for Canvas quizzes, Google Forms and Pearson MyLab, on the homepage.",
    canonical: `${siteUrl()}/`,
    robots: "noindex,follow",
    current: "",
    body: `  <main class="blog">
    <div class="blog-empty is-missing">
      <p class="blog-kicker">404</p>
      <h1>We couldn’t find that page</h1>
      <p>The link may be old or mistyped. Try the <a href="/">homepage</a> or the <a href="/blog">blog</a>.</p>
      <a class="btn btn-primary btn-lg" href="/">Go to the homepage${ARROW}</a>
    </div>
  </main>`,
  });
}

const HOME_MARKER = "<!-- blog:latest -->";
const GUIDES_MARKER = "<!-- home:guides -->";
// The homepage's "From the blog" section: the newest indexable posts as cards.
export function renderLatestSection(posts, limit = 3) {
  const latest = posts.filter(post => !post.draft && !post.sample).slice(0, limit);
  if (!latest.length) return "";
  return `<section class="home-blog" id="blog" aria-labelledby="home-blog-title">
      <h2 id="home-blog-title">From the <em>blog</em></h2>
      <p class="section-lead">Study guides, comparisons, and product updates from the AuraSolve team.</p>
      <ul class="post-grid is-home${latest.length < 3 ? ` is-${latest.length}` : ""}">
      ${latest.map(post => card(post, {heading: "h3"})).join("\n      ")}
      </ul>
      <a class="home-blog-all" href="/blog">All posts${ARROW}</a>
    </section>`;
}
const FAQ_SCHEMA_MARKER = "<!-- home:faq-schema -->";
// Pricing and billing answers stay out of structured data.
const FAQ_SCHEMA_EXCLUDED = new Set(["Is AuraSolve free?", "How do I cancel?"]);

// Built from the visible #faq section so the schema can't drift from the page.
export function homeFaq(html) {
  const section = (html.match(/<section class="faq" id="faq">([\s\S]*?)<\/section>/) || [])[1] || "";
  return [...section.matchAll(/<details>\s*<summary>([\s\S]*?)<\/summary>([\s\S]*?)<\/details>/g)]
    .map(match => ({question: plainText(match[1]), answer: plainText(match[2])}))
    .filter(entry => entry.question && entry.answer && !FAQ_SCHEMA_EXCLUDED.has(entry.question));
}

export async function renderHome(html) {
  let section = "";
  try { section = renderLatestSection(await visiblePosts()); }
  catch { section = ""; }
  let guides = "";
  try { guides = renderHomeGuides(); }
  catch { guides = ""; }
  const faq = homeFaq(html);
  const faqSchema = faq.length ? jsonLd({
    "@context": "https://schema.org",
    "@type": "FAQPage",
    "@id": `${siteUrl()}/#faq`,
    mainEntity: faq.map(entry => ({"@type": "Question", name: entry.question, acceptedAnswer: {"@type": "Answer", text: entry.answer}})),
  }) : "";
  return html.replace(FAQ_SCHEMA_MARKER, faqSchema).replace(GUIDES_MARKER, guides).replace(HOME_MARKER, section);
}

function xmlEscape(value) {
  return String(value).replace(/[&<>"']/g, ch => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;"})[ch]);
}

// docs/sitemap.xml lists the hand-written pages; content pages ({path, lastmod,
// priority}, from server/pages.js) and blog URLs are appended here.
export async function renderSitemap(posts, pages = []) {
  const base = await readFile(nodePath.join(docsRoot, "sitemap.xml"), "utf8");
  if (!base.includes("</urlset>")) throw new Error("docs/sitemap.xml is missing </urlset>");
  const listed = posts.filter(indexable);
  const imageEntries = images => images.map(src => `    <image:image>\n      <image:loc>${xmlEscape(absolute(src))}</image:loc>\n    </image:image>\n`).join("");
  const entry = (path, lastmod, priority, images = []) => `  <url>\n    <loc>${xmlEscape(siteUrl() + path)}</loc>\n${lastmod ? `    <lastmod>${lastmod}</lastmod>\n` : ""}    <priority>${priority}</priority>\n${imageEntries(images)}  </url>\n`;
  const newest = listed.map(post => post.updated || post.date).sort().at(-1);
  const postImages = post => [...new Set([post.cover, ...post.images].filter(Boolean))];
  const extra = pages.map(page => entry(page.path, page.lastmod, page.priority, page.images)).join("") + entry("/blog", newest, "0.7") + listed.map(post => entry(post.url, post.updated || post.date, "0.6", postImages(post))).join("");
  const urlset = /<urlset\b[^>]*>/.exec(base)?.[0] || "";
  const withNamespace = urlset.includes("xmlns:image=") ? base : base.replace(urlset, urlset.replace(/>$/, ' xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">'));
  return withNamespace.replace("</urlset>", `${extra}</urlset>`);
}

export function renderFeed(posts) {
  const items = posts.filter(indexable).slice(0, 30).map(post => `    <item>
      <title>${xmlEscape(post.title)}</title>
      <link>${siteUrl()}${post.url}</link>
      <guid isPermaLink="true">${siteUrl()}${post.url}</guid>
      <pubDate>${new Date(`${post.date}T12:00:00Z`).toUTCString()}</pubDate>
      <description>${xmlEscape(post.description)}</description>
${post.tags.map(tag => `      <category>${xmlEscape(tag.name)}</category>\n`).join("")}    </item>`).join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>${BLOG_TITLE}</title>
    <link>${siteUrl()}/blog</link>
    <description>${xmlEscape(BLOG_DESCRIPTION)}</description>
    <language>en-us</language>
    <atom:link href="${siteUrl()}/blog/feed.xml" rel="self" type="application/rss+xml"/>
${items}
  </channel>
</rss>
`;
}

const HTML = "text/html; charset=utf-8";
// Returns {status, type, body, location?} for blog routes, or null so the
// caller falls through to its static files (blog images included).
// /sitemap.xml is served by server/pages.js, which adds the content pages.
export async function blogResponse(path, query = new URLSearchParams()) {
  if (path === "/blog/feed.xml") return {status: 200, type: "application/rss+xml; charset=utf-8", body: renderFeed(await visiblePosts())};
  if (path === "/blog/" || path === "/blog/index.html") return {status: 301, location: "/blog", type: HTML, body: ""};
  if (path === "/blog") return {status: 200, type: HTML, body: renderIndex(await visiblePosts(), {tag: slugify(query.get("tag") || "")})};
  const match = /^\/blog\/([^/.]+)(\/?)$/.exec(path);
  if (!match) return null;
  const posts = await visiblePosts();
  const post = posts.find(entry => entry.slug === match[1]);
  if (!post) return {status: 404, type: HTML, body: renderNotFound()};
  if (match[2]) return {status: 301, location: post.url, type: HTML, body: ""};
  return {status: 200, type: HTML, body: renderPost(post, posts)};
}
