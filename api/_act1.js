// Shared Act 1 ticket logic for api/tickets.js (the page) and api/paystack-webhook.js (Paystack).
// Files starting with "_" are not routes on Vercel.
// Blob layout (private store):
//   act1/tickets/<tier>/<code>.json  one file per ticket
//   act1/refs/<paystack ref>.json    one per payment: {status:"issuing"|"done"|"problem", tickets?}
//   act1/used/<code>.json            written at the door when a ticket is scanned in
//   act1/void/<tier>/<code>.json     a cancelled ticket (refunded): frees its place, the door refuses it
//   act1/crew/<code>.json            a crew pass (CR- code): lets its holder in and out, uses no ticket place
//   act1/settings.json               prices, how many of each type are on sale, on/off, end dates, event total
import { put, get, list, del } from "@vercel/blob";
import crypto from "node:crypto";

// Starting values. Staff change prices, numbers on sale and dates on the admin page (act1/settings.json).
export const TIERS = {
  early:   { prefix: "EB", name: "Early Bird", price: 1000, cap: 100, until: "2027-02-28T23:59:59+03:00" },
  regular: { prefix: "RG", name: "Regular",    price: 1500, cap: 250 },
  vip:     { prefix: "VP", name: "VIP",        price: 3000, cap: 50 },
};
const EVENT_END = Date.parse("2027-04-18T06:00:00+03:00");
export const MAX_QTY = 5;
export const DEFAULT_TOTAL = 5000; // the most tickets the event can hold, across all types
const ALPHA = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export const json = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

export const readJson = async p => {
  try {
    const r = await get(p, { access: "private", useCache: false });
    if (!r || r.statusCode !== 200) return null;
    return await new Response(r.stream).json();
  } catch { return null; }
};
export const save = (p, data, overwrite = false) =>
  put(p, JSON.stringify(data), { access: "private", contentType: "application/json", addRandomSuffix: false, allowOverwrite: overwrite, cacheControlMaxAge: 60 });

export function newCode(prefix) {
  const b = crypto.randomBytes(8);
  let s = "";
  for (let i = 0; i < 8; i++) s += ALPHA[b[i] % 32];
  return prefix + "-" + s.slice(0, 4) + "-" + s.slice(4);
}
export const isCrewCode = code => /^CR-[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(String(code || "").toUpperCase().trim());
export const tierOfCode = code => {
  const m = /^(EB|RG|VP)-[A-Z2-9]{4}-[A-Z2-9]{4}$/.exec(String(code || "").toUpperCase().trim());
  if (!m) return null;
  return Object.keys(TIERS).find(k => TIERS[k].prefix === m[1]);
};

// Every blob under a prefix: [{ pathname, uploadedAt }].
export async function listAll(prefix) {
  const out = [];
  let cursor;
  do {
    const r = await list({ prefix, cursor, limit: 1000 });
    out.push(...r.blobs);
    cursor = r.hasMore ? r.cursor : undefined;
  } while (cursor);
  return out;
}
const countPrefix = async prefix => (await listAll(prefix)).length;
export const remove = p => del(p);

export function adminOk(req) {
  const k = req.headers.get("x-admin-key") || "";
  const want = process.env.ADMIN_KEY || "";
  if (!want || k.length !== want.length) return false;
  return crypto.timingSafeEqual(Buffer.from(k), Buffer.from(want));
}
export const countUsed = () => countPrefix("act1/used/");

// ---------- settings (set by staff on the admin page) ----------
const SETTINGS = "act1/settings.json";
const int = (v, d) => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v))) ? d : Math.floor(Number(v));
export async function loadSettings() {
  const s = (await readJson(SETTINGS)) || {};
  const tiers = {};
  for (const [id, T] of Object.entries(TIERS)) {
    const o = (s.tiers && s.tiers[id]) || {};
    tiers[id] = { ...T, price: int(o.price, T.price), cap: int(o.cap, T.cap), on: o.on !== false, until: o.until === undefined ? (T.until || null) : o.until };
  }
  return { tiers, total: int(s.total, DEFAULT_TOTAL), updatedAt: s.updatedAt || null };
}
// Checks staff input and saves it. Returns an error message, or null.
export async function saveSettings(b) {
  const cur = await loadSettings(), out = { tiers: {}, total: cur.total, updatedAt: new Date().toISOString() };
  if (b.total !== undefined) {
    const t = int(b.total, NaN);
    if (!(t >= 1 && t <= 100000)) return "The event total must be between 1 and 100,000.";
    out.total = t;
  }
  for (const id of Object.keys(TIERS)) {
    const c = cur.tiers[id], o = (b.tiers && b.tiers[id]) || {};
    const price = o.price === undefined ? c.price : int(o.price, NaN);
    const cap = o.cap === undefined ? c.cap : int(o.cap, NaN);
    if (!(price >= 10 && price <= 1000000)) return `${c.name}: the price must be between KSh 10 and KSh 1,000,000.`;
    if (!(cap >= 0 && cap <= 100000)) return `${c.name}: the number on sale must be between 0 and 100,000.`;
    let until = o.until === undefined ? c.until : o.until;
    if (until === "" || until === null) until = null;
    else if (!Number.isFinite(Date.parse(until))) return `${c.name}: the end date isn't a valid date.`;
    else until = new Date(Date.parse(until)).toISOString();
    out.tiers[id] = { price, cap, on: o.on === undefined ? c.on : !!o.on, until };
  }
  await save(SETTINGS, out, true);
  return null;
}

function tierOpen(t, now = Date.now()) {
  if (now > EVENT_END) return false;
  return !(t.until && now > Date.parse(t.until));
}

// Places sold and left for each type. A type is limited by its own number on sale and by the
// event total (DEFAULT_TOTAL unless staff change it). Cancelled tickets give their place back.
export async function stats(cfg) {
  cfg = cfg || await loadSettings();
  const sold = {};
  await Promise.all(Object.keys(TIERS).map(async k => {
    const [made, voided] = await Promise.all([countPrefix(`act1/tickets/${k}/`), countPrefix(`act1/void/${k}/`)]);
    sold[k] = Math.max(0, made - voided);
  }));
  const totalSold = Object.values(sold).reduce((a, n) => a + n, 0);
  const room = Math.max(0, cfg.total - totalSold);
  const left = id => Math.max(0, Math.min(cfg.tiers[id].cap - sold[id], room));
  const early = cfg.tiers.early;
  const earlyOpen = early.on && tierOpen(early) && left("early") > 0;
  const tiers = Object.entries(cfg.tiers).map(([id, t]) => {
    let open = t.on && tierOpen(t) && left(id) > 0;
    // Regular opens once Early Bird sells out, ends or is switched off.
    let waiting = false;
    if (id === "regular" && earlyOpen) { open = false; waiting = true; }
    return { id, name: t.name, price: t.price, cap: t.cap, sold: sold[id], left: left(id), on: t.on, open, waiting, until: t.until || null };
  });
  return { tiers, sold, total: cfg.total, totalSold };
}

// ---------- crew passes ----------
const crewPath = c => `act1/crew/${c}.json`;
export const readCrew = code => readJson(crewPath(String(code).toUpperCase().trim()));
export const saveCrew = (rec, overwrite = true) => save(crewPath(rec.code), rec, overwrite);
// A crew pass gets its holder in as often as needed, until staff revoke it.
export async function crewScan(code) {
  const c = String(code).toUpperCase().trim();
  const r = await readJson(crewPath(c));
  if (!r) return [{ ok: false, error: "Crew pass not found." }, 404];
  const who = { crew: true, code: c, name: r.name, role: r.role || "", tierName: "Crew" };
  if (r.revokedAt) return [{ ok: false, void: true, error: "This crew pass was revoked.", ...who }, 409];
  const at = new Date().toISOString(), scans = (r.scans || 0) + 1;
  await save(crewPath(c), { ...r, lastScan: at, scans }, true);
  return [{ ok: true, ...who, scans, prevScan: r.lastScan || null, usedAt: at }, 200];
}

// The Paystack secret key from Vercel. Finds the key even when more was pasted around it
// (spaces, quote marks, "PAYSTACK_SECRET_KEY=" or "Bearer " in front).
const rawKey = () => String(process.env.PAYSTACK_SECRET_KEY || "");
export const secretKey = () => {
  const m = /sk_(live|test)_[A-Za-z0-9]+/.exec(rawKey());
  return m ? m[0] : "";
};

// Which kind of key is set, without revealing any of it.
export function paymentsMode() {
  const sk = secretKey();
  if (sk.startsWith("sk_live_")) return "live";
  if (sk.startsWith("sk_test_")) return "test";
  const raw = rawKey().trim();
  if (!raw) return "off";
  if (/pk_(live|test)_/.test(raw)) return "public-key";
  if (/rk_(live|test)_/.test(raw)) return "stripe-key";
  if (/whsec_/.test(raw)) return "webhook-secret";
  return "unknown";
}

export async function verifyPaystack(ref) {
  const secret = secretKey();
  if (!secret) return null;
  const r = await fetch("https://api.paystack.co/transaction/verify/" + encodeURIComponent(ref), {
    headers: { Authorization: "Bearer " + secret },
  });
  const d = await r.json().catch(() => ({}));
  const t = d && d.data;
  if (!r.ok || !t || t.status !== "success") throw new Error("Payment not found or not successful.");
  return t;
}

const clean = (s, n) => String(s || "").replace(/[\u0000-\u001f<>]/g, "").trim().slice(0, n);

// Checks a buyer's details. Returns an error message, or the cleaned order.
export function checkOrder(b) {
  const tier = String(b.tier || "");
  const T = TIERS[tier];
  const qty = Math.floor(Number(b.qty));
  const name = clean(b.name, 80), email = clean(b.email, 120), phone = clean(b.phone, 20), ref = clean(b.ref, 64);
  if (!T) return { error: "Pick a ticket type." };
  if (!(qty >= 1 && qty <= MAX_QTY)) return { error: `You can buy 1 to ${MAX_QTY} tickets at a time.` };
  if (name.length < 2) return { error: "Enter your name." };
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { error: "Enter a valid email." };
  if (!/^\+?[0-9 ]{9,15}$/.test(phone)) return { error: "Enter a valid phone number." };
  if (!/^ACT1-[A-Za-z0-9-]{6,40}$/.test(ref)) return { error: "Missing payment reference." };
  return { order: { tier, qty, name, email, phone, ref } };
}

const sameEmail = (a, b) => String(a || "").trim().toLowerCase() === String(b || "").trim().toLowerCase();
// The order's current email, or the one it was paid with if staff changed it since.
const emailOk = (rec, email) => sameEmail(rec.email, email) || (!!rec.payEmail && sameEmail(rec.payEmail, email));

// Issues the tickets for one paid order. Safe to call twice for the same payment (the page and
// Paystack's webhook may both call it): the second call gets the same tickets back.
// Returns { status, body } for the HTTP reply.
export async function issue(o, { paid = null, testMode = true } = {}) {
  const T = TIERS[o.tier];
  const cfg = await loadSettings();
  const price = cfg.tiers[o.tier].price;
  const refPath = `act1/refs/${o.ref}.json`;
  const answer = rec => { const each = rec.each || price; return { status: 200, body: { ok: true, tier: o.tier, tierName: T.name, price: each, qty: rec.tickets.length, total: each * rec.tickets.length, name: rec.name, tickets: rec.tickets, verified: !!rec.verified, test: !!rec.test } }; };

  const prev = await readJson(refPath);
  if (prev) {
    if (prev.status === "done" && emailOk(prev, o.email)) return answer(prev);
    if (prev.status === "issuing") return { status: 503, body: { error: "Finishing your tickets…" } };
    if (prev.status === "problem") return { status: 409, body: { error: prev.message } };
    return { status: 409, body: { error: "This payment has already been used." } };
  }

  // Check the payment with Paystack when the secret key is set.
  let tx = paid;
  if (!tx && secretKey()) {
    try { tx = await verifyPaystack(o.ref); }
    catch (e) { return { status: 402, body: { error: e.message + ` Reference: ${o.ref}.` } }; }
  }
  const verified = !!tx;
  if (tx && (tx.currency !== "KES" || Number(tx.amount) < price * o.qty * 100)) {
    return { status: 402, body: { error: `Payment amount does not match. Reference: ${o.ref}.` } };
  }
  const mode = paymentsMode();
  const test = mode === "off" ? testMode !== false : mode === "test";
  const at = new Date().toISOString();

  // Claim the payment reference first, so the same payment can't make tickets twice.
  try { await save(refPath, { status: "issuing", tier: o.tier, qty: o.qty, each: price, name: o.name, email: o.email, phone: o.phone, at, verified, test }); }
  catch { return { status: 503, body: { error: "Finishing your tickets…" } }; }

  const s = await stats(cfg);
  const st = s.tiers.find(x => x.id === o.tier);
  if (!st.open || st.left < o.qty) {
    // Paid but sold out or closed: keep it on record so it can be refunded or honoured.
    const why = st.left < o.qty ? `${T.name} doesn't have ${o.qty} ticket${o.qty > 1 ? "s" : ""} left` : `${T.name} isn't on sale right now`;
    const message = `Sorry, ${why}. You were not given tickets; email noctranbo@gmail.com with reference ${o.ref} for a refund.`;
    await save(refPath, { status: "problem", message, tier: o.tier, qty: o.qty, each: price, name: o.name, email: o.email, phone: o.phone, at, verified, test }, true).catch(() => {});
    return { status: 409, body: { error: message } };
  }

  const tickets = [];
  for (let i = 0; i < o.qty; i++) {
    let code, tries = 0;
    for (;;) {
      code = newCode(T.prefix);
      try { await save(`act1/tickets/${o.tier}/${code}.json`, { code, tier: o.tier, each: price, name: o.name, email: o.email, phone: o.phone, ref: o.ref, at, verified, test }); break; }
      catch (e) { if (++tries > 4) throw e; }
    }
    tickets.push(code);
  }
  const rec = { status: "done", tier: o.tier, qty: o.qty, each: price, name: o.name, email: o.email, phone: o.phone, at, verified, test, tickets };
  await save(refPath, rec, true);
  return answer(rec);
}

// Finds the tickets of a payment, for a buyer who lost them (needs the email used to pay).
export async function findByRef(ref, email) {
  if (!/^ACT1-[A-Za-z0-9-]{6,40}$/.test(String(ref || ""))) return null;
  const rec = await readJson(`act1/refs/${ref}.json`);
  if (!rec || rec.status !== "done" || !emailOk(rec, email)) return null;
  // Leave out cancelled tickets (refunds, or old codes from a change of ticket type).
  const tickets = [];
  for (const c of rec.tickets || []) {
    const tier = tierOfCode(c) || rec.tier;
    if (!(await readJson(`act1/void/${tier}/${c}.json`))) tickets.push(c);
  }
  return { tier: rec.tier, tierName: TIERS[rec.tier].name, name: rec.name, tickets, test: !!rec.test };
}
