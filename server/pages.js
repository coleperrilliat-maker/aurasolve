// Landing, comparison, tool and hub pages rendered from Markdown in content/pages/.
// content/pages/catalog.json is the one list of these pages: it drives routing,
// the /tools and /compare hubs, the sitemap and noindex. Each page's copy is
// content/pages/<path>.md (/tools/ai-math-solver -> tools/ai-math-solver.md), so
// writer copy can replace a file without touching code. Files are re-read when
// they change, with no build step.
import {readFileSync, statSync} from "node:fs";
import nodePath from "node:path";
import {fileURLToPath} from "node:url";
import {Marked} from "marked";
import {ARROW, CHROME_ICON, CHROME_STORE, collectHeadings, escapeHtml, extractFaq, jsonLd, layout, localImageSize, organization, parseFrontmatter, renderMarkdown, renderSitemap, renderToc, siteUrl, slugify, visiblePosts, website, withInlineCta, withToc} from "./blog.js";

const defaultDir = nodePath.resolve(fileURLToPath(new URL("../content/pages/", import.meta.url)));
const CANONICAL_ORIGIN = "https://aurasolve.io";
const OG_IMAGE = "/og-image.jpg";
const OG_IMAGE_ALT = "AuraSolve, an AI homework helper Chrome extension for Canvas, Google Forms and MyLab, filling in a Google Forms quiz";
const TEMPLATES = new Set(["hub", "landing", "compare", "tool", "link"]);
const ENTRY_FIELDS = new Set(["path", "template", "category", "title", "description", "keyword", "indexable", "aliases", "lists", "solver", "demo"]);
// The homepage demo posters and clips (docs/demos/, posters from `npm run images`),
// shown above the fold on landing and comparison pages. Sizes are read from the
// files; these are the fallbacks. seconds is the clip length shown on the play button.
const DEMOS = {
  forms: {name: "Google Forms", alt: "AuraSolve answering a Google Forms quiz in Chrome", width: 1280, height: 720, seconds: 16},
  canvas: {name: "Canvas", alt: "AuraSolve answering a Canvas quiz in Chrome", width: 1280, height: 746, seconds: 24},
  pearson: {name: "Pearson MyLab", alt: "AuraSolve answering a Pearson MyLab question in Chrome", width: 1280, height: 712, seconds: 10},
};
const DEMO_TEMPLATES = new Set(["landing", "compare"]);
const DEMO_VERSION = "1";
const DEMO_SIZES = "(max-width: 900px) 100vw, 860px";
const PAGE_DEMO_SCRIPT_VERSION = "1";
const FIELDS = new Set(["title", "seo_title", "meta_description", "slug_proposed", "canonical_url", "primary_keyword", "secondary_keywords", "layout", "disclosure", "checked_on", "date_published", "date_modified", "author", "note", "faq"]);
const PATH = /^\/[a-z0-9]+(?:-[a-z0-9]+)*(?:\/[a-z0-9]+(?:-[a-z0-9]+)*)?$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DEFAULT_FAQ = "frequently-asked-questions";
const PRIORITY = {hub: "0.7", landing: "0.8", compare: "0.6", tool: "0.5"};
const CRUMB_PARENT = {compare: {name: "Compare", path: "/compare"}};
const RELATED_TEMPLATES = new Set(["landing", "compare", "hub"]);
const RELATED_HUB = {landing: "/tools", compare: "/compare"};
const RELATED_MAX = 6;
const RELATED_POSTS_MAX = 2;
// Words too common across keywords to say what a post is about.
const RELATED_STOPWORDS = new Set(["aurasolve", "ai", "vs", "extension", "extensions", "helper", "answer", "answers", "chrome", "free", "best", "online", "tool", "tools", "and", "the", "for", "with", "of", "on", "in", "a", "an", "to", "or", "is"]);
// Words in a post's slug or title that mark it as a comparison, for pages in that category.
const RELATED_INTENT = {compare: new Set(["vs", "versus", "compare", "compared", "alternative"])};
const CATALOG_MARKER = /<!--\s*catalog(?::([a-z0-9-]+))?\s*-->/;
const SOLVER_MARKER = /<!--\s*solver-slot\s*-->/;

function contentDir() {
  return process.env.PAGES_CONTENT_DIR ? nodePath.resolve(process.env.PAGES_CONTENT_DIR) : defaultDir;
}
function copyFile(dir, path) {
  return nodePath.join(dir, `${path.slice(1)}.md`);
}

export function validateCatalog(catalog) {
  const errors = [];
  const categories = Array.isArray(catalog?.categories) ? catalog.categories : [];
  const pages = Array.isArray(catalog?.pages) ? catalog.pages : [];
  if (!categories.length) errors.push('"categories" must be a non-empty list');
  if (!pages.length) errors.push('"pages" must be a non-empty list');
  const categoryIds = new Set();
  for (const category of categories) {
    if (!category || !/^[a-z0-9-]+$/.test(category.id || "") || typeof category.title !== "string" || typeof category.description !== "string") errors.push(`category ${JSON.stringify(category?.id)} needs an id, title and description`);
    else categoryIds.add(category.id);
  }
  const urls = new Set();
  const claim = (url, who) => {
    if (urls.has(url)) errors.push(`${who}: ${url} is listed more than once`);
    urls.add(url);
  };
  for (const entry of pages) {
    const who = entry?.path || JSON.stringify(entry);
    if (!entry || typeof entry.path !== "string" || !PATH.test(entry.path)) { errors.push(`${who}: "path" must look like /canvas-quiz-helper or /tools/ai-math-solver`); continue; }
    claim(entry.path, who);
    for (const key of Object.keys(entry)) if (!ENTRY_FIELDS.has(key)) errors.push(`${who}: unknown field "${key}"`);
    if (!TEMPLATES.has(entry.template)) errors.push(`${who}: "template" must be one of ${[...TEMPLATES].join(", ")}`);
    for (const key of ["title", "description"]) if (typeof entry[key] !== "string" || !entry[key].trim()) errors.push(`${who}: "${key}" is required`);
    if (entry.template === "hub") {
      if (!Array.isArray(entry.lists) || !entry.lists.length || entry.lists.some(id => !categoryIds.has(id))) errors.push(`${who}: "lists" must name categories from "categories"`);
    } else if (!categoryIds.has(entry.category)) errors.push(`${who}: "category" must be one of ${[...categoryIds].join(", ")}`);
    if (entry.template === "tool" && !entry.path.startsWith("/tools/")) errors.push(`${who}: tool pages live under /tools/`);
    if (entry.template === "compare" && !entry.path.startsWith("/compare/")) errors.push(`${who}: comparison pages live under /compare/`);
    if (entry.indexable !== undefined && typeof entry.indexable !== "boolean") errors.push(`${who}: "indexable" must be true or false`);
    if (entry.template === "link" && entry.indexable !== undefined) errors.push(`${who}: "indexable" doesn't apply to links; the linked page decides`);
    if (entry.demo !== undefined && (!DEMO_TEMPLATES.has(entry.template) || !Object.hasOwn(DEMOS, entry.demo))) errors.push(`${who}: "demo" is one of ${Object.keys(DEMOS).join(", ")}, on landing and comparison pages only`);
    if (entry.solver !== undefined && entry.solver !== null && (entry.template !== "tool" || typeof entry.solver !== "string" || !/^[a-z0-9-]+$/.test(entry.solver))) errors.push(`${who}: "solver" is a tool page's solver id, or null`);
    if (entry.aliases !== undefined && (!Array.isArray(entry.aliases) || entry.aliases.some(alias => typeof alias !== "string" || !PATH.test(alias)))) errors.push(`${who}: "aliases" must be a list of paths`);
    for (const alias of entry.aliases || []) claim(alias, who);
  }
  return {categories: categories.filter(category => categoryIds.has(category.id)), pages, errors};
}

// The page's copy: one "# " heading, then a one-paragraph intro, then the rest.
export function buildPage(entry, source, fileName = `${entry.path.slice(1)}.md`) {
  const {data, body} = parseFrontmatter(source);
  const errors = [];
  for (const key of Object.keys(data)) if (!FIELDS.has(key)) errors.push(`unknown field "${key}"`);
  for (const key of ["title", "seo_title", "meta_description", "canonical_url"]) if (typeof data[key] !== "string" || !data[key].trim()) errors.push(`"${key}" is required`);
  if (typeof data.canonical_url === "string" && data.canonical_url !== CANONICAL_ORIGIN + entry.path) errors.push(`"canonical_url" must be ${CANONICAL_ORIGIN}${entry.path}`);
  for (const key of ["checked_on", "date_published", "date_modified"]) if (data[key] !== undefined && !DATE.test(String(data[key]))) errors.push(`"${key}" must be written YYYY-MM-DD`);
  if (data.faq !== undefined && (typeof data.faq !== "string" || !/^[a-z0-9-]+$/.test(data.faq))) errors.push('"faq" must be the anchor of the FAQ section, like frequently-asked-questions');
  const tokens = new Marked({gfm: true}).lexer(body);
  const blocks = tokens.filter(token => token.type !== "space");
  const [heading, intro] = blocks;
  if (heading?.type !== "heading" || heading.depth !== 1) errors.push('the copy must start with one "# " heading');
  if (tokens.filter(token => token.type === "heading" && token.depth === 1).length > 1) errors.push('use "# " only once, for the page heading');
  if (intro?.type !== "paragraph") errors.push("the heading must be followed by a one-paragraph intro");
  if (errors.length) throw new Error(`${fileName}: ${errors.join("; ")}`);
  const rest = tokens.slice(tokens.indexOf(intro) + 1).map(token => token.raw).join("");
  const faq = extractFaq(rest, data.faq || DEFAULT_FAQ);
  if (data.faq && !faq) throw new Error(`${fileName}: "faq": no "## " heading with the anchor #${data.faq} followed by "### " questions with answers`);
  if (entry.template === "hub" && !CATALOG_MARKER.test(rest)) throw new Error(`${fileName}: hub copy needs a <!-- catalog --> marker where the page list goes`);
  return {
    ...entry,
    indexable: entry.indexable !== false,
    heading: heading.text,
    headingHtml: renderMarkdown(heading.text).replace(/^<p>|<\/p>\n?$/g, ""),
    introHtml: renderMarkdown(intro.raw).trim().replace(/^<p>|<\/p>$/g, ""),
    seoTitle: data.seo_title.trim(),
    socialTitle: data.title.trim(),
    description: data.meta_description.trim(),
    keywords: [data.primary_keyword, ...(Array.isArray(data.secondary_keywords) ? data.secondary_keywords : [])].filter(Boolean),
    modified: data.date_modified || data.checked_on || null,
    faq,
    words: (intro.raw + rest).replace(/<!--[\s\S]*?-->/g, " ").replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[#>*_`|-]/g, " ").split(/\s+/).filter(Boolean).length,
    html: renderMarkdown(rest),
  };
}

let catalogCache = {key: "", result: null};
// The catalog and every page it lists, plus anything that failed validation.
// In production an invalid page is skipped and logged instead of taking the site down.
export function loadPages(dir = contentDir()) {
  const catalogFile = nodePath.join(dir, "catalog.json");
  const stamp = file => { try { const info = statSync(file); return `${info.mtimeMs}:${info.size}`; } catch { return "missing"; } };
  let raw;
  try { raw = readFileSync(catalogFile, "utf8"); }
  catch { return {categories: [], entries: [], pages: [], errors: [`${catalogFile} is missing`]}; }
  let parsed;
  try { parsed = JSON.parse(raw); }
  catch (error) { return {categories: [], entries: [], pages: [], errors: [`catalog.json: ${error.message}`]}; }
  const entries = Array.isArray(parsed?.pages) ? parsed.pages.filter(entry => typeof entry?.path === "string" && PATH.test(entry.path)) : [];
  const key = `${dir}|${raw}|${entries.map(entry => stamp(copyFile(dir, entry.path))).join(",")}`;
  if (catalogCache.key === key) return catalogCache.result;
  const {categories, pages: listed, errors} = validateCatalog(parsed);
  const pages = [];
  for (const entry of listed) {
    if (!entry || typeof entry.path !== "string" || !PATH.test(entry.path) || entry.template === "link") continue;
    const fileName = `${entry.path.slice(1)}.md`;
    try { pages.push(buildPage(entry, readFileSync(copyFile(dir, entry.path), "utf8"), fileName)); }
    catch (error) { errors.push(error.code === "ENOENT" ? `${fileName}: copy file not found for ${entry.path}` : error.message); }
  }
  if (errors.length) console.error(`Pages: ${errors.length} problem(s) need fixing. ${errors.join(" | ")}`);
  const result = {categories, entries: listed, pages, errors};
  catalogCache = {key, result};
  return result;
}

// The URL a request should be served at: the page's own path for a page,
// its clean path for a trailing-slash or .html variant, the target for an
// alias, or null when the path isn't one of these pages.
export function pageTarget(path) {
  const {entries} = loadPages();
  for (const entry of entries) {
    const served = entry.template !== "link";
    for (const from of [...(served ? [entry.path] : []), ...(entry.aliases || [])]) {
      if (path === from || path === `${from}/` || path === `${from}.html`) return entry.path;
    }
  }
  return null;
}

// The demo a landing or comparison page shows: its "demo" field in catalog.json,
// else the platform its path or keyword names, else Google Forms. null elsewhere.
export function demoFor(page) {
  if (!DEMO_TEMPLATES.has(page.template)) return null;
  const text = `${page.path} ${page.keyword || ""}`.toLowerCase();
  const id = page.demo && Object.hasOwn(DEMOS, page.demo) ? page.demo
    : /canvas/.test(text) ? "canvas"
    : /mylab|pearson/.test(text) ? "pearson"
    : "forms";
  const poster = `/demos/posters/${id}`;
  const size = localImageSize(`${poster}.jpg`);
  const {width, height} = size?.width && size?.height ? size : DEMOS[id];
  return {id, ...DEMOS[id], width, height, jpg: `${poster}.jpg`, webp: `${poster}.webp`, webp640: `${poster}-640.webp`, video: `/demos/${id}.mp4`};
}

export function sitemapEntries() {
  return loadPages().pages
    .filter(page => page.indexable)
    .map(page => {
      const demo = demoFor(page);
      return {path: page.path, lastmod: page.modified, priority: PRIORITY[page.template] || "0.5", ...(demo ? {images: [demo.jpg]} : {})};
    });
}

function demoFigure(demo) {
  const v = `?v=${DEMO_VERSION}`;
  return `<figure class="page-demo" data-demo="${demo.id}">
        <picture><source type="image/webp" srcset="${demo.webp640}${v} 640w, ${demo.webp}${v} 1280w" sizes="${DEMO_SIZES}"><img src="${demo.jpg}${v}" alt="${escapeHtml(demo.alt)}" width="${demo.width}" height="${demo.height}" fetchpriority="high" decoding="async"></picture>
        <button type="button" class="page-demo-play" data-demo-video="${demo.video}" aria-label="Play the ${demo.seconds}-second demo video of AuraSolve on ${escapeHtml(demo.name)}" hidden><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l10.5-6.5z"/></svg>Watch the ${demo.seconds}-second demo</button>
      </figure>`;
}

function crumbs(page) {
  const trail = [{name: "Home", path: "/"}];
  if (page.template !== "hub") trail.push(CRUMB_PARENT[page.template] || {name: "Tools", path: "/tools"});
  trail.push({name: page.title, path: page.path});
  return trail;
}

function cardList(entries) {
  return `<ul class="tool-grid">
${entries.map(entry => `        <li class="tool-card"><a href="${escapeHtml(entry.path)}"><h3>${escapeHtml(entry.title)}</h3><p>${escapeHtml(entry.description)}</p><span class="tool-card-go" aria-hidden="true">${ARROW}</span></a></li>`).join("\n")}
      </ul>`;
}
function catalogSection(page, only, catalog, used = new Set()) {
  const ids = only ? [only] : page.lists;
  return ids.map(id => {
    const category = catalog.categories.find(entry => entry.id === id);
    const entries = catalog.entries.filter(entry => entry.category === id && entry.template !== "hub");
    if (!category || !entries.length) return "";
    if (only) return `<div class="tool-catalog">${cardList(entries)}</div>`;
    const base = slugify(category.title);
    let anchor = base;
    for (let n = 1; used.has(anchor); n++) anchor = `${base}-${n}`;
    used.add(anchor);
    return `<section class="tool-catalog" aria-labelledby="${anchor}">
      <h2 id="${anchor}">${escapeHtml(category.title)}</h2>
      <p class="tool-catalog-lead">${escapeHtml(category.description)}</p>
      ${cardList(entries)}
    </section>`;
  }).join("\n    ");
}

const words = text => String(text || "").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
const stem = word => word.length > 3 ? word.replace(/zzes$/, "z").replace(/ies$/, "y").replace(/([^s])s$/, "$1") : word;
const terms = text => new Set(words(text).filter(word => !RELATED_STOPWORDS.has(word) && !/^\d+$/.test(word)).map(stem).filter(word => !RELATED_STOPWORDS.has(word)));
// Published, indexable posts for a page, most relevant first:
// 1. topic: the page's keyword, slug and title words found in the post's slug or
//    title (2 each) or only in its tags or description (1 each);
// 2. among topic ties, posts catalog.json lists in the page's category;
// 3. fit: tags matching the page's category titles, plus comparison wording for
//    comparison categories;
// 4. posts tied on all three are oldest first (the blog index already leads with
//    the newest), rotated two places further for each Related pages page in
//    catalog order, so sibling pages link different posts.
function postsFor(page, catalog, posts) {
  const categoryIds = page.template === "hub" ? page.lists : [page.category];
  const categories = new Set(categoryIds);
  const listed = new Set(catalog.entries.filter(entry => entry.template === "link" && categories.has(entry.category)).map(entry => entry.path));
  const topic = terms(`${page.keyword || ""} ${page.path.split("/").pop()} ${page.title || ""}`);
  const categoryTerms = terms(catalog.categories.filter(category => categories.has(category.id)).map(category => category.title).join(" "));
  const intent = new Set(categoryIds.flatMap(id => [...(RELATED_INTENT[id] || [])]));
  const position = catalog.pages.filter(entry => RELATED_TEMPLATES.has(entry.template)).findIndex(entry => entry.path === page.path);
  const start = Math.max(0, position) * RELATED_POSTS_MAX;
  const ranked = posts
    .filter(post => !post.draft && !post.sample && !post.canonical && post.url !== page.path)
    .sort((a, b) => a.date.localeCompare(b.date) || a.slug.localeCompare(b.slug))
    .map((post, index) => {
      const heading = terms(`${post.slug} ${post.title}`);
      const tags = terms(post.tags.map(tag => tag.name).join(" "));
      const body = new Set([...tags, ...terms(post.description)]);
      const score = [...topic].reduce((sum, word) => sum + (heading.has(word) ? 2 : body.has(word) ? 1 : 0), 0);
      const compares = words(`${post.slug} ${post.title}`).some(word => intent.has(stem(word)));
      return {post, index, key: [score, score > 0 && listed.has(post.url) ? 1 : 0, [...categoryTerms].filter(word => tags.has(word)).length + (compares ? 1 : 0)]};
    })
    .sort((a, b) => b.key[0] - a.key[0] || b.key[1] - a.key[1] || b.key[2] - a.key[2] || a.index - b.index);
  const result = [];
  for (let from = 0; from < ranked.length;) {
    let to = from + 1;
    while (to < ranked.length && ranked[to].key.join() === ranked[from].key.join()) to++;
    const tied = ranked.slice(from, to);
    const shift = start % tied.length;
    result.push(...tied.slice(shift), ...tied.slice(0, shift));
    from = to;
  }
  return result.map(({post}) => ({path: post.url, title: post.title, description: post.description}));
}

// The "Related pages" links at the end of a landing, comparison or hub page:
// other indexable pages of the same template, then the page's hub, then one or
// two posts. Titles and descriptions come from catalog.json and post front matter.
export function relatedLinks(page, catalog = loadPages(), posts = []) {
  if (!RELATED_TEMPLATES.has(page.template)) return [];
  const indexable = new Set(catalog.pages.filter(entry => entry.indexable && entry.template !== "tool").map(entry => entry.path));
  const linkable = catalog.entries.filter(entry => indexable.has(entry.path) && entry.path !== page.path);
  const siblings = linkable.filter(entry => entry.template === page.template);
  const hub = linkable.filter(entry => entry.path === RELATED_HUB[page.template]);
  const blog = postsFor(page, catalog, posts);
  const pages = [...siblings.slice(0, RELATED_MAX - hub.length - Math.min(1, blog.length)), ...hub]
    .map(({path, title, description}) => ({path, title, description}));
  return [...pages, ...blog.slice(0, Math.min(RELATED_POSTS_MAX, RELATED_MAX - pages.length))];
}
// The hub's ItemList: the catalog entries it lists that search engines may
// index, in catalog order. Tool pages stay out until they have a working solver
// and are flipped indexable; a "link" entry counts only while its post is
// published, indexable and self-canonical.
export function hubItems(page, catalog = loadPages(), posts = []) {
  if (page.template !== "hub") return [];
  const lists = new Set(page.lists);
  const indexablePages = new Set(catalog.pages.filter(entry => entry.indexable).map(entry => entry.path));
  const indexablePosts = new Set(posts.filter(post => !post.draft && !post.sample && !post.canonical).map(post => post.url));
  const seen = new Set();
  return catalog.entries.filter(entry => {
    if (!lists.has(entry.category) || entry.template === "hub" || entry.template === "tool") return false;
    if (entry.path.startsWith("/tools/") || entry.indexable === false || seen.has(entry.path)) return false;
    if (!(entry.template === "link" ? indexablePosts : indexablePages).has(entry.path)) return false;
    seen.add(entry.path);
    return true;
  });
}

function relatedSection(links) {
  if (!links.length) return "";
  return `
    <section class="guide-links related-pages" aria-labelledby="related-pages-title">
      <h2 id="related-pages-title">Related <em>pages</em></h2>
      ${cardList(links)}
    </section>
`;
}

function installBar() {
  return `<aside class="post-install" aria-label="Get AuraSolve">
        <img src="/icon.png?v=3" alt="" width="40" height="40">
        <p><strong>AuraSolve</strong> fills supported answers right on the page and shows the steps. Free plan: 10 questions a day, no card.</p>
        <a class="btn btn-primary" href="${CHROME_STORE}" target="_blank" rel="noopener" data-link-location="page_install_bar">${CHROME_ICON}Add to Chrome</a>
      </aside>`;
}
// Where a tool page's interactive solver will mount. Until one exists ("solver"
// is null in catalog.json), it is a call to action to solve on the quiz page.
function solverSlot(page) {
  return `<section class="post-install solver-slot" id="solver" data-solver-slot="${escapeHtml(page.path.split("/").pop())}"${page.solver ? ` data-solver="${escapeHtml(page.solver)}"` : ""} aria-label="Solve it with AuraSolve">
        <img src="/icon.png?v=3" alt="" width="40" height="40">
        <p><strong>Solve it on your quiz page.</strong> This page doesn't have a solver box yet. AuraSolve answers right on Canvas classic quizzes, Google Forms and Pearson MyLab, with the steps. Free plan: 10 questions a day, no card.</p>
        <a class="btn btn-primary" href="${CHROME_STORE}" target="_blank" rel="noopener" data-link-location="page_solver_slot">${CHROME_ICON}Add to Chrome</a>
      </section>`;
}

function splitAt(html, marker, insert) {
  const match = marker.exec(html);
  if (!match) return {before: html, insert: "", after: ""};
  return {before: html.slice(0, match.index), insert: insert(match), after: html.slice(match.index + match[0].length)};
}
const prose = html => html.trim() ? `<div class="prose">\n${html.trim()}\n      </div>` : "";

// Landing and comparison pages already open with the install bar, so their
// inline card goes mid-page; with a single section there is no spot for it.
const midPage = spots => spots.length >= 6 ? spots[Math.ceil(spots.length / 2) - 1] : spots.length >= 4 ? spots[2] : spots[1];
function guideHtml(html) {
  const {html: withIds, headings} = collectHeadings(html);
  return withInlineCta(withToc(withIds, headings), midPage);
}

export function renderPage(page, catalog = loadPages(), posts = []) {
  const canonical = siteUrl() + (page.path === "/" ? "/" : page.path);
  const trail = crumbs(page);
  const items = hubItems(page, catalog, posts);
  const demo = demoFor(page);
  const pageImage = demo
    ? {"@type": "ImageObject", url: siteUrl() + demo.jpg, contentUrl: siteUrl() + demo.jpg, width: demo.width, height: demo.height, caption: demo.alt}
    : {"@type": "ImageObject", url: siteUrl() + OG_IMAGE, width: 1200, height: 630};
  const structured = [
    {
      "@context": "https://schema.org",
      "@type": page.template === "hub" ? "CollectionPage" : "WebPage",
      "@id": `${canonical}#webpage`,
      url: canonical,
      name: page.seoTitle,
      headline: page.socialTitle,
      description: page.description,
      inLanguage: "en",
      ...(page.modified ? {dateModified: page.modified} : {}),
      primaryImageOfPage: pageImage,
      ...(demo ? {image: pageImage} : {}),
      isPartOf: website(),
      publisher: organization(),
      ...(page.keywords.length ? {keywords: page.keywords.join(", ")} : {}),
      ...(items.length ? {mainEntity: {
        "@type": "ItemList",
        numberOfItems: items.length,
        itemListElement: items.map((entry, index) => ({"@type": "ListItem", position: index + 1, name: entry.title, url: siteUrl() + entry.path})),
      }} : {}),
    },
    {
      "@context": "https://schema.org",
      "@type": "BreadcrumbList",
      itemListElement: trail.map((crumb, index) => ({"@type": "ListItem", position: index + 1, name: crumb.name, item: siteUrl() + crumb.path})),
    },
    ...(page.faq ? [{
      "@context": "https://schema.org",
      "@type": "FAQPage",
      mainEntity: page.faq.map(entry => ({"@type": "Question", name: entry.question, acceptedAnswer: {"@type": "Answer", text: entry.answer}})),
    }] : []),
  ];
  let content;
  if (page.template === "hub") {
    const used = new Set([...page.html.matchAll(/\sid="([^"]*)"/g)].map(match => match[1]));
    const parts = splitAt(page.html, CATALOG_MARKER, match => catalogSection(page, match[1], catalog, used));
    // The catalog's category headings sit between the prose blocks, so the TOC
    // goes under the install bar rather than before the first <h2>.
    const {html: body, headings} = collectHeadings(`${prose(parts.before)}
    ${parts.insert}
      ${prose(parts.after)}`);
    content = `${installBar()}
      ${renderToc(headings)}${body}`;
  } else if (page.template === "tool") {
    const parts = splitAt(page.html, SOLVER_MARKER, () => solverSlot(page));
    content = parts.insert
      ? `${prose(parts.before)}\n      ${parts.insert}\n      ${prose(parts.after)}`
      : `${solverSlot(page)}\n      ${prose(page.html)}`;
  } else {
    content = `${installBar()}\n      ${demo ? `${demoFigure(demo)}\n      ` : ""}${prose(guideHtml(page.html))}`;
  }
  const crumbNav = trail.slice(0, -1).map(crumb => `<a href="${crumb.path}">${escapeHtml(crumb.name)}</a>`).join('<span aria-hidden="true">/</span>');
  return layout({
    title: page.seoTitle,
    socialTitle: page.socialTitle,
    description: page.description,
    canonical,
    robots: page.indexable ? "index,follow,max-image-preview:large" : "noindex, follow",
    image: demo ? demo.jpg : OG_IMAGE,
    imageAlt: demo ? demo.alt : OG_IMAGE_ALT,
    meta: `  <meta property="og:image:width" content="${demo ? demo.width : 1200}">\n  <meta property="og:image:height" content="${demo ? demo.height : 630}">\n`,
    scripts: demo ? `  <script src="/page-demo.js?v=${PAGE_DEMO_SCRIPT_VERSION}" defer></script>\n` : "",
    structured,
    current: "tools",
    body: `  <main class="blog">
    <article class="post page-${page.template}">
      <nav class="post-crumbs" aria-label="Breadcrumb">${crumbNav}</nav>
      <header class="post-head">
        <h1>${page.headingHtml}</h1>
        <p class="post-lead">${page.introHtml}</p>
      </header>
      ${content}
    </article>
${relatedSection(relatedLinks(page, catalog, posts))}
    <section class="cta post-cta">
      <h2>Solve it on your <em>quiz page</em></h2>
      <p class="section-lead">AuraSolve fills supported answers on Canvas classic quizzes, Google Forms and Pearson MyLab, and shows the steps. Free plan: 10 questions a day, no card.</p>
      <div class="actions">
        <a class="btn btn-primary btn-lg" href="/start" data-start><span data-start-label>Get started</span>${ARROW}</a>
        <a class="btn btn-ghost btn-lg" href="${CHROME_STORE}" target="_blank" rel="noopener" data-link-location="page_bottom_cta">Add to Chrome</a>
      </div>
    </section>
  </main>`,
  });
}

const HTML = "text/html; charset=utf-8";
// Returns {status, type, body} for content pages and /sitemap.xml, or null.
// Trailing-slash, .html and alias URLs are redirected by server/index.js via pageTarget.
export async function pagesResponse(path) {
  if (path === "/sitemap.xml") return {status: 200, type: "application/xml; charset=utf-8", body: await renderSitemap(await visiblePosts(), sitemapEntries())};
  const catalog = loadPages();
  const page = catalog.pages.find(entry => entry.path === path);
  if (!page) return null;
  return {status: 200, type: HTML, body: renderPage(page, catalog, await visiblePosts())};
}
