// NOCTRA Act 1 tickets (17 April 2027).
// Stored in the private Blob store, beside the orders:
//   act1/tickets/<tier>/<code>.json  one file per ticket
//   act1/refs/<paystack ref>.json    one per payment, so a payment can't be used twice
//   act1/used/<code>.json            written at the door when a ticket is scanned in
// Prices and caps live here, on the server; the browser never decides what a ticket costs.
import { put, get, head, list } from "@vercel/blob";
import crypto from "node:crypto";

export const TIERS = {
  early:   { prefix: "EB", name: "Early Bird", price: 1000, cap: 100, until: "2027-02-28T23:59:59+03:00" },
  regular: { prefix: "RG", name: "Regular",    price: 1500, cap: 250 },
  vip:     { prefix: "VP", name: "VIP",        price: 3000, cap: 50 },
};
const EVENT_END = Date.parse("2027-04-18T06:00:00+03:00");
const MAX_QTY = 5;
const ALPHA = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

const exists = async p => { try { await head(p); return true; } catch { return false; } };
const readJson = async p => {
  try {
    const r = await get(p, { access: "private", useCache: false });
    if (!r || r.statusCode !== 200) return null;
    return await new Response(r.stream).json();
  } catch { return null; }
};
const save = (p, data) =>
  put(p, JSON.stringify(data), { access: "private", contentType: "application/json", addRandomSuffix: false, allowOverwrite: false, cacheControlMaxAge: 60 });

function newCode(prefix) {
  const b = crypto.randomBytes(8);
  let s = "";
  for (let i = 0; i < 8; i++) s += ALPHA[b[i] % 32];
  return prefix + "-" + s.slice(0, 4) + "-" + s.slice(4);
}
const tierOfCode = code => {
  const m = /^(EB|RG|VP)-[A-Z2-9]{4}-[A-Z2-9]{4}$/.exec(String(code || "").toUpperCase().trim());
  if (!m) return null;
  return Object.keys(TIERS).find(k => TIERS[k].prefix === m[1]);
};

async function countSold(tier) {
  let n = 0, cursor;
  do {
    const r = await list({ prefix: `act1/tickets/${tier}/`, cursor, limit: 1000 });
    n += r.blobs.length;
    cursor = r.hasMore ? r.cursor : undefined;
  } while (cursor);
  return n;
}
async function countUsed() {
  let n = 0, cursor;
  do {
    const r = await list({ prefix: "act1/used/", cursor, limit: 1000 });
    n += r.blobs.length;
    cursor = r.hasMore ? r.cursor : undefined;
  } while (cursor);
  return n;
}

function tierOpen(t, now = Date.now()) {
  if (now > EVENT_END) return false;
  return !(t.until && now > Date.parse(t.until));
}

async function stats() {
  const sold = {};
  await Promise.all(Object.keys(TIERS).map(async k => { sold[k] = await countSold(k); }));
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

function adminOk(req) {
  const k = req.headers.get("x-admin-key") || "";
  const want = process.env.ADMIN_KEY || "";
  if (!want || k.length !== want.length) return false;
  return crypto.timingSafeEqual(Buffer.from(k), Buffer.from(want));
}

async function verifyPaystack(ref, amountKes) {
  const secret = process.env.PAYSTACK_SECRET_KEY;
  if (!secret) return { verified: false };
  const r = await fetch("https://api.paystack.co/transaction/verify/" + encodeURIComponent(ref), {
    headers: { Authorization: "Bearer " + secret },
  });
  const d = await r.json().catch(() => ({}));
  const t = d && d.data;
  if (!r.ok || !t || t.status !== "success") throw new Error("Payment not found or not successful.");
  if (t.currency !== "KES" || Number(t.amount) < amountKes * 100) throw new Error("Payment amount does not match.");
  return { verified: true };
}

const clean = (s, n) => String(s || "").replace(/[\u0000-\u001f<>]/g, "").trim().slice(0, n);

export async function GET(req) {
  const u = new URL(req.url);
  const code = u.searchParams.get("code");
  try {
    if (u.searchParams.has("admin")) {
      if (!adminOk(req)) return json({ error: "Wrong key." }, 401);
      const s = await stats();
      const revenue = Object.entries(s.sold).reduce((a, [k, n]) => a + n * TIERS[k].price, 0);
      return json({ ...s, used: await countUsed(), revenue });
    }
    if (code) {
      const tier = tierOfCode(code);
      if (!tier) return json({ error: "That doesn't look like a ticket code." }, 400);
      const c = code.toUpperCase().trim();
      const t = await readJson(`act1/tickets/${tier}/${c}.json`);
      if (!t) return json({ error: "Ticket not found." }, 404);
      const used = await readJson(`act1/used/${c}.json`);
      const view = { code: c, tier, tierName: TIERS[tier].name, name: String(t.name || "").split(" ")[0], verified: !!t.verified, test: !!t.test, usedAt: used ? used.at : null };
      if (adminOk(req)) Object.assign(view, { name: t.name, email: t.email, phone: t.phone, ref: t.ref, boughtAt: t.at });
      return json(view);
    }
    const s = await stats();
    return json({ tiers: s.tiers });
  } catch (e) {
    return json({ error: "Tickets are unavailable right now. Try again in a minute." }, 503);
  }
}

export async function POST(req) {
  let body;
  try { body = await req.json(); } catch { return json({ error: "Bad request." }, 400); }
  try {
    if (body.action === "checkin") {
      if (!adminOk(req)) return json({ error: "Wrong key." }, 401);
      const tier = tierOfCode(body.code);
      if (!tier) return json({ error: "Not a valid ticket code." }, 400);
      const c = String(body.code).toUpperCase().trim();
      const t = await readJson(`act1/tickets/${tier}/${c}.json`);
      if (!t) return json({ ok: false, error: "Ticket not found." }, 404);
      const prev = await readJson(`act1/used/${c}.json`);
      if (prev) return json({ ok: false, already: true, usedAt: prev.at, name: t.name, tierName: TIERS[tier].name }, 409);
      const at = new Date().toISOString();
      try { await save(`act1/used/${c}.json`, { at }); }
      catch { return json({ ok: false, already: true, name: t.name, tierName: TIERS[tier].name }, 409); }
      return json({ ok: true, code: c, name: t.name, tierName: TIERS[tier].name, verified: !!t.verified, test: !!t.test, usedAt: at });
    }

    if (body.action !== "buy") return json({ error: "Unknown action." }, 400);
    const tier = String(body.tier || "");
    const T = TIERS[tier];
    const qty = Math.floor(Number(body.qty));
    const name = clean(body.name, 80);
    const email = clean(body.email, 120);
    const phone = clean(body.phone, 20);
    const ref = clean(body.ref, 64);
    if (!T) return json({ error: "Pick a ticket type." }, 400);
    if (!(qty >= 1 && qty <= MAX_QTY)) return json({ error: `You can buy 1 to ${MAX_QTY} tickets at a time.` }, 400);
    if (name.length < 2) return json({ error: "Enter your name." }, 400);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json({ error: "Enter a valid email." }, 400);
    if (!/^\+?[0-9 ]{9,15}$/.test(phone)) return json({ error: "Enter a valid phone number." }, 400);
    if (!/^ACT1-[A-Za-z0-9-]{6,40}$/.test(ref)) return json({ error: "Missing payment reference." }, 400);

    const s = await stats();
    const st = s.tiers.find(x => x.id === tier);
    if (!st.open || st.left < qty) {
      // The buyer may already have paid; keep the payment on record so it can be refunded or honoured.
      await save(`act1/refs/${ref}.json`, { tier, qty, name, email, phone, at: new Date().toISOString(), problem: "sold out or closed" }).catch(() => {});
      return json({ error: `Sorry, ${T.name} has only ${st.left} left. If you were charged, email noctranbo@gmail.com with reference ${ref} and we will sort it out.` }, 409);
    }

    if (await exists(`act1/refs/${ref}.json`)) return json({ error: "This payment has already been used." }, 409);
    let v;
    try { v = await verifyPaystack(ref, T.price * qty); }
    catch (e) { return json({ error: e.message + ` Reference: ${ref}.` }, 402); }

    const at = new Date().toISOString();
    const sk = process.env.PAYSTACK_SECRET_KEY;
    const test = sk ? sk.startsWith("sk_test_") : body.testMode !== false;
    try { await save(`act1/refs/${ref}.json`, { tier, qty, name, email, phone, at, verified: v.verified }); }
    catch { return json({ error: "This payment has already been used." }, 409); }

    const tickets = [];
    for (let i = 0; i < qty; i++) {
      let code, tries = 0;
      for (;;) {
        code = newCode(T.prefix);
        try { await save(`act1/tickets/${tier}/${code}.json`, { code, tier, name, email, phone, ref, at, verified: v.verified, test }); break; }
        catch (e) { if (++tries > 4) throw e; }
      }
      tickets.push(code);
    }
    return json({ ok: true, tier, tierName: T.name, price: T.price, qty, total: T.price * qty, name, tickets, verified: v.verified, test });
  } catch (e) {
    return json({ error: "Something went wrong on our side. If you were charged, email noctranbo@gmail.com with your payment reference." }, 500);
  }
}
