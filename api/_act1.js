// Shared Act 1 ticket logic for api/tickets.js (the page) and api/paystack-webhook.js (Paystack).
// Files starting with "_" are not routes on Vercel.
// Blob layout (private store):
//   act1/tickets/<tier>/<code>.json  one file per ticket
//   act1/refs/<paystack ref>.json    one per payment: {status:"issuing"|"done"|"problem", tickets?}
//   act1/used/<code>.json            written at the door when a ticket is scanned in
//   act1/void/<tier>/<code>.json     a cancelled ticket (refunded): frees its place, the door refuses it
import { put, get, list, del } from "@vercel/blob";
import crypto from "node:crypto";

export const TIERS = {
  early:   { prefix: "EB", name: "Early Bird", price: 1000, cap: 100, until: "2027-02-28T23:59:59+03:00" },
  regular: { prefix: "RG", name: "Regular",    price: 1500, cap: 250 },
  vip:     { prefix: "VP", name: "VIP",        price: 3000, cap: 50 },
};
const EVENT_END = Date.parse("2027-04-18T06:00:00+03:00");
export const MAX_QTY = 5;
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

function tierOpen(t, now = Date.now()) {
  if (now > EVENT_END) return false;
  return !(t.until && now > Date.parse(t.until));
}

export async function stats() {
  const sold = {};
  // Cancelled tickets give their place back.
  await Promise.all(Object.keys(TIERS).map(async k => {
    const [made, voided] = await Promise.all([countPrefix(`act1/tickets/${k}/`), countPrefix(`act1/void/${k}/`)]);
    sold[k] = Math.max(0, made - voided);
  }));
  const earlyOpen = tierOpen(TIERS.early) && sold.early < TIERS.early.cap;
  const tiers = Object.entries(TIERS).map(([id, t]) => {
    let open = tierOpen(t) && sold[id] < t.cap;
    // Regular opens once Early Bird sells out or ends.
    let waiting = false;
    if (id === "regular" && earlyOpen) { open = false; waiting = true; }
    return { id, name: t.name, price: t.price, cap: t.cap, left: Math.max(0, t.cap - sold[id]), open, waiting, until: t.until || null };
  });
  return { tiers, sold };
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
  const refPath = `act1/refs/${o.ref}.json`;
  const answer = rec => ({ status: 200, body: { ok: true, tier: o.tier, tierName: T.name, price: T.price, qty: rec.tickets.length, total: T.price * rec.tickets.length, name: rec.name, tickets: rec.tickets, verified: !!rec.verified, test: !!rec.test } });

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
  if (tx && (tx.currency !== "KES" || Number(tx.amount) < T.price * o.qty * 100)) {
    return { status: 402, body: { error: `Payment amount does not match. Reference: ${o.ref}.` } };
  }
  const mode = paymentsMode();
  const test = mode === "off" ? testMode !== false : mode === "test";
  const at = new Date().toISOString();

  // Claim the payment reference first, so the same payment can't make tickets twice.
  try { await save(refPath, { status: "issuing", tier: o.tier, qty: o.qty, name: o.name, email: o.email, phone: o.phone, at, verified, test }); }
  catch { return { status: 503, body: { error: "Finishing your tickets…" } }; }

  const s = await stats();
  const st = s.tiers.find(x => x.id === o.tier);
  if (!st.open || st.left < o.qty) {
    // Paid but sold out or closed: keep it on record so it can be refunded or honoured.
    const message = `Sorry, ${T.name} has only ${st.left} left. You were not given tickets; email noctranbo@gmail.com with reference ${o.ref} for a refund.`;
    await save(refPath, { status: "problem", message, tier: o.tier, qty: o.qty, name: o.name, email: o.email, phone: o.phone, at, verified, test }, true).catch(() => {});
    return { status: 409, body: { error: message } };
  }

  const tickets = [];
  for (let i = 0; i < o.qty; i++) {
    let code, tries = 0;
    for (;;) {
      code = newCode(T.prefix);
      try { await save(`act1/tickets/${o.tier}/${code}.json`, { code, tier: o.tier, name: o.name, email: o.email, phone: o.phone, ref: o.ref, at, verified, test }); break; }
      catch (e) { if (++tries > 4) throw e; }
    }
    tickets.push(code);
  }
  const rec = { status: "done", tier: o.tier, qty: o.qty, name: o.name, email: o.email, phone: o.phone, at, verified, test, tickets };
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
