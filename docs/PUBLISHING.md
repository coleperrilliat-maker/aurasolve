# Publishing a blog article

The blog lives at [aurasolve.io/blog](https://aurasolve.io/blog). Every article is one Markdown file. There is no build step: when the file is merged to `main`, Railway redeploys and the article, the blog index, the RSS feed, and `sitemap.xml` all include it.

## 1. Create the file

Copy `content/blog/_template.md` to `content/blog/<slug>.md`.

- The file name becomes the URL: `content/blog/finals-week-plan.md` is published at `https://aurasolve.io/blog/finals-week-plan`.
- Use lowercase letters, numbers, and hyphens only. Don't rename a file after it's published, or the old URL stops working.
- Files whose names start with `_` (like the template) are never published.

## 2. Fill in the frontmatter

The block between the `---` lines at the top of the file:

```yaml
---
title: "How to plan finals week"
description: "A day-by-day plan for finals week, from the first review session to the last exam."
date: 2027-01-12
updated: 2027-01-20
author: Jane Doe
cover: /blog/images/finals-week-plan/cover.png
coverAlt: "A weekly planner with exam dates circled"
tags: [Study tips, Finals]
draft: false
---
```

| Field | Required | What it does |
| --- | --- | --- |
| `title` | Yes | Headline on the page, the card, the browser tab, and link previews. Aim for under 60 characters. Wrap it in quotes if it contains a colon. |
| `seoTitle` | No | Replaces the browser tab and Google title when `title` is too long for search results (it's used as-is, without the " · AuraSolve Blog" suffix). Keep it under 60 characters. The page heading and link previews still use `title`. |
| `description` | Yes | Card excerpt, Google snippet (`meta description`), and social preview text. Aim for 120–160 characters. |
| `date` | Yes | Publish date, `YYYY-MM-DD`. A future date keeps the post hidden until that day (UTC), so you can schedule posts. |
| `updated` | No | Last meaningful edit, `YYYY-MM-DD`. Shown as "Updated …" and used for `dateModified` and the sitemap `lastmod`. |
| `author` | No | Defaults to `AuraSolve Team`. A person's name is marked up as a `Person` in structured data. |
| `cover` | No | Cover image path (see below). Without one, the card shows the AuraSolve mark and link previews use the default blog image. |
| `coverAlt` | If `cover` is set | Describes the cover for screen readers. |
| `tags` | No | `[Tag one, Tag two]`. Tags appear as filters on the blog index and drive the "Keep reading" related posts. |
| `draft` | No | `true` hides the post everywhere in production. |
| `sample` | No | `true` shows a "Sample post" notice and badge, adds `noindex`, and keeps the post out of the sitemap and RSS feed. Only for placeholders. |
| `canonical` | No | Full `https://` URL, only if the article was first published elsewhere. It's then left out of the sitemap. |
| `faq` | No | Anchor of the article's FAQ section, like `frequently-asked-questions`. Adds `FAQPage` structured data built from that section (see below). |

Unknown fields, missing required fields, bad dates, and missing cover files are all rejected by the tests (step 5), so a typo can't quietly hide a post. In production, an invalid post is skipped and logged instead of taking the site down.

## 3. Write the article

Below the frontmatter, write normal Markdown (GitHub-flavored): `##` and `###` headings, **bold**, *italic*, links, bullet and numbered lists, `> quotes`, tables, and code.

- Don't add a `#` heading. The page already shows `title` as the main heading, so start sections at `##`.
- Headings get anchor IDs automatically, so `## Make a plan` can be linked as `/blog/<slug>#make-a-plan`.
- Reading time is calculated from the word count (about 220 words per minute).

### FAQ sections

To mark up an FAQ, write it as a `##` section with one `###` heading per question and the answer below it, then set `faq` to the section's anchor:

```markdown
## Frequently asked questions

### Is there a free plan?
Yes. You can start free with no card required.
```

With `faq: frequently-asked-questions`, the page gets `FAQPage` JSON-LD whose questions and answers are read from that visible section, so the structured data can't drift from what readers see. Don't paste FAQ JSON-LD into the article by hand.

### Extra structured data

For JSON-LD the page doesn't already build, like an `ItemList` for a roundup, put it in `content/blog/<slug>.schema.json` next to the post (one node, a list of nodes, or `{"@graph": [...]}`). `BlogPosting`/`Article`, `BreadcrumbList` and `FAQPage` are rejected there because every post page already emits them.

## 4. Add images

Put images in `docs/blog/images/<slug>/` and reference them with a path that starts at the site root:

```markdown
![A filled-in study planner](/blog/images/finals-week-plan/planner.png)
```

- **Cover:** 1200 × 630 px PNG, JPG, or WebP (the size social networks expect). The same image is used for Open Graph, Twitter cards, and the `BlogPosting` structured data.
- **Inline images:** up to 1600 px wide is plenty. Keep files under about 300 KB; compress PNG screenshots or use WebP/JPG for photos.
- Always write alt text describing what the image shows.
- Images must be stored in the repo. The site's Content-Security-Policy blocks images loaded from other domains.
- Run `npm run images` after adding JPG/PNG images and commit the `.webp` and `-640.webp` files it writes next to them. Pages serve those to browsers that support WebP (through `<picture>`), and the tests fail until every blog JPG/PNG has them. Link previews, structured data and the image sitemap keep using the original file.

## 5. Preview and test locally

```bash
npm install
npm run test:blog          # validates every post in content/blog plus the blog routes
npm start                  # then open http://localhost:8787/blog
```

- New and edited files show up on the next page refresh; you don't need to restart the server.
- To preview drafts and future-dated posts, start the server with `BLOG_DRAFTS=1 npm start`. Never set this on Railway.
- Check `http://localhost:8787/sitemap.xml` to see the URLs that search engines get. Drafts, future posts, and sample posts are left out.
- Run the full suite with `npm test` before opening the pull request.

To check link previews after deploying, paste the article URL into [opengraph.xyz](https://www.opengraph.xyz/) or the [Rich Results Test](https://search.google.com/test/rich-results).

## 6. Publish

Open a pull request with the new `.md` file and its images. Merging to `main` makes Railway redeploy; the article is live as soon as the deploy finishes.

# Landing, comparison and tool pages

The keyword landing pages (like `/canvas-quiz-helper`), the comparison pages (`/compare/...`), the subject tool pages (`/tools/...`) and the `/tools` and `/compare` hubs are rendered by `server/pages.js` from `content/pages/`. Like the blog, there is no build step.

## The catalog

`content/pages/catalog.json` is the one list of these pages. Each entry in `pages` has:

| Field | What it does |
| --- | --- |
| `path` | The URL, like `/canvas-quiz-helper` or `/tools/ai-math-solver`. Its copy is the Markdown file at the same path under `content/pages/`: `/tools/ai-math-solver` reads `content/pages/tools/ai-math-solver.md`. |
| `template` | `landing` (keyword page), `compare` (under `/compare/`), `tool` (under `/tools/`), `hub` (lists other entries), or `link` (a card that points at a page served elsewhere, like a blog post). |
| `category` | Which hub section lists it: one of the `categories` ids. Hubs use `lists` instead, naming the categories they show. |
| `title`, `description` | The card text on the hubs and the last breadcrumb. |
| `keyword` | The search phrase the page targets (for reference). |
| `indexable` | `false` adds `<meta name="robots" content="noindex, follow">` and keeps the page out of the sitemap. Leave it out (or set `true`) to index the page. The subject tool pages are `false` until a working solver exists. |
| `solver` | Tool pages only. `null` today. When an interactive solver is built, set this to its id; it is passed to the page's solver slot as `data-solver`. |
| `aliases` | Old URLs that 301 to `path`, like `/compare/cheatmate` to the CheatMate blog comparison. |

Adding an entry to the catalog adds the page to its hub, the sitemap (if indexable) and the router. Trailing-slash and `.html` versions of every page 301 to the clean URL.

## The copy files

Each copy file uses the writer's format: frontmatter, then one `#` heading, then a one-paragraph intro, then the rest of the page. To swap in new copy, replace the file and keep `canonical_url` equal to `https://aurasolve.io` plus the page's path.

- Frontmatter fields: `title` (link previews), `seo_title` (the `<title>`), `meta_description`, `canonical_url` (all required), plus optional `primary_keyword`, `secondary_keywords`, `disclosure`, `checked_on`, `date_published`, `date_modified` (the sitemap `lastmod`), `author`, `note`, `slug_proposed`, `layout` and `faq`.
- A `## Frequently asked questions` section with `###` questions becomes `FAQPage` structured data automatically (`faq` picks a different section anchor).
- Hub copy needs a `<!-- catalog -->` marker where the card lists go (`<!-- catalog:compare -->` shows one category without a heading).
- Tool copy can put `<!-- solver-slot -->` where the solver box goes. Until a solver exists, the slot shows the "solve it on your quiz page" call to action.
- Use root-relative links (`/mylab-answers`, `/#pricing`) so they work in local preview.

`npm test` (see `tests/pages.test.js`) checks the catalog and every copy file, that each page returns 200 with a unique title, description and canonical, valid JSON-LD, working internal links and the right sitemap and noindex state.

## How the sitemap and SEO tags work

- `docs/sitemap.xml` lists the hand-written pages (home, install, privacy, terms). When `/sitemap.xml` is requested, `server/pages.js` appends every indexable content page, then `server/blog.js` appends `/blog` and every published post with its `lastmod` date. Don't add these URLs to `docs/sitemap.xml` by hand.
- `docs/robots.txt` already points crawlers at `https://aurasolve.io/sitemap.xml`. After the first real post goes live, you can resubmit the sitemap in Google Search Console to speed up indexing.
- The homepage's "From the blog" section shows the three newest published posts (it replaces the `<!-- blog:latest -->` marker in `docs/index.html`), so a new post is linked from the homepage as soon as it goes live.
- Inline images and covers get `width` and `height` from the image file automatically, so the page doesn't jump while images load and `#anchor` links land in the right place.
- Every article shows an "Add to Chrome" bar above the article and the install call to action below it; you don't need to add one in the Markdown.
- Each article page gets its own `<title>`, meta description, canonical URL, Open Graph and Twitter card tags, `BlogPosting` and `BreadcrumbList` JSON-LD (plus `FAQPage` when `faq` is set), and an RSS feed entry at `/blog/feed.xml`.
