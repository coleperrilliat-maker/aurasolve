import {siteLookup, siteReport} from './api.js';
import {builtInSite, readHost, readRecipe, recipeKey} from '../shared/site-recipe.js';

// Layouts this account has learned, plus ones other accounts shared for the
// same site. Kept on the device so each site is looked up at most once a day.
export const SITES_KEY = 'siteRecipes';
const FRESH = 24 * 60 * 60_000;
const REPORT_EVERY = 7 * 24 * 60 * 60_000;
const MAX_SITES = 200;
let chain = Promise.resolve();
const readSites = async () => (await chrome.storage.local.get(SITES_KEY))[SITES_KEY] || {};
function update(change) {
  const run = chain.then(async () => {
    const sites = await readSites();
    change(sites);
    const kept = Object.entries(sites).sort((a, b) => (b[1].at || 0) - (a[1].at || 0)).slice(0, MAX_SITES);
    await chrome.storage.local.set({[SITES_KEY]: Object.fromEntries(kept)});
  });
  chain = run.catch(() => {});
  return run;
}
export const siteHost = url => {
  try {
    const parsed = new URL(url);
    return /^https?:$/.test(parsed.protocol) && !builtInSite(parsed.hostname) ? readHost(parsed.hostname) : null;
  } catch { return null; }
};
export async function recipesFor(host) {
  if (!host) return [];
  const saved = (await readSites())[host];
  if (saved?.looked && Date.now() - saved.looked < FRESH) return saved.recipes;
  let shared;
  try { shared = (await siteLookup(host)).map(readRecipe).filter(Boolean).slice(0, 5); }
  catch { return saved?.recipes || []; }
  await update(sites => { sites[host] = {...sites[host], recipes: shared, at: Date.now(), looked: Date.now()}; });
  return shared;
}
export async function siteResult(host, value, ok) {
  const recipe = readRecipe(value);
  if (!host || !recipe) return;
  const key = recipeKey(recipe), stamp = `${ok ? '+' : '-'}${key}`;
  let report = false;
  await update(sites => {
    const site = sites[host] || {recipes: []};
    const others = (site.recipes || []).filter(item => recipeKey(item) !== key);
    const sent = site.sent || {};
    report = !(Date.now() - (sent[stamp] || 0) < REPORT_EVERY);
    sites[host] = {...site, recipes: ok ? [recipe, ...others].slice(0, 5) : others, at: Date.now(), sent: report ? {[stamp]: Date.now()} : sent};
  });
  if (report) await siteReport(host, recipe, ok).catch(() => {});
}
export const forgetSites = () => chrome.storage.local.remove(SITES_KEY);
