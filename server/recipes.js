import crypto from "node:crypto";
import pg from "pg";
import {recipeKey} from "../src/shared/site-recipe.js";

// Votes are stored under a keyed hash, so the table never pairs an email
// address with the sites that account uses.
export function accountId(email) {
  const key = process.env.INSTALL_SECRET || process.env.OPENAI_API_KEY || process.env.DEEPSEEK_API_KEY || "aurasolve-local";
  return crypto.createHmac("sha256", `aurasolve-sites:${key}`).update(String(email)).digest("hex").slice(0, 32);
}
const LIMIT = 5;

export async function createPostgresRecipes(connectionString) {
  const internal = /railway\.internal|localhost|127\.0\.0\.1/.test(connectionString);
  const pool = new pg.Pool({connectionString, max: 3, ssl: internal ? false : {rejectUnauthorized: false}});
  await pool.query(`create table if not exists site_recipes (
    host text not null,
    recipe_key text not null,
    account text not null,
    recipe jsonb not null,
    ok boolean not null,
    updated_at timestamptz not null default now(),
    primary key (host, recipe_key, account)
  )`);
  return {
    async list(host, account) {
      return (await pool.query(
        `select (array_agg(recipe))[1] as recipe
         from site_recipes where host = $1
         group by recipe_key
         having coalesce(bool_or(ok) filter (where account = $2), count(*) filter (where ok) > count(*) filter (where not ok))
         order by coalesce(bool_or(ok) filter (where account = $2), false) desc,
           count(*) filter (where ok) - count(*) filter (where not ok) desc, max(updated_at) desc
         limit ${LIMIT}`,
        [host, account],
      )).rows.map(row => row.recipe);
    },
    async vote(host, account, recipe, ok) {
      await pool.query(
        `insert into site_recipes (host, recipe_key, account, recipe, ok) values ($1, $2, $3, $4, $5)
         on conflict (host, recipe_key, account) do update set ok = excluded.ok, updated_at = now()`,
        [host, recipeKey(recipe), account, JSON.stringify(recipe), ok],
      );
    },
  };
}

export function createMemoryRecipes() {
  const votes = new Map();
  let clock = 0;
  return {
    async list(host, account) {
      const groups = new Map();
      for (const vote of votes.values()) {
        if (vote.host !== host) continue;
        const key = recipeKey(vote.recipe);
        const group = groups.get(key) || {recipe: vote.recipe, score: 0, own: null, at: 0};
        group.score += vote.ok ? 1 : -1;
        group.at = Math.max(group.at, vote.at);
        if (vote.account === account) group.own = vote.ok;
        groups.set(key, group);
      }
      return [...groups.values()].filter(group => group.own ?? group.score > 0)
        .sort((a, b) => Boolean(b.own) - Boolean(a.own) || b.score - a.score || b.at - a.at)
        .slice(0, LIMIT).map(group => group.recipe);
    },
    async vote(host, account, recipe, ok) {
      votes.set(`${host}\n${recipeKey(recipe)}\n${account}`, {host, account, recipe, ok, at: ++clock});
    },
  };
}
