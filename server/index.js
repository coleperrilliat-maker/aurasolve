import {BUILD_VERSION} from '../src/shared/version.js';
import http from "node:http";
import {createReadStream} from "node:fs";
import {readFile, stat} from "node:fs/promises";
import nodePath from "node:path";
import {fileURLToPath} from "node:url";
import {solveWithOpenAI, pickModel, aiApiKey, aiProvider, askOpenAI, answerFormQuestion, answerQuiz, FORM_KINDS} from "./openai.js";
import {issueToken, verifyToken, bearer, originAllowed, createLimiter, createBudget} from "./auth.js";
import {PLANS, paywallEnabled, freeSolves, upgradeMessage, normalizeEmail, createChallenge, checkChallenge, issueSession, readSession, issueHandoff, readHandoff, sendCode, sendReset, issueOauth, readOauth, issueReset, readReset, issueSignup, readSignup, randomNonce, createStripe, verifyStripeEvent} from "./billing.js";
import {createMemoryUsers, createPostgresUsers} from "./users.js";
import {accountId, createMemoryRecipes, createPostgresRecipes} from "./recipes.js";
import {readHost, readRecipe} from "../src/shared/site-recipe.js";
import {hashPassword, verifyPassword, passwordOk, passwordError, sameText, dummyPasswordHash} from "./passwords.js";
import {googleConfigured, googleStartUrl, googleIdentity} from "./google.js";
import {setAiUsageRecorder, shutdownPosthog} from "./posthog.js";
import {createMemoryStatsStore, createPostgresStats, queryPosthogOverview} from "./stats.js";
import {blogResponse, renderHome, renderSiteNotFound} from "./blog.js";
import {pagesResponse, pageTarget} from "./pages.js";
import {brotliCompressSync, gzipSync, constants as zlibConstants} from "node:zlib";

const PORT = Number(process.env.PORT) || 8787;
const MAX_BODY = 8_000_000;
const perIp = createLimiter(60, 60_000);
const perInstall = createLimiter(40, 60_000);
const perInstallDay = createLimiter(1500, 24 * 60 * 60_000);
const questionDay = createBudget(500, 24 * 60 * 60_000);
const BUSY = "AuraSolve is busy. Try again later.";
const installsPerIp = createLimiter(10, 60 * 60_000);
const codesPerEmail = createLimiter(5, 60 * 60_000);
const codesPerIp = createLimiter(20, 60 * 60_000);
const guessesPerChallenge = createLimiter(5, 15 * 60_000);
const loginsPerIp = createLimiter(30, 15 * 60_000);
const loginsPerEmail = createLimiter(10, 15 * 60_000);
const billingPerIp = createLimiter(25, 15 * 60_000);
const learnsPerAccount = createLimiter(100, 24 * 60 * 60_000);
const pageviewsPerIp = createLimiter(120, 60_000);
const accountCache = new Map();
let stripe = createStripe();
let mailer = sendCode;
let resetMailer = sendReset;
let users = createMemoryUsers();
let stats = createMemoryStatsStore();
let recipes = createMemoryRecipes();
let googleFetcher = fetch;
// Tests swap in fakes for Stripe, email, and the account directory.
export function setBillingDeps({stripe: nextStripe, mailer: nextMailer, resetMailer: nextReset, users: nextUsers, googleFetcher: nextGoogle, stats: nextStats, recipes: nextRecipes} = {}) {
  if (nextStripe) stripe = nextStripe;
  if (nextMailer) mailer = nextMailer;
  if (nextReset) resetMailer = nextReset;
  if (nextUsers) users = nextUsers;
  if (nextGoogle) googleFetcher = nextGoogle;
  if (nextRecipes) recipes = nextRecipes;
  if (nextStats) {
    stats = nextStats;
    setAiUsageRecorder(payload => stats.recordAiCall(payload));
  }
  accountCache.clear();
}
function adminEmails() {
  return String(process.env.ADMIN_EMAILS || "")
    .split(",")
    .map(value => normalizeEmail(value))
    .filter(Boolean);
}
function isAdminEmail(email) {
  const clean = normalizeEmail(email);
  if (!clean) return false;
  const allow = adminEmails();
  return allow.length > 0 && allow.includes(clean);
}
function compEmails() {
  return String(process.env.COMP_EMAILS || "")
    .split(",")
    .map(value => normalizeEmail(value))
    .filter(Boolean);
}
function isCompEmail(email) {
  const clean = normalizeEmail(email);
  return Boolean(clean) && compEmails().includes(clean);
}
async function recordLoginSafe(email, method) {
  try { await users.recordLogin?.(email, method); } catch {}
}
async function openUsers() {
  const url = process.env.DATABASE_URL?.trim();
  if (!url) {
    console.error("DATABASE_URL is not set. Password and Google accounts will reset when the server restarts.");
    setAiUsageRecorder(payload => stats.recordAiCall(payload));
    return;
  }
  users = await createPostgresUsers(url);
  stats = await createPostgresStats(url);
  recipes = await createPostgresRecipes(url);
  setAiUsageRecorder(payload => stats.recordAiCall(payload));
}
// Extensions released before per-install tokens send this old public value.
// It is accepted only until store users have had time to update.
const LEGACY_KEY = "81327b4960956fd15e9f8a01aa27151852e6b5e0c93c4701561ad675f1bea2a5";
const LEGACY_UNTIL = Date.parse("2026-11-22T00:00:00Z");
const docsRoot = nodePath.resolve(fileURLToPath(new URL("../docs/", import.meta.url)));
const iconsRoot = nodePath.resolve(fileURLToPath(new URL("../icons/", import.meta.url)));
const mimeByExt = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".mp4": "video/mp4",
  ".svg": "image/svg+xml",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".webmanifest": "application/manifest+json",
  ".txt": "text/plain; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".woff2": "font/woff2",
};
const publicFiles = new Map([
  ["/", {file: nodePath.join(docsRoot, "index.html"), type: "text/html; charset=utf-8"}],
  ["/terms", {file: nodePath.join(docsRoot, "terms.html"), type: "text/html; charset=utf-8"}],
  ["/privacy", {file: nodePath.join(docsRoot, "privacy.html"), type: "text/html; charset=utf-8"}],
  ["/install", {file: nodePath.join(docsRoot, "install.html"), type: "text/html; charset=utf-8"}],
  ["/login", {file: nodePath.join(docsRoot, "login.html"), type: "text/html; charset=utf-8"}],
  ["/account", {file: nodePath.join(docsRoot, "account.html"), type: "text/html; charset=utf-8"}],
  ["/pay", {file: nodePath.join(docsRoot, "pay.html"), type: "text/html; charset=utf-8"}],
  ["/metrics", {file: nodePath.join(docsRoot, "metrics.html"), type: "text/html; charset=utf-8"}],
  ["/auth/done", {file: nodePath.join(docsRoot, "auth-done.html"), type: "text/html; charset=utf-8"}],
  ["/style.css", {file: nodePath.join(docsRoot, "style.css"), type: "text/css; charset=utf-8"}],
  ["/script.js", {file: nodePath.join(docsRoot, "script.js"), type: "text/javascript; charset=utf-8"}],
  ["/analytics.js", {file: nodePath.join(docsRoot, "analytics.js"), type: "text/javascript; charset=utf-8"}],
  ["/metrics.js", {file: nodePath.join(docsRoot, "metrics.js"), type: "text/javascript; charset=utf-8"}],
  ["/app-icon.png", {file: nodePath.join(docsRoot, "app-icon.png"), type: "image/png"}],
  ["/icon.png", {file: nodePath.join(docsRoot, "icon.png"), type: "image/png"}],
  ["/favicon.ico", {file: nodePath.join(docsRoot, "favicon.ico"), type: "image/x-icon"}],
  ["/apple-touch-icon.png", {file: nodePath.join(docsRoot, "apple-touch-icon.png"), type: "image/png"}],
  ["/site.webmanifest", {file: nodePath.join(docsRoot, "site.webmanifest"), type: "application/manifest+json"}],
  ["/icons/icon-32.png", {file: nodePath.join(iconsRoot, "icon-32.png"), type: "image/png"}],
  ["/icons/icon-128.png", {file: nodePath.join(iconsRoot, "icon-128.png"), type: "image/png"}],
]);

function resolveDocsAsset(requestPath) {
  if (!requestPath || requestPath.includes("\0")) return null;
  const decoded = requestPath;
  if (!decoded.startsWith("/") || decoded.includes("..")) return null;
  const relative = decoded.slice(1);
  if (!relative || relative.endsWith("/")) return null;
  const absolute = nodePath.resolve(docsRoot, relative);
  if (absolute !== docsRoot && !absolute.startsWith(docsRoot + nodePath.sep)) return null;
  const ext = nodePath.extname(absolute).toLowerCase();
  const type = mimeByExt[ext];
  if (!type) return null;
  return {file: absolute, type};
}

function clientIp(req) {
  const forwarded = req.headers["x-forwarded-for"];
  if (typeof forwarded === "string" && forwarded.length) return forwarded.split(",")[0].trim();
  return req.socket.remoteAddress || "unknown";
}

// Returns the caller's install id, or sends the error and returns null.
function authorize(req, res) {
  const ip = clientIp(req);
  if (!perIp(ip)) { sendJson(res, 429, {error: "Too many requests. Try again in a minute."}); return null; }
  let install = verifyToken(bearer(req));
  if (!install && req.headers["x-aurasolve-key"] === LEGACY_KEY && Date.now() < LEGACY_UNTIL) install = `legacy:${ip}`;
  if (!install) { sendJson(res, 401, {error: "AuraSolve needs to reconnect. Reload the extension and try again."}); return null; }
  if (!perInstall(install)) { sendJson(res, 429, {error: "Too many requests. Try again in a minute."}); return null; }
  if (!perInstallDay(install)) { sendJson(res, 429, {error: BUSY}); return null; }
  return install;
}

function allowQuestions(install, res, count) {
  if (questionDay(install, count)) return true;
  sendJson(res, 429, {error: BUSY});
  return false;
}

function requestOrigin(req) {
  const host = String(req.headers["x-forwarded-host"] || req.headers.host || "").split(",")[0].trim();
  const proto = req.headers["x-forwarded-proto"] || (/^(localhost|127\.)/.test(host) ? "http" : "https");
  return `${proto}://${host}`;
}
const usedHandoffs = new Map();
function takeHandoff(id, expires) {
  const now = Date.now();
  for (const [key, exp] of usedHandoffs) if (exp <= now) usedHandoffs.delete(key);
  if (!id || usedHandoffs.has(id)) return false;
  usedHandoffs.set(id, expires);
  return true;
}
function readCookie(req, name) {
  const header = req.headers.cookie || "";
  const found = header.split(";").map(part => part.trim()).find(part => part.startsWith(`${name}=`));
  if (!found) return "";
  try { return decodeURIComponent(found.slice(name.length + 1)); } catch { return ""; }
}
function sessionCookie(req, token) {
  const secure = requestOrigin(req).startsWith("https://") ? "; Secure" : "";
  const value = token ? encodeURIComponent(token) : "";
  const maxAge = token ? 90 * 24 * 60 * 60 : 0;
  return `aura_session=${value}; HttpOnly; Path=/; Max-Age=${maxAge}; SameSite=Lax${secure}`;
}
function oauthCookie(req, token) {
  const secure = requestOrigin(req).startsWith("https://") ? "; Secure" : "";
  const value = token ? encodeURIComponent(token) : "";
  const maxAge = token ? 10 * 60 : 0;
  return `aura_oauth=${value}; HttpOnly; Path=/; Max-Age=${maxAge}; SameSite=Lax${secure}`;
}
function redirect(res, location, cookies = []) {
  res.writeHead(302, {"Location": location, "Cache-Control": "no-store", ...(cookies.length ? {"Set-Cookie": cookies} : {})});
  res.end();
}
function queryOf(req) {
  return new URL(req.url || "/", "http://localhost").searchParams;
}
function safeReturnPath(value) {
  if(typeof value!=='string' || !value.startsWith('/') || value.startsWith('//'))return '';
  try{const url=new URL(value,'https://aurasolve.io');return url.origin==='https://aurasolve.io' && ['/start','/account','/pay','/install','/metrics'].includes(url.pathname)?url.pathname+url.search:'';}catch{return '';}
}
const WEB_LOGIN = new Set([
  "/api/v1/auth/web/start",
  "/api/v1/auth/web/verify",
  "/api/v1/auth/web/logout",
  "/api/v1/auth/web/register",
  "/api/v1/auth/web/register/start",
  "/api/v1/auth/web/register/code",
  "/api/v1/auth/web/login",
  "/api/v1/auth/web/forgot",
  "/api/v1/auth/web/reset",
  "/api/v1/auth/web/checkout",
  "/api/v1/auth/web/portal",
  "/api/v1/auth/handoff",
]);
function publicBase(req) {
  const configured = process.env.PUBLIC_URL?.trim();
  if (configured) return configured.replace(/\/$/, "");
  const host = req.headers["x-forwarded-host"] || req.headers.host || "aurasolve.io";
  const proto = req.headers["x-forwarded-proto"] || (/^(localhost|127\.)/.test(host) ? "http" : "https");
  return `${proto}://${host}`;
}

async function loadAccount(email, fresh = false) {
  const cached = accountCache.get(email);
  // Paid status is cached briefly; free counts are always read live.
  if (!fresh && cached?.account.paid && Date.now() - cached.at < 5 * 60_000) return cached.account;
  let account;
  try {
    account = await stripe.account(email);
  } catch (error) {
    if (!isCompEmail(email)) throw error;
    account = {email, customerId: null, paid: false, plan: null, status: null, renews: null, cancelAtPeriodEnd: false, freeUsed: 0, freeTotal: freeSolves(), freeLeft: 0, hadSubscription: false};
  }
  // COMP_EMAILS grants Pro with no Stripe charge. A real subscription still wins.
  if (isCompEmail(email) && !account.paid) {
    account.paid = true;
    account.plan = "comp";
    account.status = "active";
    account.comped = true;
  }
  accountCache.set(email, {account, at: Date.now()});
  if (accountCache.size > 20_000) accountCache.clear();
  return account;
}

function publicAccount(account) {
  if (!account) return {paywall: paywallEnabled(), signedIn: false, freeTotal: freeSolves()};
  const {customerId, hadSubscription, ...rest} = account;
  return {paywall: paywallEnabled(), signedIn: true, introEligible: !hadSubscription, ...rest};
}

// Returns {account, free} when the caller may solve, or sends 402 and returns null.
async function entitle(req, res, count = 1) {
  const email = readSession(req.headers["x-aurasolve-session"]);
  if (!email) { sendJson(res, 402, {code: "signin", error: "Sign in to use AuraSolve. Open the extension and choose Sign in."}); return null; }
  if (!paywallEnabled()) return {account: null, free: false};
  let account;
  try { account = await loadAccount(email); }
  catch { sendJson(res, 503, {error: "AuraSolve couldn't check your plan. Try again in a minute."}); return null; }
  if (account.paid) return {account, free: false, count: 0};
  const needed = Math.max(1, Number(count) || 1);
  if (account.freeLeft >= needed) return {account, free: true, count: needed};
  sendJson(res, 402, {code: "paywall", error: upgradeMessage(account)});
  return null;
}

async function spendFree(grant) {
  if (!grant?.free) return;
  try {
    await stripe.useFree(grant.account.customerId, grant.account.freeUsed, grant.count || 1, grant.account.freeDay);
    accountCache.delete(grant.account.email);
  } catch {}
}

async function readJson(req, res) {
  try {
    const value = JSON.parse(await readBody(req));
    if (value && typeof value === "object" && !Array.isArray(value)) return value;
  } catch {}
  sendJson(res, 400, {error: "Invalid JSON body."});
  return null;
}

function billingPage(res, title, message) {
  res.writeHead(200, {"Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store"});
  res.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} · AuraSolve</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;font:16px -apple-system,Segoe UI,sans-serif;background:#f5f7fb;color:#1d2433}main{background:#fff;border-radius:16px;padding:36px 40px;max-width:420px;text-align:center;box-shadow:0 10px 40px #1d24331a}img{width:56px;height:56px}h1{font-size:22px;margin:14px 0 8px}p{color:#5b6475;line-height:1.5}</style></head><body><main><img src="/icons/icon-128.png" alt=""><h1>${title}</h1><p>${message}</p></main></body></html>`);
}

function sendJson(res, status, payload, headers = {}) {
  res.writeHead(status, {"Content-Type": "application/json", "Cache-Control":"no-store", ...headers});
  res.end(JSON.stringify(payload));
}

const HTML_SECURITY_HEADERS = {
  "Content-Security-Policy": "default-src 'self'; script-src 'self' https://www.googletagmanager.com; style-src 'self' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: https://www.google-analytics.com https://*.google-analytics.com; media-src 'self'; manifest-src 'self'; connect-src 'self' https://www.google-analytics.com https://*.google-analytics.com https://region1.google-analytics.com https://analytics.google.com https://*.analytics.google.com https://*.googletagmanager.com https://stats.g.doubleclick.net https://www.google.com; frame-ancestors 'none'; base-uri 'self'; form-action 'self' https://checkout.stripe.com https://billing.stripe.com",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "strict-origin-when-cross-origin",
};

const COMPRESSIBLE = /^(?:text\/|application\/(?:xml|rss\+xml|json)|image\/svg\+xml)/;
const compressedFiles = new Map();
function pickEncoding(req, type, size) {
  if (!COMPRESSIBLE.test(type) || size < 1024) return "";
  const accept = String(req.headers["accept-encoding"] || "");
  if (/\bbr\b/.test(accept)) return "br";
  if (/\bgzip\b/.test(accept)) return "gzip";
  return "";
}
function compress(body, encoding) {
  return encoding === "br" ? brotliCompressSync(body, {params: {[zlibConstants.BROTLI_PARAM_QUALITY]: 5}}) : gzipSync(body, {level: 6});
}
// Static files are compressed once per version; rendered pages on every request.
function compressFile(key, body, encoding) {
  const cacheKey = `${key}|${encoding}`;
  const hit = compressedFiles.get(cacheKey);
  if (hit) return hit;
  const out = compress(body, encoding);
  if (compressedFiles.size > 300) compressedFiles.clear();
  compressedFiles.set(cacheKey, out);
  return out;
}
function withVary(res, value) {
  const existing = res.getHeader("Vary");
  return existing ? `${existing}, ${value}` : value;
}
const homeFile = nodePath.join(docsRoot, "index.html");

async function sendPublicFile(req, res, file) {
  const info = await stat(file.file);
  const longCache = file.type.startsWith("image/") || file.type === "video/mp4" || file.type === "application/manifest+json";
  const isHome = file.file === homeFile;
  const noStore = /(?:login|pay|account|install|auth-done)\.html$/.test(file.file);
  // Pages bump ?v= on every change to these assets, so a versioned URL never changes content.
  const versioned = /^\d+$/.test(new URL(req.url || "/", "http://localhost").searchParams.get("v") || "")
    && (file.type === "text/css; charset=utf-8" || file.type === "text/javascript; charset=utf-8" || file.type.startsWith("image/"));
  // Font filenames carry the upstream version, so a new font ships under a new URL.
  const cache = noStore ? "no-store" : file.type === "font/woff2" || versioned ? "public, max-age=31536000, immutable" : longCache ? "public, max-age=86400, stale-while-revalidate=604800" : "public, max-age=300";
  const isHtml = file.type.startsWith("text/html");
  const https = requestOrigin(req).startsWith("https://");
  const lastModified = cache !== "no-store" && !isHome ? new Date(Math.floor(info.mtimeMs / 1000) * 1000) : null;
  const base = {
    "Content-Type": file.type,
    "Cache-Control": cache,
    "Accept-Ranges": "bytes",
    ...(lastModified ? {"Last-Modified": lastModified.toUTCString()} : {}),
    ...(isHtml ? HTML_SECURITY_HEADERS : {}),
    ...(https ? {"Strict-Transport-Security": "max-age=31536000; includeSubDomains"} : {}),
  };

  const since = Date.parse(String(req.headers["if-modified-since"] || ""));
  if (lastModified && !req.headers.range && Number.isFinite(since) && since >= lastModified.getTime()) {
    res.writeHead(304, {"Cache-Control": cache, "Last-Modified": base["Last-Modified"]});
    res.end();
    return;
  }

  const streamed = file.type === "video/mp4" || info.size > 256_000;
  if (req.method === "HEAD" && streamed) {
    res.writeHead(200, {...base, "Content-Length": info.size});
    res.end();
    return;
  }

  // Stream large media so browsers can paint the first frame without waiting
  // for the whole file (and honor Range seeks for <video>).
  if (streamed) {
    const range = String(req.headers.range || "");
    const match = /^bytes=(\d*)-(\d*)$/i.exec(range);
    if (match) {
      const size = info.size;
      let start = match[1] ? Number(match[1]) : 0;
      let end = match[2] ? Number(match[2]) : size - 1;
      if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end < start || start >= size) {
        res.writeHead(416, {...base, "Content-Range": `bytes */${size}`});
        res.end();
        return;
      }
      end = Math.min(end, size - 1);
      res.writeHead(206, {
        ...base,
        "Content-Length": end - start + 1,
        "Content-Range": `bytes ${start}-${end}/${size}`,
      });
      createReadStream(file.file, {start, end}).pipe(res);
      return;
    }
    res.writeHead(200, {...base, "Content-Length": info.size});
    createReadStream(file.file).pipe(res);
    return;
  }

  let body = await readFile(file.file);
  if (isHome) body = Buffer.from(await renderHome(body.toString("utf8")));
  const encoding = pickEncoding(req, file.type, body.length);
  if (encoding) {
    body = isHome ? compress(body, encoding) : compressFile(`${file.file}|${info.mtimeMs}|${info.size}`, body, encoding);
    base["Content-Encoding"] = encoding;
  }
  if (COMPRESSIBLE.test(file.type)) base["Vary"] = withVary(res, "Accept-Encoding");
  res.writeHead(200, {...base, "Content-Length": body.length});
  res.end(req.method === "HEAD" ? undefined : body);
}

function sendBlogPage(req, res, page) {
  let body = Buffer.from(page.body || "");
  const encoding = pickEncoding(req, page.type, body.length);
  if (encoding) body = compress(body, encoding);
  res.writeHead(page.status, {
    "Content-Type": page.type,
    "Cache-Control": page.status === 200 ? "public, max-age=300" : "no-store",
    "Content-Length": body.length,
    ...(encoding ? {"Content-Encoding": encoding} : {}),
    ...(COMPRESSIBLE.test(page.type) ? {"Vary": withVary(res, "Accept-Encoding")} : {}),
    ...(page.location ? {"Location": page.location} : {}),
    ...(page.type.startsWith("text/html") ? HTML_SECURITY_HEADERS : {}),
    ...(requestOrigin(req).startsWith("https://") ? {"Strict-Transport-Security": "max-age=31536000; includeSubDomains"} : {}),
  });
  res.end(req.method === "HEAD" ? undefined : body);
}
function sendNotFoundPage(req, res) {
  sendBlogPage(req, res, {status: 404, type: "text/html; charset=utf-8", body: renderSiteNotFound()});
}

// Each page has one URL: the bare aurasolve.io host over HTTPS, without .html or a trailing slash.
const CANONICAL_HOST = /^(?:www\.)?aurasolve\.io$/;
const CLEAN_PATHS = new Map([
  ["/index.html", "/"],
  ["/terms.html", "/terms"], ["/terms/", "/terms"],
  ["/privacy.html", "/privacy"], ["/privacy/", "/privacy"],
  ["/install.html", "/install"], ["/install/", "/install"],
]);
const MARKETING = /^\/(?:|index\.html|terms|terms\.html|terms\/|privacy|privacy\.html|privacy\/|install|install\.html|install\/|robots\.txt|sitemap\.xml|blog(?:\/.*)?)$/;
function canonicalRedirect(req, path) {
  const page = pageTarget(path);
  if (!MARKETING.test(path) && !page) return null;
  const host = String(req.headers["x-forwarded-host"] || req.headers.host || "").split(",")[0].trim().toLowerCase().replace(/:\d+$/, "");
  const search = (req.url || "").includes("?") ? (req.url || "").slice((req.url || "").indexOf("?")) : "";
  const clean = CLEAN_PATHS.get(path) || (page && page !== path ? page : undefined);
  if (CANONICAL_HOST.test(host)) {
    const proto = String(req.headers["x-forwarded-proto"] || "https").split(",")[0].trim();
    if (host !== "aurasolve.io" || proto === "http") return `https://aurasolve.io${clean || req.url || "/"}${clean ? search : ""}`;
  }
  return clean ? clean + search : null;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", chunk => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(new Error("Request body too large."));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

async function handleRequest(req, res) {
  const origin = req.headers.origin;
  const trusted = originAllowed(origin);
  if (origin && trusted && origin !== "null") {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, X-AuraSolve-Key, X-AuraSolve-Session");
  }
  res.setHeader("X-Content-Type-Options", "nosniff");

  if (req.method === "OPTIONS") {
    res.writeHead(204);
    res.end();
    return;
  }

  let path;
  try {
    path = decodeURIComponent(req.url?.split("?")[0] || "/");
  } catch {
    sendJson(res, 400, {error: "Invalid request path."});
    return;
  }

  if (req.method === "GET" || req.method === "HEAD") {
    const moved = canonicalRedirect(req, path);
    if (moved) {
      res.writeHead(301, {"Location": moved, "Cache-Control": "public, max-age=3600"});
      res.end();
      return;
    }
    const query = queryOf(req);
    let email = readSession(readCookie(req, "aura_session"));
    if (path === "/account" && query.get("checkout") === "complete") {
      if (email) accountCache.delete(email);
      const sessionId = query.get("session_id") || "";
      // Extension-initiated checkout lands here without necessarily having a web cookie.
      // Verify the completed Stripe Checkout Session so the user sees their active Pro page right away.
      if (!email && paywallEnabled() && typeof stripe.checkoutSession === "function" && /^cs_[A-Za-z0-9_]{10,200}$/.test(sessionId)) {
        try {
          const checkout = await stripe.checkoutSession(sessionId);
          const paidEmail = normalizeEmail(checkout?.client_reference_id || checkout?.customer_details?.email);
          if (paidEmail && (checkout?.status === "complete" || checkout?.payment_status === "paid")) {
            accountCache.delete(paidEmail);
            redirect(res, "/account?checkout=complete", [sessionCookie(req, issueSession(paidEmail))]);
            return;
          }
        } catch {}
      }
    }
    if(path==='/start') {
      if(!email){redirect(res,'/login?next=/start');return;}
      try{const account=paywallEnabled()?await loadAccount(email,true):null;redirect(res,!paywallEnabled() || account?.paid || account?.freeLeft > 0?'/account':'/pay');}
      catch{redirect(res,'/account');}
      return;
    }
    if(['/account','/account.html','/pay','/pay.html'].includes(path) && !email) {
      redirect(res,'/login?next='+encodeURIComponent(path.replace('.html','')));return;
    }
    if(['/login','/login.html'].includes(path) && email) {
      if(!query.has('reset') && !query.has('state') && !query.has('challenge') && !query.has('error')) {
        redirect(res,safeReturnPath(query.get('next')) || '/start');return;
      }
    }
    const content = await pagesResponse(path);
    if (content) { sendBlogPage(req, res, content); return; }
    const blog = await blogResponse(path, query);
    if (blog) { sendBlogPage(req, res, blog); return; }
    const exact = publicFiles.get(path);
    const asset = exact || resolveDocsAsset(path);
    if (asset) {
      try {
        await sendPublicFile(req, res, asset);
      } catch {
        if (!exact && asset.type.startsWith("text/html")) sendNotFoundPage(req, res);
        else sendJson(res, exact ? 500 : 404, {error: exact ? "Landing page unavailable" : "Not found"});
      }
      return;
    }
  }

  if (path === "/api/v1/stripe/webhook" && req.method === "POST") {
    const raw = await readBody(req);
    const secret = process.env.STRIPE_WEBHOOK_SECRET?.trim();
    if (!secret) { sendJson(res, 503, {error: "Stripe webhook secret is not configured."}); return; }
    const event = verifyStripeEvent(raw, req.headers["stripe-signature"], secret);
    if (!event?.type) { sendJson(res, 400, {error: "Invalid Stripe signature."}); return; }
    const refresh = new Set([
      "checkout.session.completed",
      "checkout.session.async_payment_succeeded",
      "checkout.session.async_payment_failed",
      "customer.subscription.created",
      "customer.subscription.updated",
      "customer.subscription.deleted",
      "customer.subscription.paused",
      "customer.subscription.resumed",
      "invoice.paid",
      "invoice.payment_failed",
      "charge.dispute.created",
      "charge.refunded",
      "radar.early_fraud_warning.created",
    ]);
    const unpaidCheckout = event.type === "checkout.session.completed" && event.data?.object?.payment_status === "unpaid";
    if (refresh.has(event.type) && !unpaidCheckout) accountCache.clear();
    sendJson(res, 200, {received: true});
    return;
  }

  if (path === "/billing/done" && req.method === "GET") {
    redirect(res,'/account?checkout=complete');
    return;
  }
  if (path === "/billing/cancelled" && req.method === "GET") {
    redirect(res,'/account');
    return;
  }

  if (path === "/api/v1/health" && req.method === "GET") {
    sendJson(res, 200, {
      ok: true,
      service: "aurasolve",
      version: BUILD_VERSION,
      model: pickModel(),
      provider: aiProvider(),
      keyConfigured: Boolean(aiApiKey()),
      signIn: {password: Boolean(process.env.DATABASE_URL?.trim()), google: googleConfigured()},
      // Prompts, model routing, and answer checks live here. Push to main to
      // change them on Railway without a Chrome Web Store resubmission.
      answering: "server",
    });
    return;
  }

  if (path === "/api/v1/stats/pageview" && req.method === "POST") {
    if (!pageviewsPerIp(clientIp(req))) { sendJson(res, 429, {error: "Too many requests."}); return; }
    try { await stats.recordPageview(); } catch {}
    sendJson(res, 200, {ok: true});
    return;
  }

  if (path === "/api/v1/admin/metrics" && req.method === "GET") {
    const email = readSession(readCookie(req, "aura_session"));
    if (!email) { sendJson(res, 401, {error: "Sign in first.", code: "signin"}); return; }
    if (!adminEmails().length) {
      sendJson(res, 403, {error: "Set ADMIN_EMAILS on Railway to unlock the metrics page.", code: "admin_unset"});
      return;
    }
    if (!isAdminEmail(email)) { sendJson(res, 403, {error: "This account can’t view metrics.", code: "forbidden"}); return; }
    const days = Math.min(Math.max(Number(queryOf(req).get("days")) || 30, 1), 90);
    let local;
    try { local = await stats.summary({days}); }
    catch { local = {pageviews: {last24h: 0, allTime: 0, today: 0, last7: 0, last30: 0, series: []}, openai: {spendUsd: 0, calls: 0, inputTokens: 0, outputTokens: 0, byModel: [], series: []}}; }
    let accounts = {total: 0, google: 0, password: 0, signedInToday: 0, signedIn7d: 0};
    let recent = [];
    try {
      if (users.accountStats) accounts = await users.accountStats();
      if (users.listAccounts) recent = await users.listAccounts({limit: 40});
    } catch {}
    let posthog = null;
    const personalKey = process.env.POSTHOG_PERSONAL_API_KEY?.trim();
    const projectId = process.env.POSTHOG_PROJECT_ID?.trim() || "741977";
    if (personalKey) {
      try {
        posthog = await queryPosthogOverview({
          personalKey,
          projectId,
          host: process.env.POSTHOG_HOST?.trim(),
          days,
        });
      } catch (error) {
        posthog = {error: error instanceof Error ? error.message : "PostHog query failed."};
      }
    }
    sendJson(res, 200, {
      viewer: email,
      days,
      pageviews: local.pageviews,
      openai: local.openai,
      accounts: {...accounts, recent},
      posthog,
      sources: {
        local: true,
        posthog: Boolean(personalKey),
        adminConfigured: true,
      },
    });
    return;
  }

  const webLogin = WEB_LOGIN.has(path);
  const ownSite = req.headers.origin === requestOrigin(req);
  if (path.startsWith("/api/") && req.method === "POST" && !trusted && !(webLogin && ownSite)) {
    sendJson(res, 403, {error: "Not allowed."});
    return;
  }

  if (path === "/api/v1/install" && req.method === "POST") {
    if (!installsPerIp(clientIp(req))) {
      sendJson(res, 429, {error: "Too many new installs from this network. Try again later."});
      return;
    }
    try {
      sendJson(res, 200, issueToken());
    } catch {
      sendJson(res, 503, {error: "AuraSolve Cloud is not ready. Try again in a minute."});
    }
    return;
  }

  if (path === "/api/v1/billing/config" && req.method === "GET") {
    sendJson(res, 200, {publishableKey: process.env.STRIPE_PUBLISHABLE_KEY?.trim() || ""});
    return;
  }

  if (path === "/api/v1/plans" && req.method === "GET") {
    sendJson(res, 200, {paywall: paywallEnabled(), freeTotal: freeSolves(), plans: Object.entries(PLANS).map(([id, plan]) => ({id, title: plan.title, price: plan.price, then: plan.then}))});
    return;
  }

  if (path === "/api/v1/auth/session" && req.method === "GET") {
    const email = readSession(readCookie(req, "aura_session"));
    if (!email) { sendJson(res, 200, {signedIn: false, paywall: paywallEnabled()}); return; }
    if (!paywallEnabled()) { sendJson(res, 200, {signedIn: true, email, paywall: false, paid: true}); return; }
    try {
      const account = await loadAccount(email, true);
      sendJson(res, 200, {signedIn: true, email, ...publicAccount(account)});
    } catch {
      sendJson(res, 503, {signedIn: true, email, error:"We couldn't check your plan. Please try again."});
    }
    return;
  }

  if(path==='/api/v1/auth/web/portal' && req.method==='POST') {
    const email=readSession(readCookie(req,'aura_session'));
    if(!email){sendJson(res,401,{error:'Sign in first.'});return;}
    if(!paywallEnabled()){sendJson(res,400,{error:'No subscription to manage.'});return;}
    if(!billingPerIp(clientIp(req))){sendJson(res,429,{error:'Too many requests. Try again in a minute.'});return;}
    try{
      const account=await loadAccount(email,true);
      if(account.comped){sendJson(res,400,{error:'This account is comped. There is no Stripe subscription to manage.'});return;}
      sendJson(res,200,{url:await stripe.portal(account,publicBase(req))});
    }
    catch{sendJson(res,503,{error:'Billing is unavailable right now. Please try again.'});}
    return;
  }

  if (path === "/api/v1/auth/web/checkout" && req.method === "POST") {
    const email = readSession(readCookie(req, "aura_session"));
    if (!email) { sendJson(res, 401, {error: "Sign in first."}); return; }
    if (!paywallEnabled()) { sendJson(res, 400, {error: "Plans aren't available yet."}); return; }
    if (!billingPerIp(clientIp(req))) { sendJson(res, 429, {error: "Too many requests. Try again in a minute."}); return; }
    const payload = await readJson(req, res);
    if (!payload) return;
    try {
      const account = await loadAccount(email, true);
      if (account.paid) { sendJson(res, 409, {error: "You already have a plan.", paid: true}); return; }
      const plan = PLANS[payload.plan] ? payload.plan : "weekly";
      sendJson(res, 200, {url: await stripe.checkout(account, plan, publicBase(req))});
    } catch (error) {
      sendJson(res, error.status === 400 ? 400 : 502, {error: error.status === 400 ? error.message : "Checkout is unavailable right now. Try again in a minute."});
    }
    return;
  }

  if (path === "/api/v1/auth/web/start" && req.method === "POST") {
    const payload = await readJson(req, res);
    if (!payload) return;
    const email = normalizeEmail(payload.email);
    if (!email) { sendJson(res, 400, {error: "Enter a valid email address."}); return; }
    if (!codesPerIp(clientIp(req)) || !codesPerEmail(email)) { sendJson(res, 429, {error: "Too many codes requested. Wait a bit and try again."}); return; }
    const {code, challenge} = createChallenge(email);
    try { await mailer(email, code); }
    catch (error) { sendJson(res, error.status || 502, {error: error.message}); return; }
    sendJson(res, 200, {challenge});
    return;
  }

  if (path === "/api/v1/auth/web/verify" && req.method === "POST") {
    const payload = await readJson(req, res);
    if (!payload) return;
    if (typeof payload.challenge !== "string" || !guessesPerChallenge(payload.challenge.slice(-43))) { sendJson(res, 429, {error: "Too many tries. Request a new code."}); return; }
    const email = checkChallenge(payload.challenge, payload.code);
    if (!email) { sendJson(res, 400, {error: "That code is wrong or expired."}); return; }
    await recordLoginSafe(email, "code");
    sendJson(res, 200, {ok: true, email}, {"Set-Cookie": sessionCookie(req, issueSession(email))});
    return;
  }

  if (path === "/api/v1/auth/web/logout" && req.method === "POST") {
    sendJson(res, 200, {ok: true}, {"Set-Cookie": sessionCookie(req, "")});
    return;
  }

  if (path === "/api/v1/auth/web/register/start" && req.method === "POST") {
    const payload = await readJson(req, res);
    if (!payload) return;
    const email = normalizeEmail(payload.email);
    if (!email) { sendJson(res, 400, {error: "Enter a valid email address."}); return; }
    if (!codesPerIp(clientIp(req)) || !codesPerEmail(email)) { sendJson(res, 429, {error: "Too many codes requested. Wait a bit and try again."}); return; }
    const existing = await users.getByEmail(email);
    if (existing?.passwordHash) { sendJson(res, 409, {error: "An account with that email already exists. Sign in."}); return; }
    if (existing?.googleSub) { sendJson(res, 409, {error: "That email uses Google. Continue with Google."}); return; }
    const {code, challenge} = createChallenge(email);
    try { await mailer(email, code); }
    catch (error) { sendJson(res, error.status || 502, {error: error.message}); return; }
    sendJson(res, 200, {challenge});
    return;
  }

  if (path === "/api/v1/auth/web/register/code" && req.method === "POST") {
    const payload = await readJson(req, res);
    if (!payload) return;
    if (typeof payload.challenge !== "string" || !guessesPerChallenge(payload.challenge.slice(-43))) { sendJson(res, 429, {error: "Too many tries. Request a new code."}); return; }
    const email = checkChallenge(payload.challenge, payload.code);
    if (!email) { sendJson(res, 400, {error: "That code is wrong or expired."}); return; }
    const existing = await users.getByEmail(email);
    if (existing?.passwordHash) { sendJson(res, 409, {error: "An account with that email already exists. Sign in."}); return; }
    if (existing?.googleSub) { sendJson(res, 409, {error: "That email uses Google. Continue with Google."}); return; }
    sendJson(res, 200, {ok: true, email, signup: issueSignup(email)});
    return;
  }

  if ((path === "/api/v1/auth/web/register" || path === "/api/v1/auth/web/login") && req.method === "POST") {
    const payload = await readJson(req, res);
    if (!payload) return;
    const creating = path.endsWith("/register");
    const email = creating ? readSignup(payload.signup) : normalizeEmail(payload.email);
    if (!email || (creating ? !passwordOk(payload.password) : typeof payload.password !== "string" || !payload.password || payload.password.length > 200)) {
      sendJson(res, 400, {error: creating ? (email ? passwordError(payload.password) : "Verify your email before choosing a password.") : "Wrong email or password."});
      return;
    }
    if (!loginsPerIp(clientIp(req)) || !loginsPerEmail(email)) {
      sendJson(res, 429, {error: "Too many sign-in attempts. Wait a bit and try again."});
      return;
    }
    const existing = await users.getByEmail(email);
    const passwordMatches = await verifyPassword(payload.password, existing?.passwordHash || await dummyPasswordHash);
    if (creating) {
      if (existing?.passwordHash) { sendJson(res, 409, {error: "An account with that email already exists. Sign in."}); return; }
      if (existing?.googleSub) { sendJson(res, 409, {error: "That email uses Google. Continue with Google."}); return; }
      try { await users.create({email, passwordHash: await hashPassword(payload.password)}); }
      catch (error) { sendJson(res, error.status || 500, {error: error.status === 409 ? "An account with that email already exists. Sign in." : "Couldn't create the account. Try again."}); return; }
    } else if (!existing?.passwordHash || !passwordMatches) {
      sendJson(res, 400, {error: existing?.googleSub && !existing.passwordHash ? "That email uses Google. Continue with Google." : "Wrong email or password."});
      return;
    }
    await recordLoginSafe(email, creating ? "register" : "password");
    sendJson(res, 200, {ok: true, email}, {"Set-Cookie": sessionCookie(req, issueSession(email))});
    return;
  }

  if (path === "/api/v1/auth/web/forgot" && req.method === "POST") {
    const payload = await readJson(req, res);
    if (!payload) return;
    const email = normalizeEmail(payload.email);
    if (!email) { sendJson(res, 400, {error: "Enter a valid email address."}); return; }
    if (!codesPerIp(clientIp(req)) || !codesPerEmail(email)) { sendJson(res, 429, {error: "Too many reset emails. Wait a bit and try again."}); return; }
    const existing = await users.getByEmail(email);
    if (existing?.passwordHash) {
      const nonce = randomNonce();
      await users.setResetNonce(email, nonce);
      const link = `${publicBase(req)}/login?reset=${encodeURIComponent(issueReset(email, nonce))}`;
      try { await resetMailer(email, link); }
      catch (error) { sendJson(res, error.status || 502, {error: error.message}); return; }
    }
    sendJson(res, 200, {ok: true});
    return;
  }

  if (path === "/api/v1/auth/web/reset" && req.method === "POST") {
    const payload = await readJson(req, res);
    if (!payload) return;
    const parsed = readReset(payload.token);
    if (!parsed || !loginsPerIp(clientIp(req))) {
      sendJson(res, 400, {error: "That reset link is invalid or expired."});
      return;
    }
    if (!passwordOk(payload.password)) {
      sendJson(res, 400, {error: passwordError(payload.password)});
      return;
    }
    const existing = await users.getByEmail(parsed.email);
    if (!existing || !sameText(existing.resetNonce, parsed.nonce)) {
      sendJson(res, 400, {error: "That reset link is invalid or expired."});
      return;
    }
    await users.setPassword(parsed.email, await hashPassword(payload.password));
    await recordLoginSafe(parsed.email, "reset");
    sendJson(res, 200, {ok: true, email: parsed.email}, {"Set-Cookie": sessionCookie(req, issueSession(parsed.email))});
    return;
  }

  if (path === "/api/v1/auth/google" && req.method === "GET") {
    const query = queryOf(req);
    const extState = query.get("state") || "";
    const challenge = query.get("challenge") || "";
    const back = "/login?error=google";
    if (!googleConfigured()) { redirect(res, back); return; }
    if ((extState || challenge) && (!/^[A-Za-z0-9_-]{16,128}$/.test(extState) || !/^[A-Za-z0-9_-]{43}$/.test(challenge))) {
      redirect(res, back);
      return;
    }
    const nonce = randomNonce();
    const redirectUri = `${requestOrigin(req)}/api/v1/auth/google/callback`;
    redirect(res, googleStartUrl({redirectUri, state: nonce}), [oauthCookie(req, issueOauth({nonce, extState, challenge, next:safeReturnPath(query.get('next'))}))]);
    return;
  }

  if (path === "/api/v1/auth/google/callback" && req.method === "GET") {
    const query = queryOf(req);
    const saved = readOauth(readCookie(req, "aura_oauth"));
    const fail = code => {
      const back=new URLSearchParams({error:code});
      if(saved?.extState && saved?.challenge){back.set('state',saved.extState);back.set('challenge',saved.challenge);}
      if(saved?.next)back.set('next',safeReturnPath(saved.next));
      redirect(res,`/login?${back}`,[oauthCookie(req,'')]);
    };
    if (!saved || !sameText(saved.nonce, query.get("state") || "")) { fail("google"); return; }
    if (query.get("error")) { fail(query.get("error") === "access_denied" ? "google_denied" : "google"); return; }
    const redirectUri = `${requestOrigin(req)}/api/v1/auth/google/callback`;
    let identity;
    try { identity = await googleIdentity(query.get("code") || "", redirectUri, googleFetcher); }
    catch { fail("google"); return; }
    const email = normalizeEmail(identity?.email);
    const sub = typeof identity?.sub === "string" ? identity.sub.slice(0, 255) : "";
    if (!sub || !email || identity.email_verified !== true) { fail("google_unverified"); return; }
    let accountEmail = email;
    try {
      const byGoogle = await users.getByGoogle(sub);
      if (byGoogle) accountEmail = byGoogle.email;
      else {
        const existing = await users.getByEmail(email);
        if (existing?.passwordHash) { fail("google_linked"); return; }
        if (existing?.googleSub && existing.googleSub !== sub) { fail("google_used"); return; }
        if (existing) await users.linkGoogle(email, sub);
        else await users.create({email, googleSub: sub});
      }
    } catch { fail("google"); return; }
    const next = saved.extState && saved.challenge
      ? `/login?state=${encodeURIComponent(saved.extState)}&challenge=${encodeURIComponent(saved.challenge)}&signed_in=google`
      : safeReturnPath(saved.next) || '/start';
    await recordLoginSafe(accountEmail, "google");
    redirect(res, next, [sessionCookie(req, issueSession(accountEmail)), oauthCookie(req, "")]);
    return;
  }

  if (path === "/api/v1/auth/handoff" && req.method === "POST") {
    const payload = await readJson(req, res);
    if (!payload) return;
    const email = readSession(readCookie(req, "aura_session"));
    const challenge = String(payload.challenge || "");
    if (!email) { sendJson(res, 401, {error: "Sign in first."}); return; }
    if (!/^[A-Za-z0-9_-]{43}$/.test(challenge)) { sendJson(res, 400, {error: "That login link is invalid. Start again from AuraSolve."}); return; }
    sendJson(res, 200, {handoff: issueHandoff(email, challenge)});
    return;
  }

  if (path === "/api/v1/auth/redeem" && req.method === "POST") {
    if (!authorize(req, res)) return;
    const payload = await readJson(req, res);
    if (!payload) return;
    const handoff = readHandoff(payload.handoff, payload.verifier);
    if (!handoff || !takeHandoff(handoff.id, handoff.expires)) { sendJson(res, 400, {error: "That sign-in expired. Press Log in again."}); return; }
    let account = null;
    if (paywallEnabled()) {
      try { account = await loadAccount(handoff.email, true); }
      catch { sendJson(res, 503, {error: "Signed in, but AuraSolve couldn't load your plan. Try again in a minute."}); return; }
    }
    sendJson(res, 200, {session: issueSession(handoff.email), account: account ? publicAccount(account) : {paywall: false, signedIn: true, email: handoff.email}});
    return;
  }

  if (path === "/api/v1/auth/start" && req.method === "POST") {
    if (!authorize(req, res)) return;
    const payload = await readJson(req, res);
    if (!payload) return;
    const email = normalizeEmail(payload.email);
    if (!email) { sendJson(res, 400, {error: "Enter a valid email address."}); return; }
    if (!codesPerIp(clientIp(req)) || !codesPerEmail(email)) { sendJson(res, 429, {error: "Too many codes requested. Wait a bit and try again."}); return; }
    const {code, challenge} = createChallenge(email);
    try { await mailer(email, code); }
    catch (error) { sendJson(res, error.status || 502, {error: error.message}); return; }
    sendJson(res, 200, {challenge});
    return;
  }

  if (path === "/api/v1/auth/verify" && req.method === "POST") {
    if (!authorize(req, res)) return;
    const payload = await readJson(req, res);
    if (!payload) return;
    if (typeof payload.challenge !== "string" || !guessesPerChallenge(payload.challenge.slice(-43))) { sendJson(res, 429, {error: "Too many tries. Request a new code."}); return; }
    const email = checkChallenge(payload.challenge, payload.code);
    if (!email) { sendJson(res, 400, {error: "That code is wrong or expired."}); return; }
    let account = null;
    if (paywallEnabled()) {
      try { account = await loadAccount(email, true); }
      catch { sendJson(res, 503, {error: "Signed in, but AuraSolve couldn't load your plan. Try again in a minute."}); return; }
    }
    sendJson(res, 200, {session: issueSession(email), account: account ? publicAccount(account) : {paywall: false, signedIn: true, email}});
    return;
  }

  if (path === "/api/v1/account" && req.method === "POST") {
    if (!authorize(req, res)) return;
    const email = readSession(req.headers["x-aurasolve-session"]);
    if (!email) { sendJson(res, 200, publicAccount(null)); return; }
    if (!paywallEnabled()) { sendJson(res, 200, {paywall: false, signedIn: true, email}); return; }
    try { sendJson(res, 200, publicAccount(await loadAccount(email, true))); }
    catch { sendJson(res, 503, {error: "AuraSolve couldn't load your plan. Try again in a minute."}); }
    return;
  }

  if ((path === "/api/v1/checkout" || path === "/api/v1/portal") && req.method === "POST") {
    if (!authorize(req, res)) return;
    if (!billingPerIp(clientIp(req))) { sendJson(res, 429, {error: "Too many requests. Try again in a minute."}); return; }
    const payload = await readJson(req, res);
    if (!payload) return;
    if (!paywallEnabled()) { sendJson(res, 400, {error: "Plans aren't available yet. Everything is unlocked for now."}); return; }
    const email = readSession(req.headers["x-aurasolve-session"]);
    if (!email) { sendJson(res, 401, {code: "signin", error: "Sign in first."}); return; }
    try {
      const account = await loadAccount(email, true);
      if (path === "/api/v1/checkout") {
        if (account.paid) { sendJson(res, 409, {paid: true, error: account.comped ? "This account already has Pro." : "You already have a plan. Use Manage subscription to change it."}); return; }
        const plan = PLANS[payload.plan] ? payload.plan : "weekly";
        sendJson(res, 200, {url: await stripe.checkout(account, plan, publicBase(req))});
      } else if (account.comped) {
        sendJson(res, 400, {error: "This account is comped. There is no Stripe subscription to manage."});
      } else {
        sendJson(res, 200, {url: await stripe.portal(account, publicBase(req))});
      }
    } catch (error) {
      sendJson(res, error.status === 400 ? 400 : 502, {error: error.status === 400 ? error.message : "Checkout is unavailable right now. Try again in a minute."});
    }
    return;
  }

  if ((path === "/api/v1/sites/lookup" || path === "/api/v1/sites/learn") && req.method === "POST") {
    if (!authorize(req, res)) return;
    const payload = await readJson(req, res);
    if (!payload) return;
    const email = readSession(req.headers["x-aurasolve-session"]);
    if (!email) { sendJson(res, 401, {code: "signin", error: "Sign in first."}); return; }
    const host = readHost(payload.host);
    if (!host) { sendJson(res, 400, {error: "Missing site."}); return; }
    try {
      if (path === "/api/v1/sites/lookup") { sendJson(res, 200, {recipes: await recipes.list(host, accountId(email))}); return; }
      const recipe = readRecipe(payload.recipe);
      if (!recipe || typeof payload.ok !== "boolean") { sendJson(res, 400, {error: "Invalid site layout."}); return; }
      if (!learnsPerAccount(email)) { sendJson(res, 429, {error: BUSY}); return; }
      await recipes.vote(host, accountId(email), recipe, payload.ok);
      sendJson(res, 200, {saved: true});
    } catch { sendJson(res, 503, {error: "AuraSolve couldn't reach its site list. Try again in a minute."}); }
    return;
  }

  if (path === "/api/v1/solve" && req.method === "POST") {
    const install = authorize(req, res);
    if (!install) return;

    const payload = await readJson(req, res);
    if (!payload) return;
    const {mode, snapshot, model, effort} = payload;
    if (!["explain", "field", "autopilot"].includes(mode) || !snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) {
      sendJson(res, 400, {error: "Missing mode or snapshot."});
      return;
    }

    const grant = await entitle(req, res);
    if (!grant) return;
    if (!allowQuestions(install, res, 1)) return;

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 180_000);
    res.on("close", () => { if (!res.writableEnded) controller.abort(); });

    try {
      const solution = await solveWithOpenAI(snapshot, mode, typeof model === "string" ? model : undefined, controller.signal, effort);
      await spendFree(grant);
      sendJson(res, 200, {solution});
    } catch (error) {
      const message = error.name === "AbortError" ? "Request timed out." : error.message;
      sendJson(res, 502, {error: message});
    } finally {
      clearTimeout(timeout);
    }
    return;
  }

  if (path === "/api/v1/form" && req.method === "POST") {
    const install = authorize(req, res);
    if (!install) return;
    const payload = await readJson(req, res);
    if (!payload) return;
    const kind = FORM_KINDS.includes(payload.kind) ? payload.kind : null;
    const title = String(payload.title || "").slice(0, 4000);
    const options = Array.isArray(payload.options) ? [...new Set(payload.options.map(value => String(value).slice(0, 500)).filter(Boolean))].slice(0, 60) : [];
    const rows = Array.isArray(payload.rows) ? [...new Set(payload.rows.map(value => String(value).slice(0, 500)).filter(Boolean))].slice(0, 40) : [];
    const images = Array.isArray(payload.images) ? payload.images.slice(0, 10).map(item => ({label: String(item?.label || "").slice(0, 200), image: typeof item?.image === "string" ? item.image : ""})).filter(item => item.image) : [];
    const needsOptions = ["radio", "checkbox", "dropdown", "grid", "checkgrid"].includes(kind);
    if (!kind || !title.trim() || (needsOptions && !options.length) || (["grid", "checkgrid"].includes(kind) && !rows.length)) { sendJson(res, 400, {error: "That question type isn't supported yet."}); return; }
    const grant = await entitle(req, res);
    if (!grant) return;
    if (!allowQuestions(install, res, 1)) return;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 90_000);
    res.on("close", () => { if (!res.writableEnded) controller.abort(); });
    try {
      const answer = await answerFormQuestion({kind, title, description: String(payload.description || "").slice(0, 4000), options, rows, images, image: payload.image}, controller.signal);
      await spendFree(grant);
      sendJson(res, 200, {answer});
    } catch (error) {
      sendJson(res, 502, {error: error.name === "AbortError" ? "Request timed out." : error.message});
    } finally {
      clearTimeout(timeout);
    }
    return;
  }

  if (path === "/api/v1/quiz" && req.method === "POST") {
    const install = authorize(req, res);
    if (!install) return;
    const payload = await readJson(req, res);
    if (!payload) return;
    const questions = (Array.isArray(payload.questions) ? payload.questions : []).slice(0, 40).map((question, index) => ({
      id: String(question?.id || index).slice(0, 40),
      kind: String(question?.kind || "text").slice(0, 20),
      title: String(question?.title || "").slice(0, 2000),
      options: Array.isArray(question?.options) ? question.options.map(value => String(value).slice(0, 300)).filter(Boolean).slice(0, 40) : [],
      blanks: Array.isArray(question?.blanks) ? question.blanks.slice(0, 12).map(blank => ({
        label: String(blank?.label || "").slice(0, 200),
        options: Array.isArray(blank?.options) ? blank.options.map(value => String(value).slice(0, 200)).filter(Boolean).slice(0, 30) : [],
      })) : [],
      images: Array.isArray(question?.images) ? question.images.slice(0, 4).map(item => ({
        label: String(item?.label || "Equation").slice(0, 80),
        image: typeof item?.image === "string" ? item.image : "",
      })).filter(item => item.image) : [],
    })).filter(question => question.title.trim());
    if (!questions.length) { sendJson(res, 400, {error: "No quiz questions to answer."}); return; }
    const grant = await entitle(req, res, questions.length);
    if (!grant) return;
    if (!allowQuestions(install, res, questions.length)) return;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 120_000);
    res.on("close", () => { if (!res.writableEnded) controller.abort(); });
    try {
      const answers = await answerQuiz(questions, controller.signal, {strong: Boolean(payload.strong)});
      await spendFree(grant);
      sendJson(res, 200, {answers});
    } catch (error) {
      sendJson(res, 502, {error: error.name === "AbortError" ? "Request timed out." : error.message});
    } finally {
      clearTimeout(timeout);
    }
    return;
  }

  if (path === "/api/v1/ask" && req.method === "POST") {
    if (!authorize(req, res)) return;
    let payload;
    try {
      payload = JSON.parse(await readBody(req));
    } catch {
      sendJson(res, 400, {error: "Invalid JSON body."});
      return;
    }
    if (!Array.isArray(payload?.messages) || !payload.messages.length || payload.messages.length > 40) {
      sendJson(res, 400, {error: "Missing messages."});
      return;
    }
    const grant = await entitle(req, res);
    if (!grant) return;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 120_000);
    res.on("close", () => { if (!res.writableEnded) controller.abort(); });
    try {
      const reply = await askOpenAI({messages: payload.messages, image: payload.image, solve: payload.solve === true, effort: typeof payload.effort === "string" ? payload.effort : undefined}, controller.signal);
      await spendFree(grant);
      sendJson(res, 200, {reply});
    } catch (error) {
      sendJson(res, 502, {error: error.name === "AbortError" ? "Request timed out." : error.message});
    } finally {
      clearTimeout(timeout);
    }
    return;
  }

  if ((req.method === "GET" || req.method === "HEAD") && !path.startsWith("/api/") && !nodePath.extname(path)) { sendNotFoundPage(req, res); return; }
  sendJson(res, 404, {error: "Not found"});
}

export function createServer() {
  return http.createServer((req, res) => {
    handleRequest(req, res).catch(() => {
      // Never log request bodies, screenshots, credentials, or provider responses.
      console.error("AuraSolve request failed unexpectedly.");
      if (!res.headersSent && !res.destroyed) {
        sendJson(res, 500, {error: "AuraSolve encountered an unexpected error. Try again."});
      } else if (!res.destroyed) {
        res.end();
      }
    });
  });
}

if (process.argv[1] && nodePath.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  openUsers().then(() => {
    createServer().listen(PORT, "0.0.0.0", () => {
      console.log(`AuraSolve API listening on 0.0.0.0:${PORT}`);
    });
    const stop = async () => {
      await shutdownPosthog();
      process.exit(0);
    };
    process.on("SIGTERM", stop);
    process.on("SIGINT", stop);
  }).catch(error => {
    console.error(`AuraSolve couldn't open the account database. ${error instanceof Error ? error.message : ""}`);
    process.exit(1);
  });
}
