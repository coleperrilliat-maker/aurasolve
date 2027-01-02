// Internal links to the indexable landing, comparison and hub pages listed in
// content/pages/catalog.json, for the homepage, the site footer and the blog.
// Anchor text is each page's catalog title, so links follow the catalog.
// Comparisons are the /compare/<slug> pages plus head-to-head comparisons that
// live on the blog ("AuraSolve vs ..." link entries); roundup posts stay out.
// Tool pages (/tools/<slug>) are noindex and are never linked from here.
import {readFileSync, statSync} from "node:fs";
import nodePath from "node:path";
import {fileURLToPath} from "node:url";
import {parseFrontmatter} from "./blog.js";

const defaultDir = nodePath.resolve(fileURLToPath(new URL("../content/pages/", import.meta.url)));
const defaultBlogDir = nodePath.resolve(fileURLToPath(new URL("../content/blog/", import.meta.url)));
const HUB_LABELS = {"/compare": "Compare AuraSolve with other quiz helpers", "/tools": "All AuraSolve guides and tools"};
// Words too common across keywords to say what a post is about.
const STOPWORDS = new Set(["aurasolve", "ai", "vs", "extension", "extensions", "helper", "answer", "answers", "chrome"]);
const HEAD_TO_HEAD = /^AuraSolve vs /;
const COMPARE_WORDS = /\b(?:vs|versus|compare|compared|comparison|comparisons|alternative|alternatives)\b/;

function catalogFile() {
  return nodePath.join(process.env.PAGES_CONTENT_DIR ? nodePath.resolve(process.env.PAGES_CONTENT_DIR) : defaultDir, "catalog.json");
}
function blogDir() {
  return process.env.BLOG_CONTENT_DIR ? nodePath.resolve(process.env.BLOG_CONTENT_DIR) : defaultBlogDir;
}
const html = value => String(value ?? "").replace(/[&<>"']/g, ch => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"})[ch]);

let cache = {key: "", result: null};
// {keyword, compare, hubs, lead}: catalog entries in catalog order, each with
// {path, title, description, keyword}; lead is the guides category description.
export function guideLinks() {
  const file = catalogFile();
  let key;
  try { const info = statSync(file); key = `${file}:${info.mtimeMs}:${info.size}`; }
  catch { return {keyword: [], compare: [], hubs: [], lead: ""}; }
  if (cache.key === key) return cache.result;
  let catalog = {};
  try { catalog = JSON.parse(readFileSync(file, "utf8")) || {}; }
  catch { catalog = {}; }
  const pages = Array.isArray(catalog.pages) ? catalog.pages : [];
  const lead = (Array.isArray(catalog.categories) ? catalog.categories : []).find(category => category?.id === "guides")?.description || "";
  const linkable = pages.filter(entry => entry && typeof entry.path === "string" && typeof entry.title === "string"
    && !entry.path.startsWith("/tools/") && entry.indexable !== false);
  const isComparison = entry => entry.template === "compare"
    || (entry.template === "link" && entry.category === "compare" && HEAD_TO_HEAD.test(entry.title.trim()));
  const pick = match => linkable.filter(typeof match === "function" ? match : entry => entry.template === match)
    .map(entry => ({path: entry.path, title: entry.title.trim(), description: String(entry.description || "").trim(), keyword: String(entry.keyword || "")}));
  const hubs = pick("hub").map(entry => ({...entry, title: HUB_LABELS[entry.path] || entry.title}));
  const result = {keyword: pick("landing"), compare: pick(isComparison), hubs, lead};
  cache = {key, result};
  return result;
}
export function hubLink(path) {
  return guideLinks().hubs.find(entry => entry.path === path) || null;
}

function words(text) {
  return new Set(String(text || "").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean));
}
function score(entry, text) {
  const terms = [...words(`${entry.keyword} ${entry.path.split("/").pop()}`)].filter(word => !STOPWORDS.has(word));
  return terms.filter(word => text.has(word)).length;
}
function rank(entries, text) {
  return entries.map((entry, index) => ({entry, index, score: score(entry, text)}))
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map(item => item.entry);
}

// Keyword and comparison pages for a blog post, matched on its slug, title
// and tags; unmatched slots fall back to catalog order.
export function guidesForPost(post, {keywordLimit = 3} = {}) {
  const {keyword, compare} = guideLinks();
  const source = `${post?.slug || ""} ${post?.title || ""} ${(post?.tags || []).map(tag => tag.name || tag).join(" ")}`.toLowerCase();
  const text = words(source);
  const aboutComparing = COMPARE_WORDS.test(source.replace(/-/g, " "));
  const others = compare.filter(entry => !post?.url || entry.path !== post.url);
  return {keyword: rank(keyword, text).slice(0, keywordLimit), compare: rank(others, text), aboutComparing};
}

const GO = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14m0 0-5-5m5 5-5 5"/></svg>';
function cards(entries) {
  return `<ul class="tool-grid">
${entries.map(entry => `        <li class="tool-card"><a href="${html(entry.path)}"><h3>${html(entry.title)}</h3><p>${html(entry.description)}</p><span class="tool-card-go" aria-hidden="true">${GO}</span></a></li>`).join("\n")}
      </ul>`;
}
function row(label, entries) {
  return `<p class="guide-row"><span class="guide-row-label">${html(label)}</span>${entries.map(entry => `<a href="${html(entry.path)}">${html(entry.title)}</a>`).join("")}</p>`;
}
function allLink(entry) {
  return entry ? `<a class="home-blog-all" href="${html(entry.path)}">${html(entry.title)}${GO}</a>` : "";
}
function withHub(entries, path) {
  const hub = hubLink(path);
  return hub ? [...entries, hub] : entries;
}

// Template-level "Related guides" block for the blog index and every post.
// Posts about comparing tools lead with the comparison pages.
export function renderGuidesBlock(post = null) {
  const {keyword, compare, aboutComparing} = post ? guidesForPost(post) : {...guideLinks(), aboutComparing: false};
  if (!keyword.length && !compare.length) return "";
  const body = aboutComparing
    ? `${cards(compare)}
      ${row("Guides", withHub(keyword, "/compare"))}`
    : `${cards(keyword)}
      ${row("Compare AuraSolve", withHub(compare, "/compare"))}`;
  return `
    <section class="guide-links" aria-labelledby="guide-links-title">
      <h2 id="guide-links-title">${aboutComparing ? "Compare <em>AuraSolve</em>" : "Related <em>guides</em>"}</h2>
      ${body}
      ${allLink(hubLink("/tools"))}
    </section>`;
}

const EXTENSION_REVIEWS = [
  {path: "/blog/question-ai-extension", title: "Question AI extension"},
  {path: "/blog/answer-ai-extension", title: "Answer AI extension comparison"},
  {path: "/blog/canvas-quiz-loader", title: "Canvas Quiz Loader"},
];

// The homepage's "Popular guides" section.
export function renderHomeGuides() {
  const {keyword, compare, lead} = guideLinks();
  if (!keyword.length && !compare.length) return "";
  return `<section class="home-guides" id="guides" aria-labelledby="home-guides-title">
      <h2 id="home-guides-title">Popular <em>guides</em></h2>
      ${lead ? `<p class="section-lead">${html(lead)}</p>` : ""}
      ${cards(keyword)}
      ${row("Compare AuraSolve", withHub(compare, "/compare"))}
      ${row("Extension reviews", EXTENSION_REVIEWS)}
      ${allLink(hubLink("/tools"))}
    </section>`;
}

// Blog posts with the most Google Search impressions, for the footer's Popular
// guides column. Anchor text is each post's front matter title.
export const POPULAR_GUIDES = [
  "question-ai-extension",
  "aurasolve-vs-cheatmate",
  "can-pearson-mylab-detect-ai",
  "answer-ai-extension",
  "ai-multiple-choice-solver-extension",
  "can-google-forms-detect-ai",
];

let popularCache = {key: "", result: []};
// The POPULAR_GUIDES posts that exist and are published, indexable and
// self-canonical, as {path, title}, in list order.
export function popularGuides() {
  const files = POPULAR_GUIDES.map(slug => nodePath.join(blogDir(), `${slug}.md`));
  const key = files.map(file => { try { const info = statSync(file); return `${file}:${info.mtimeMs}:${info.size}`; } catch { return `${file}:missing`; } }).join("|");
  if (popularCache.key === key) return popularCache.result;
  const today = new Date().toISOString().slice(0, 10);
  const result = [];
  POPULAR_GUIDES.forEach((slug, index) => {
    let data;
    try { ({data} = parseFrontmatter(readFileSync(files[index], "utf8"))); }
    catch { return; }
    if (typeof data.title !== "string" || !data.title.trim() || data.draft === true || data.sample === true || data.canonical) return;
    if (typeof data.date !== "string" || data.date > today) return;
    result.push({path: `/blog/${slug}`, title: data.title.trim()});
  });
  popularCache = {key, result};
  return result;
}

// The footer's Guides, Compare and Popular guides columns, on every page that
// uses the blog layout. docs/index.html, install.html, privacy.html and
// terms.html carry a static copy of the markup rendered without a current path;
// tests keep them in sync. Popular guides leaves out links the other columns
// already have and the current page.
export function renderFooterGuides(current = null) {
  const {keyword, compare} = guideLinks();
  const comparisons = hubLink("/compare");
  const compareColumn = [...compare, ...(comparisons ? [comparisons] : [])];
  const listed = new Set([...keyword, ...compareColumn].map(entry => entry.path));
  const popular = popularGuides().filter(entry => !listed.has(entry.path) && entry.path !== current);
  const column = (label, entries) => entries.length ? `
      <nav class="footer-col" aria-label="${label}">
        <p class="footer-head">${label}</p>
        <ul>
${entries.map(entry => `          <li><a href="${html(entry.path)}">${html(entry.title)}</a></li>`).join("\n")}
        </ul>
      </nav>` : "";
  return `    <div class="footer-guides">${column("Guides", keyword)}${column("Compare", compareColumn)}${column("Popular guides", popular)}
    </div>`;
}
