import crypto from "node:crypto";

// Stripe is the only store for accounts: one customer per email, the
// subscription on that customer, and the free-solve count in its metadata.
// Nothing about payments is kept on this server, so redeploys lose nothing.

export const PLANS = {
  weekly: {lookup: "aurasolve_weekly", amount: 899, interval: "week",
    title: "Pro", price: "$8.99/week", then: "Unlimited solves · Cancel anytime"},
  monthly: {lookup: "aurasolve_monthly", amount: 999, interval: "month", introCoupon: "aurasolve_first_month", introOff: 500,
    title: "Monthly", price: "$4.99 first month", then: "then $9.99/month"},
  yearly: {lookup: "aurasolve_yearly", amount: 4000, interval: "year",
    title: "Yearly", price: "$40.00/year", then: "about $0.11 a day"},
};
// Customer-facing Checkout code → 100% off forever (total due $0, no card required).
export const FREE_COUPON_ID = "aurasolve_free";
export const FREE_PROMO_CODE = "AURAFREE";
const PAID = new Set(["active", "trialing", "past_due"]);
const SESSION_DAYS = 90;
const CODE_MINUTES = 10;

export function paywallEnabled() {
  return Boolean(process.env.STRIPE_SECRET_KEY?.trim());
}
export function dayKey(now = Date.now()) {
  return new Date(now).toISOString().slice(0, 10);
}
export function freeSolves() {
  const value = Number(process.env.FREE_SOLVES);
  // Ten free questions every day, unless FREE_SOLVES overrides it.
  return Number.isInteger(value) && value >= 0 ? value : 10;
}
export function freeAllowance({used = 0, day = "", now = Date.now(), total = freeSolves()} = {}) {
  const today = dayKey(now);
  const consumed = day === today ? Math.max(0, Number(used) || 0) : 0;
  const date = new Date(now);
  const freeResetsAt = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + 1);
  return {
    freeDay: today,
    freeUsed: consumed,
    freeTotal: total,
    freeLeft: Math.max(0, total - consumed),
    freeResetsAt,
  };
}
export function upgradeMessage(account) {
  const total = account?.freeTotal || freeSolves();
  return `You've used your ${total} free questions for today. Upgrade to Pro for $8.99/week for unlimited questions, or come back tomorrow.`;
}

function secret() {
  const explicit = process.env.SESSION_SECRET?.trim() || process.env.INSTALL_SECRET?.trim();
  if (explicit) return explicit;
  const openai = process.env.OPENAI_API_KEY?.trim();
  if (!openai) throw new Error("Server signing secret is not configured.");
  return crypto.createHmac("sha256", "aurasolve-session-secret").update(openai).digest("hex");
}
const hmac = value => crypto.createHmac("sha256", secret()).update(value).digest("base64url");
const same = (a, b) => {
  const left = Buffer.from(String(a)), right = Buffer.from(String(b));
  return left.length === right.length && crypto.timingSafeEqual(left, right);
};

export function normalizeEmail(value) {
  const email = String(value || "").trim().toLowerCase();
  return email.length <= 200 && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) ? email : null;
}

/* ---------- Email sign-in codes ---------- */
// The challenge carries the email and expiry, signed together with the code,
// so the server never has to remember codes.
export function createChallenge(email, now = Date.now()) {
  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, "0");
  const expires = now + CODE_MINUTES * 60_000;
  const body = Buffer.from(JSON.stringify({email, expires})).toString("base64url");
  return {code, challenge: `${body}.${hmac(`code.${body}.${code}`)}`};
}
export function checkChallenge(challenge, code, now = Date.now()) {
  if (typeof challenge !== "string" || challenge.length > 600) return null;
  const [body, signature] = challenge.split(".");
  const clean = String(code || "").replace(/\D/g, "");
  if (!body || !signature || clean.length !== 6 || !same(signature, hmac(`code.${body}.${clean}`))) return null;
  try {
    const {email, expires} = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    return now < expires ? normalizeEmail(email) : null;
  } catch { return null; }
}

/* ---------- Sessions ---------- */
export function issueSession(email, now = Date.now()) {
  const body = Buffer.from(JSON.stringify({email, expires: now + SESSION_DAYS * 86_400_000})).toString("base64url");
  return `s1.${body}.${hmac(`session.${body}`)}`;
}
export function readSession(token, now = Date.now()) {
  if (typeof token !== "string" || token.length > 600) return null;
  const [version, body, signature] = token.split(".");
  if (version !== "s1" || !body || !signature || !same(signature, hmac(`session.${body}`))) return null;
  try {
    const {email, expires} = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    return now < expires ? normalizeEmail(email) : null;
  } catch { return null; }
}

// The browser page never receives the session. It gets a two-minute handoff
// that only the extension which started login can redeem, because only that
// extension knows the verifier whose hash was sent with the login.
const HANDOFF_MS = 2 * 60_000;
export function pkceChallenge(verifier) {
  return crypto.createHash("sha256").update(String(verifier)).digest("base64url");
}
export function issueHandoff(email, challenge, now = Date.now()) {
  const id = crypto.randomBytes(16).toString("base64url");
  const body = Buffer.from(JSON.stringify({email, challenge, id, expires: now + HANDOFF_MS})).toString("base64url");
  return `h1.${body}.${hmac(`handoff.${body}`)}`;
}
export function readHandoff(token, verifier, now = Date.now()) {
  if (typeof token !== "string" || token.length > 900 || typeof verifier !== "string" || verifier.length < 32 || verifier.length > 128) return null;
  const [version, body, signature] = token.split(".");
  if (version !== "h1" || !body || !signature || !same(signature, hmac(`handoff.${body}`))) return null;
  try {
    const data = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    const email = normalizeEmail(data.email);
    const expected = pkceChallenge(verifier);
    if (!email || now > data.expires || typeof data.challenge !== "string" || data.challenge.length !== expected.length || !same(data.challenge, expected)) return null;
    return {email, id: String(data.id || ""), expires: data.expires};
  } catch { return null; }
}

export function randomNonce() {
  return crypto.randomBytes(16).toString("base64url");
}

export function verifyStripeEvent(raw, header, secret, now = Date.now()) {
  if (!secret || typeof raw !== "string" || typeof header !== "string") return null;
  const items = header.split(",").map(part => {
    const split = part.indexOf("=");
    return split < 0 ? ["", ""] : [part.slice(0, split), part.slice(split + 1)];
  });
  const timestamp = items.find(([key]) => key === "t")?.[1];
  const signatures = items.filter(([key]) => key === "v1").map(([, value]) => value);
  const age = Math.abs(now / 1000 - Number(timestamp));
  if (!timestamp || !signatures.length || !Number.isFinite(age) || age > 5 * 60) return null;
  const expected = crypto.createHmac("sha256", secret).update(`${timestamp}.${raw}`).digest("hex");
  const match = signatures.some(signature => {
    const left = Buffer.from(expected);
    const right = Buffer.from(signature);
    return left.length === right.length && crypto.timingSafeEqual(left, right);
  });
  if (!match) return null;
  try { return JSON.parse(raw); }
  catch { return null; }
}

const OAUTH_MS = 10 * 60_000;
export function issueOauth(payload, now = Date.now()) {
  const body = Buffer.from(JSON.stringify({...payload, expires: now + OAUTH_MS})).toString("base64url");
  return `o1.${body}.${hmac(`oauth.${body}`)}`;
}
export function readOauth(token, now = Date.now()) {
  if (typeof token !== "string" || token.length > 1500) return null;
  const [version, body, signature] = token.split(".");
  if (version !== "o1" || !body || !signature || !same(signature, hmac(`oauth.${body}`))) return null;
  try {
    const data = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    if (!(now < data.expires) || typeof data.nonce !== "string" || !data.nonce) return null;
    return data;
  } catch { return null; }
}

const RESET_MS = 30 * 60_000;
const SIGNUP_MS = 15 * 60_000;
export function issueSignup(email, now = Date.now()) {
  const body = Buffer.from(JSON.stringify({email, expires: now + SIGNUP_MS})).toString("base64url");
  return `u1.${body}.${hmac(`signup.${body}`)}`;
}
export function readSignup(token, now = Date.now()) {
  if (typeof token !== "string" || token.length > 900) return null;
  const [version, body, signature] = token.split(".");
  if (version !== "u1" || !body || !signature || !same(signature, hmac(`signup.${body}`))) return null;
  try {
    const data = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    const email = normalizeEmail(data.email);
    return email && now < data.expires ? email : null;
  } catch { return null; }
}
export function issueReset(email, nonce, now = Date.now()) {
  const body = Buffer.from(JSON.stringify({email, nonce, expires: now + RESET_MS})).toString("base64url");
  return `r1.${body}.${hmac(`reset.${body}`)}`;
}
export function readReset(token, now = Date.now()) {
  if (typeof token !== "string" || token.length > 900) return null;
  const [version, body, signature] = token.split(".");
  if (version !== "r1" || !body || !signature || !same(signature, hmac(`reset.${body}`))) return null;
  try {
    const data = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    const email = normalizeEmail(data.email);
    if (!email || !(now < data.expires) || typeof data.nonce !== "string" || !data.nonce) return null;
    return {email, nonce: data.nonce};
  } catch { return null; }
}

export async function sendMail({to, subject, text, html}, fetcher = fetch) {
  const key = process.env.RESEND_API_KEY?.trim();
  if (!key) throw Object.assign(new Error("Email isn't set up yet. Try again later."), {status: 503});
  const from = process.env.EMAIL_FROM?.trim() || "AuraSolve <login@aurasolve.io>";
  const response = await fetcher("https://api.resend.com/emails", {
    method: "POST",
    headers: {"Authorization": `Bearer ${key}`, "Content-Type": "application/json"},
    body: JSON.stringify({from, to: [to], subject, text, html}),
  });
  if (!response.ok) throw Object.assign(new Error("We couldn't send the email. Try again."), {status: 502});
}

export async function sendCode(email, code, fetcher = fetch) {
  await sendMail({
    to: email,
    subject: `Your AuraSolve code: ${code}`,
    text: `Your AuraSolve code is ${code}\n\nIt expires in ${CODE_MINUTES} minutes. If you didn't ask for this, you can ignore this email.`,
    html: `<div style="font-family:-apple-system,Segoe UI,sans-serif;color:#1d2433"><p>Your AuraSolve code is</p><p style="font-size:30px;font-weight:700;letter-spacing:6px">${code}</p><p style="color:#667">It expires in ${CODE_MINUTES} minutes. If you didn't ask for this, you can ignore this email.</p></div>`,
  }, fetcher);
}

export async function sendReset(email, link, fetcher = fetch) {
  await sendMail({
    to: email,
    subject: "Reset your AuraSolve password",
    text: `Reset your AuraSolve password:\n\n${link}\n\nThis link expires in 30 minutes. If you didn't ask for this, you can ignore this email.`,
    html: `<div style="font-family:-apple-system,Segoe UI,sans-serif;color:#1d2433"><p>Reset your AuraSolve password.</p><p><a href="${link}">Choose a new password</a></p><p style="color:#667">This link expires in 30 minutes. If you didn't ask for this, you can ignore this email.</p></div>`,
  }, fetcher);
}

/* ---------- Stripe ---------- */
function form(params, prefix = "", out = new URLSearchParams()) {
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null) continue;
    const name = prefix ? `${prefix}[${key}]` : key;
    if (typeof value === "object") form(value, name, out);
    else out.append(name, String(value));
  }
  return out;
}

const STRIPE_API_VERSION = "2026-11-18.endive";

export function createStripe(fetcher = fetch) {
  const call = async (method, path, params, {version = STRIPE_API_VERSION, idempotencyKey} = {}) => {
    const key = process.env.STRIPE_SECRET_KEY?.trim();
    const query = method === "GET" && params ? `?${form(params)}` : "";
    const headers = {
      "Authorization": `Bearer ${key}`,
      "Content-Type": "application/x-www-form-urlencoded",
      "Stripe-Version": version,
      ...(idempotencyKey ? {"Idempotency-Key": idempotencyKey} : {}),
    };
    const response = await fetcher(`https://api.stripe.com/v1${path}${query}`, {
      method,
      signal: AbortSignal.timeout(10000),
      headers,
      body: method === "GET" ? undefined : form(params || {}).toString(),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw Object.assign(new Error(data?.error?.message || `Stripe request failed (${response.status}).`), {status: response.status, stripe: true});
    return data;
  };

  let catalog = null;
  // Creates the products, prices, and intro coupons the first time, then
  // finds them by lookup key. No dashboard setup is needed.
  async function prices() {
    if (catalog) return catalog;
    const fees = Object.values(PLANS).filter(plan => plan.trialFee).map(plan => plan.trialFee);
    const found = await call("GET", "/prices", {active: true, limit: 10, lookup_keys: [...Object.values(PLANS), ...fees].map(plan => plan.lookup)});
    const byKey = Object.fromEntries((found.data || []).map(price => [price.lookup_key, price.id]));
    let product = null;
    const ids = {};
    const newProduct = async () => (product ||= (await call("POST", "/products", {name: "AuraSolve Pro", description: "Unlimited AuraSolve solves, AutoPilot, and Screenshot fill."})).id);
    for (const [name, plan] of Object.entries(PLANS)) {
      ids[name] = byKey[plan.lookup] || (await call("POST", "/prices", {product: await newProduct(), currency: "usd", unit_amount: plan.amount, recurring: {interval: plan.interval}, lookup_key: plan.lookup, nickname: `AuraSolve ${plan.title}`})).id;
    }
    for (const fee of fees) {
      ids[fee.lookup] = byKey[fee.lookup] || (await call("POST", "/prices", {currency: "usd", unit_amount: fee.amount, lookup_key: fee.lookup, nickname: "AuraSolve 3-day trial", product_data: {name: "AuraSolve 3-day trial"}})).id;
    }
    for (const plan of Object.values(PLANS)) {
      if (!plan.introCoupon) continue;
      try { await call("GET", `/coupons/${plan.introCoupon}`); }
      catch (error) {
        if (error.status !== 404) throw error;
        await call("POST", "/coupons", {id: plan.introCoupon, amount_off: plan.introOff, currency: "usd", duration: "once", name: `AuraSolve ${plan.title} intro`});
      }
    }
    // 100% off forever coupon + customer-facing AURAFREE promo for Checkout.
    try { await call("GET", `/coupons/${FREE_COUPON_ID}`); }
    catch (error) {
      if (error.status !== 404) throw error;
      await call("POST", "/coupons", {
        id: FREE_COUPON_ID,
        percent_off: 100,
        duration: "forever",
        name: "AuraSolve free Pro",
      });
    }
    const promos = await call("GET", "/promotion_codes", {code: FREE_PROMO_CODE, active: true, limit: 1});
    if (!promos.data?.length) {
      await call("POST", "/promotion_codes", {
        code: FREE_PROMO_CODE,
        active: true,
        promotion: {type: "coupon", coupon: FREE_COUPON_ID},
      });
    }
    catalog = ids;
    return ids;
  }

  async function customers(email, create = true) {
    const found = await call("GET", "/customers", {email, limit: 10});
    if (found.data?.length) return found.data;
    if (!create) return [];
    const idempotencyKey = `cust_${crypto.createHash("sha256").update(email).digest("hex").slice(0, 24)}`;
    return [await call("POST", "/customers", {email, metadata: {free_day: dayKey(), free_used: 0}}, {idempotencyKey})];
  }

  async function customer(email, create = true) {
    return (await customers(email, create))[0] || null;
  }

  async function subscriptions(customerId) {
    return (await call("GET", "/subscriptions", {customer: customerId, status: "all", limit: 20})).data || [];
  }

  return {
    call, prices, customer, subscriptions,
    async account(email) {
      const people = await customers(email);
      const lists = await Promise.all(people.map(person => subscriptions(person.id)));
      let primary = people[0];
      let live = null;
      let hadSubscription = false;
      for (let i = 0; i < people.length; i++) {
        const subs = lists[i];
        if (subs.length) hadSubscription = true;
        const active = subs.find(sub => PAID.has(sub.status));
        if (active && !live) { live = active; primary = people[i]; }
      }
      const today = dayKey();
      const used = Math.max(0, ...people.map(person => person.metadata?.free_day === today ? Number(person.metadata?.free_used) || 0 : 0));
      const allowance = freeAllowance({used, day: today});
      const plan = live ? Object.entries(PLANS).find(([, value]) => value.lookup === live.items?.data?.[0]?.price?.lookup_key)?.[0] || "pro" : null;
      return {
        email, customerId: primary.id, paid: Boolean(live), plan, status: live?.status || null,
        renews: live?.current_period_end ? live.current_period_end * 1000 : null,
        cancelAtPeriodEnd: Boolean(live?.cancel_at_period_end),
        ...allowance,
        hadSubscription,
      };
    },
    async useFree(customerId, used, count = 1, day = dayKey()) {
      const metadata = {
        free_day: day || dayKey(),
        free_used: Math.max(0, Number(used) || 0) + Math.max(1, Number(count) || 1),
      };
      await call("POST", `/customers/${customerId}`, {metadata});
    },
    async checkoutSession(sessionId) {
      return call("GET", `/checkout/sessions/${encodeURIComponent(sessionId)}`);
    },
    async checkout(account, planName, base) {
      const plan = PLANS[planName];
      if (!plan) throw Object.assign(new Error("Pick a plan."), {status: 400});
      const ids = await prices();
      // Users get 10 free questions per day. Pro ($8.99/week) charges up front with no trial.
      const first = !account.hadSubscription;
      const intro = plan.introCoupon && first;
      const suffix = Array.from(crypto.randomBytes(8), byte => "abcdefghijklmnopqrstuvwxyz"[byte % 26]).join("");
      const session = await call("POST", "/checkout/sessions", {
        mode: "subscription",
        customer: account.customerId,
        client_reference_id: account.email || undefined,
        line_items: [{price: ids[planName], quantity: 1}],
        // Stripe forbids discounts + allow_promotion_codes together.
        discounts: intro ? [{coupon: plan.introCoupon}] : undefined,
        allow_promotion_codes: intro ? undefined : true,
        // Lets AURAFREE (100% off) complete with $0 and no card.
        payment_method_collection: "if_required",
        customer_update: {address: "auto", name: "auto"},
        success_url: `${base}/account?checkout=complete&session_id={CHECKOUT_SESSION_ID}`,
        cancel_url: `${base}/pay?canceled=1`,
        subscription_data: {metadata: {plan: planName}},
        integration_identifier: `aurasolve_checkout_${suffix}`,
      });
      if (!session.url) throw Object.assign(new Error("Checkout didn't start. Try again."), {status: 502});
      return session.url;
    },
    async portal(account, base) {
      return (await call("POST", "/billing_portal/sessions", {customer: account.customerId, return_url: `${base}/account`})).url;
    },
  };
}
