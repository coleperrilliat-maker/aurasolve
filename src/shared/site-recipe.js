// A site recipe is the layout of a page's answer choices: tag, class and role
// names only. Recipes are shared between accounts, so the server and the
// extension both check them against this strict grammar before use.
const SELECTOR = /^[a-z][a-z0-9-]{0,30}(?:\.[A-Za-z][\w-]{1,39}){0,4}(?:\[(?:role|type)="[a-z]{1,20}"\])?$/;
const specific = selector => /[.[]/.test(selector || '');
export function readRecipe(value) {
  if (!value || typeof value !== 'object' || value.v !== 1) return null;
  const {choice} = value;
  const list = value.list ?? null;
  if (typeof choice !== 'string' || !SELECTOR.test(choice)) return null;
  if (list !== null && (typeof list !== 'string' || !SELECTOR.test(list))) return null;
  if (!specific(choice) && !specific(list)) return null;
  return {v: 1, list, choice};
}
export const recipeKey = recipe => `${recipe.list || ''}>${recipe.choice}`;
// Sites AuraSolve already reads directly.
export const builtInSite = host => /(^|\.)(instructure\.com|pearson\.com|pearsoncmg\.com|mypearson\.com|mathxl\.com|mymathlab\.com|pearsonmylabandmastering\.com|raydass\.com)$/i.test(host || '') || /^canvas\./i.test(host || '') || host === 'docs.google.com';
// Public hostnames only. Addresses on a private network are never sent.
export function readHost(value) {
  const host = String(value || '').toLowerCase();
  if (host.length > 200 || !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/.test(host)) return null;
  return /\.(?:local|internal|lan|home|corp|localhost|localdomain|intranet)$/.test(host) ? null : host;
}
