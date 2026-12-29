// Shared Act 1 ticket logic for api/tickets.js (the page) and api/paystack-webhook.js (Paystack).
// Files starting with "_" are not routes on Vercel.
// Storage: the kv table in Turso (see _db.js), one JSON row per path. Paths:
//   act1/tickets/<tier>/<code>.json  one per ticket
//   act1/refs/<paystack ref>.json    one per payment: {status:"issuing"|"done"|"problem", items:[{tier,qty,each}], tickets?, by?}
//                                    (by: the marketer whose link the buyer used; see _market.js)
//   act1/used/<code>.json            written at the door when a ticket is scanned in
//   act1/void/<tier>/<code>.json     a cancelled ticket (refunded): frees its place, the door refuses it
//   act1/crew/<code>.json            a crew pass (CR- code): lets its holder in and out, uses no ticket place
//   act1/promos.json, act1/promo-uses/  promo codes and the orders that used them (see _promo.js)
//   act1/seq/<paid ref>.json         one per paying customer (real, finished orders), to number them
//   act1/lucky/<n>.json              claimed once by the order that made the nth customer (free ticket)
//   act1/settings.json               prices, how many of each type are on sale, on/off, end dates, event total,
//                                    and any extra ticket types staff made ({custom:true, name, prefix, perks, people})
// Group tickets: a type staff made can admit several people (people: 2 for a Duo, 5 for a Squad). Its price and
// "number on sale" are per group; buying one group makes one ticket code per person, so each friend has their own QR.
//   site/settings.json               the main site's words, countdown and ticket sales open/closed (see _site.js)
// Tickets used to live in Vercel Blob; that store was suspended, so nothing could be saved after a payment.
import crypto from "node:crypto";
import { currentUser, getDoc, putDoc, delDoc, listDocs, countDocs, putDocsWithin, putDocUnless, claimOrder, sql, take } from "./_db.js";
import { mailConfigured, sendTickets } from "./_mail.js";
import { loadSite, venueOf, salesClosed } from "./_site.js";
import { GRACE_MS, tidyPromo, checkPromo, promoForPayment, promoPrice, promoUse, promoFull, usePromo } from "./_promo.js";

// Starting values. Staff change prices, numbers on sale and dates on the admin page (act1/settings.json).
export const TIERS = {
  early:   { prefix: "EB", name: "Early Bird", price: 1000, cap: 100, until: "2027-02-28T23:59:59+03:00" },
  regular: { prefix: "RG", name: "Regular",    price: 1500, cap: 250 },
  vip:     { prefix: "VP", name: "VIP",        price: 3000, cap: 50 },
};
const EVENT_END = Date.parse("2027-04-18T06:00:00+03:00");
export const MAX_QTY = 5;
export const DEFAULT_TOTAL = 5000; // the most tickets the event can hold, across all types
export const MAX_CUSTOM = 12;      // extra ticket types staff can add
export const MAX_PEOPLE = 10;      // the most people one group ticket can admit
const RESERVED = new Set(["EB", "RG", "VP", "CR"]);
const ALPHA = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export const json = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

// null when the path doesn't exist. A database error is thrown, so a fault is never taken for "not there".
export const readJson = p => getDoc(p);
// Without overwrite, fails if the path exists (claims a payment reference or a code once).
export const save = (p, data, overwrite = false) => putDoc(p, data, overwrite);

export function newCode(prefix) {
  const b = crypto.randomBytes(8);
  let s = "";
  for (let i = 0; i < 8; i++) s += ALPHA[b[i] % 32];
  return prefix + "-" + s.slice(0, 4) + "-" + s.slice(4);
}
export const isCrewCode = code => /^CR-[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(String(code || "").toUpperCase().trim());
// Which ticket type a code belongs to, from its two letters. Pass the settings (loadSettings) so
// types staff added are known; without them only the three built-in types are.
export const tierOfCode = (code, cfg) => {
  const m = /^([A-Z]{2})-[A-Z2-9]{4}-[A-Z2-9]{4}$/.exec(String(code || "").toUpperCase().trim());
  if (!m || m[1] === "CR") return null;
  const all = (cfg && cfg.tiers) || TIERS;
  return Object.keys(all).find(k => all[k].prefix === m[1]) || null;
};

// Every document under a prefix: [{ pathname, uploadedAt }], with { data } too when asked.
export const listAll = (prefix, withData = false) => listDocs(prefix, withData);
const countPrefix = prefix => countDocs(prefix);
export const remove = p => delDoc(p);
// Marks a ticket used at the door (and by whose login). False when it was already used, or was cancelled or transferred a moment ago.
export const claimEntry = (tier, code, at, by) => putDocUnless(`act1/used/${code}.json`, { at, ...(by ? { by } : {}) }, `act1/void/${tier}/${code}.json`);

// Who is asking (a staff login), with what they may do ({ perms }), or null. There is no master key:
// everyone logs in at /staff/. Logins only count on GETs and JSON posts, so a form on another site can't use them.
export async function staffOf(req) {
  if (req.method !== "GET" && !String(req.headers.get("content-type") || "").includes("application/json")) return null;
  try {
    const u = await currentUser(req);
    return u ? { role: u.role, via: "login", id: u.id, name: u.name, email: u.email, perms: u.perms, named: u.named } : null;
  } catch (e) { console.error("staff login check failed:", e && e.code, String((e && e.message) || e).slice(0, 200)); return null; }
}
// True when the staff member has at least one of the permissions.
export const can = (me, ...perms) => !!me && perms.some(p => (me.perms || []).includes(p));
export const countUsed = () => countPrefix("act1/used/");

// ---------- settings (set by staff on the admin page) ----------
const SETTINGS = "act1/settings.json";
const int = (v, d) => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v))) ? d : Math.floor(Number(v));
export async function loadSettings() {
  const s = (await readJson(SETTINGS)) || {};
  const tiers = {};
  for (const [id, T] of Object.entries(TIERS)) {
    const o = (s.tiers && s.tiers[id]) || {};
    // Staff can rename the main types and say what they include; empty keeps the ticket page's own wording.
    tiers[id] = { ...T, name: plain(o.name, 30) || T.name, perks: plain(o.perks, 160), people: 1, price: int(o.price, T.price), cap: int(o.cap, T.cap), on: o.on !== false, until: o.until === undefined ? (T.until || null) : o.until };
  }
  // Types staff added, in the order they were made.
  Object.entries(s.tiers || {}).filter(([id, o]) => o && o.custom && !TIERS[id] && /^[A-Z]{2}$/.test(o.prefix || ""))
    .sort((a, b) => String(a[1].createdAt).localeCompare(String(b[1].createdAt)))
    .forEach(([id, o]) => {
      tiers[id] = { custom: true, prefix: o.prefix, name: String(o.name || id), perks: String(o.perks || ""), createdAt: o.createdAt || null,
        people: Math.min(MAX_PEOPLE, Math.max(1, int(o.people, 1))), price: int(o.price, 1000), cap: int(o.cap, 0), on: o.on !== false, until: o.until || null };
    });
  return { tiers, total: int(s.total, DEFAULT_TOTAL), milestones: luckyList(Array.isArray(s.milestones) ? s.milestones : DEFAULT_MILESTONES, tiers), milestonesSet: Array.isArray(s.milestones), updatedAt: s.updatedAt || null };
}
// Lucky customers: the 100th paying customer gets a free Regular ticket, the 1000th VIP and the 2000th VVIP.
// Each entry is { n, tier }; tier "" means the type they bought. Staff change them in Settings.
export const DEFAULT_MILESTONES = [{ n: 100, tier: "regular" }, { n: 1000, tier: "vip" }, { n: 2000, tier: "@VVIP" }];
// Cleans the stored list. Plain numbers (the first version) get the default prize for that number.
// "@Name" finds a type by its name (VVIP is a type staff added, so its id isn't known in advance).
function luckyList(list, tiers) {
  const byName = nm => (Object.entries(tiers).find(([, t]) => t.name.toLowerCase() === nm.toLowerCase()) || [""])[0];
  return list.map(x => typeof x === "object" && x ? x : (DEFAULT_MILESTONES.find(d => d.n === Number(x)) || { n: Number(x), tier: "" }))
    .map(x => { let tier = String(x.tier || ""); if (tier.startsWith("@")) tier = byName(tier.slice(1)); return { n: Math.floor(Number(x.n)), tier: tiers[tier] ? tier : "" }; })
    .filter(x => x.n > 0).sort((a, b) => a.n - b.n);
}
function parseMilestones(v, tiers) {
  let list = v;
  if (typeof list === "string") list = list.split(/[^\d]+/).filter(Boolean).map(n => ({ n, tier: "" }));
  if (!Array.isArray(list)) return { error: "Bad lucky customer list." };
  list = list.slice(0, 20).map(x => typeof x === "object" && x ? { n: Math.floor(Number(x.n)), tier: String(x.tier || "") } : { n: Math.floor(Number(x)), tier: "" })
    .filter(x => Number.isFinite(x.n) && x.n > 0);
  if (list.some(x => x.n > 100000)) return { error: "Lucky customer numbers go up to 100,000." };
  if (list.some(x => x.tier && !tiers[x.tier])) return { error: "Pick a ticket type for each lucky customer." };
  if (new Set(list.map(x => x.n)).size !== list.length) return { error: "Each lucky customer number can only be there once." };
  if (list.length > 10) return { error: "Up to 10 lucky customer numbers." };
  return { list: list.sort((a, b) => a.n - b.n) };
}
const plain = (s, n) => String(s || "").replace(/[\u0000-\u001f<>]/g, "").replace(/\s+/g, " ").trim().slice(0, n);
// The stored form of the settings, ready to write back.
function stored(cfg) {
  const tiers = {};
  for (const [id, t] of Object.entries(cfg.tiers)) {
    tiers[id] = { price: t.price, cap: t.cap, on: t.on, until: t.until || null };
    if (!t.custom) Object.assign(tiers[id], { name: t.name, perks: t.perks || "" });
    if (t.custom) Object.assign(tiers[id], { custom: true, name: t.name, prefix: t.prefix, perks: t.perks || "", people: t.people || 1, createdAt: t.createdAt });
  }
  // Until staff change the lucky customers, keep the defaults unsaved so "@VVIP" still finds a VVIP type made later.
  return { tiers, total: cfg.total, ...(cfg.milestonesSet ? { milestones: cfg.milestones } : {}), updatedAt: new Date().toISOString() };
}
// Two letters for a new type's codes, from its name ("Late Night" -> LN), never one in use.
function pickPrefix(name, used) {
  const L = plain(name, 60).toUpperCase().replace(/[^A-Z ]/g, "");
  const words = L.split(" ").filter(Boolean), letters = L.replace(/ /g, "");
  const tries = [];
  if (words.length > 1) tries.push(words[0][0] + words[1][0]);
  if (letters.length > 1) { tries.push(letters.slice(0, 2)); for (let i = 1; i < letters.length; i++) tries.push(letters[0] + letters[i]); }
  const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
  for (const a of (letters[0] || "X") + A) for (const b of A) tries.push(a + b);
  return tries.find(p => /^[A-Z]{2}$/.test(p) && !RESERVED.has(p) && !used.has(p));
}
// Checks one type's price, number, end date and (for added types) name and perks.
function checkType(o, c, cfg, id) {
  const label = (c && c.name) || plain(o.name, 30) || "New type";
  const price = o.price === undefined ? c.price : int(o.price, NaN);
  const cap = o.cap === undefined ? c.cap : int(o.cap, NaN);
  if (!(price >= 10 && price <= 1000000)) return { error: `${label}: the price must be between KSh 10 and KSh 1,000,000.` };
  if (!(cap >= 0 && cap <= 100000)) return { error: `${label}: the number on sale must be between 0 and 100,000.` };
  let until = o.until === undefined ? (c ? c.until : null) : o.until;
  if (until === "" || until === null || until === undefined) until = null;
  else if (!Number.isFinite(Date.parse(until))) return { error: `${label}: the end date isn't a valid date.` };
  else until = new Date(Date.parse(until)).toISOString();
  const t = { price, cap, until, on: o.on === undefined ? (c ? c.on : true) : !!o.on };
  {
    const name = o.name === undefined ? c.name : plain(o.name, 30) || (c && !c.custom ? TIERS[id].name : "");
    if (name.length < 2) return { error: "Give the ticket type a name (2 to 30 letters)." };
    const clash = Object.entries(cfg.tiers).find(([k, x]) => k !== id && x.name.toLowerCase() === name.toLowerCase());
    if (clash) return { error: `There's already a ticket type called ${clash[1].name}.` };
    t.name = name;
    t.perks = o.perks === undefined ? (c ? c.perks : "") : plain(o.perks, 160);
    if (c && !c.custom) return { t }; // main types always let in one person
    const people = o.people === undefined || o.people === "" ? (c ? c.people || 1 : 1) : int(o.people, NaN);
    if (!(people >= 1 && people <= MAX_PEOPLE)) return { error: `${name}: one ticket can admit 1 to ${MAX_PEOPLE} people.` };
    t.people = people;
  }
  return { t };
}
// Checks staff input and saves it. Returns an error message, or null.
export async function saveSettings(b) {
  const cur = await loadSettings();
  if (b.total !== undefined) {
    const t = int(b.total, NaN);
    if (!(t >= 1 && t <= 100000)) return "The event total must be between 1 and 100,000.";
    cur.total = t;
  }
  if (b.milestones !== undefined) {
    const m = parseMilestones(b.milestones, cur.tiers);
    if (m.error) return m.error;
    cur.milestones = m.list; cur.milestonesSet = true;
  }
  for (const id of Object.keys(cur.tiers)) {
    const { error, t } = checkType((b.tiers && b.tiers[id]) || {}, cur.tiers[id], cur, id);
    if (error) return error;
    // Tickets already made were made for the old group size, so it's fixed once one exists.
    if (t.people && t.people !== (cur.tiers[id].people || 1) && await countPrefix(`act1/tickets/${id}/`))
      return `${cur.tiers[id].name} already has tickets, so how many people it admits can't change. Make a new type instead.`;
    Object.assign(cur.tiers[id], t);
  }
  await save(SETTINGS, stored(cur), true);
  return null;
}

// A new ticket type made by staff. Returns { error } or { id, tier }.
export async function addType(b) {
  const cur = await loadSettings();
  const custom = Object.values(cur.tiers).filter(t => t.custom);
  if (custom.length >= MAX_CUSTOM) return { error: `You can have up to ${MAX_CUSTOM} extra ticket types. Delete one you don't need first.` };
  const { error, t } = checkType(b, null, cur, null);
  if (error) return { error };
  const prefix = pickPrefix(t.name, new Set(Object.values(cur.tiers).map(x => x.prefix)));
  const id = "t" + crypto.randomBytes(4).toString("hex");
  cur.tiers[id] = { ...t, custom: true, prefix, createdAt: new Date().toISOString() };
  await save(SETTINGS, stored(cur), true);
  return { id, tier: { id, ...cur.tiers[id] } };
}
// Deletes a type staff added, only while no ticket of it was ever made.
export async function deleteType(id) {
  const cur = await loadSettings(), t = cur.tiers[id];
  if (!t) return { error: "Ticket type not found.", status: 404 };
  if (!t.custom) return { error: `${t.name} is a main ticket type. Switch it off instead.`, status: 400 };
  if (await countPrefix(`act1/tickets/${id}/`)) return { error: `${t.name} already has tickets, so it can't be deleted. Untick On sale to stop selling it.`, status: 409 };
  delete cur.tiers[id];
  await save(SETTINGS, stored(cur), true);
  return { ok: true };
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
  await Promise.all(Object.keys(cfg.tiers).map(async k => {
    const [made, voided] = await Promise.all([countPrefix(`act1/tickets/${k}/`), countPrefix(`act1/void/${k}/`)]);
    sold[k] = Math.max(0, made - voided);
  }));
  // Places are people (one per ticket code); a group type's number on sale, sold and left count groups.
  const totalSold = Object.values(sold).reduce((a, n) => a + n, 0);
  const room = Math.max(0, cfg.total - totalSold);
  const per = id => cfg.tiers[id].people || 1;
  const groups = id => Math.ceil(sold[id] / per(id));
  const left = id => Math.max(0, Math.min(cfg.tiers[id].cap - groups(id), Math.floor(room / per(id))));
  const early = cfg.tiers.early;
  const earlyOpen = early.on && tierOpen(early) && left("early") > 0;
  const tiers = Object.entries(cfg.tiers).map(([id, t]) => {
    let open = t.on && tierOpen(t) && left(id) > 0;
    // Regular opens once Early Bird sells out, ends or is switched off.
    let waiting = false;
    if (id === "regular" && earlyOpen) { open = false; waiting = true; }
    return { id, name: t.name, prefix: t.prefix, custom: !!t.custom, perks: t.perks || "", people: per(id), price: t.price, cap: t.cap, sold: groups(id), places: sold[id], left: left(id), on: t.on, open, waiting, until: t.until || null };
  });
  return { tiers, sold, total: cfg.total, totalSold };
}

// ---------- crew passes ----------
const crewPath = c => `act1/crew/${c}.json`;
// Crew passes with the Admin role are name tags only: no QR code on the tag or in the email.
export const isAdminRole = role => /^admin\b/i.test(String(role || "").trim());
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

// 0712 345 678 / 254712345678 / +254712345678 -> +254712345678 (what Paystack's M-Pesa charge expects).
export const mpesaPhone = p => "+254" + String(p || "").replace(/[^\d]/g, "").replace(/^(254|0)/, "");

// Sends the M-Pesa prompt straight to the buyer's phone (Paystack Charge API), so they only enter their PIN.
// The order is checked and priced here; the tickets are made later by the page or the webhook, as for card.
// Returns { status, body } for the HTTP reply.
export async function chargeMpesa(o) {
  const secret = secretKey();
  if (!secret) return { status: 503, body: { error: "M-Pesa isn't set up. Pay by card instead.", card: true } };
  if ((await loadSite()).ticketsClosed) return { status: 409, body: { error: "Ticket sales are closed right now." } };
  const cfg = await loadSettings();
  const s = await stats(cfg);
  let promo = null;
  if (o.promo) {
    const p = await checkPromo(o.promo);
    if (p.error) return { status: 409, body: { error: p.error, promo: true } };
    promo = p.promo;
  }
  let total = 0;
  for (const i of o.items) {
    const st = s.tiers.find(x => x.id === i.tier), nm = (cfg.tiers[i.tier] || {}).name || i.tier;
    if (!st || !st.open) return { status: 409, body: { error: `Sorry, ${nm} isn't on sale right now.` } };
    if (st.left < i.qty) return { status: 409, body: { error: `Sorry, ${nm} doesn't have ${i.qty} ticket${i.qty > 1 ? "s" : ""} left.` } };
    total += promoPrice(cfg.tiers[i.tier].price, cfg.tiers[i.tier].people, promo) * i.qty;
  }
  const phone = mpesaPhone(o.phone);
  if (!/^\+254[17]\d{8}$/.test(phone)) return { status: 400, body: { error: "Enter a Safaricom M-Pesa number, e.g. 0712 345 678." } };
  const names = o.items.map(i => ((cfg.tiers[i.tier] || {}).name || i.tier) + " x" + i.qty).join(", ");
  const [first, ...rest] = o.name.split(/\s+/);
  const r = await fetch("https://api.paystack.co/charge", {
    method: "POST", headers: { Authorization: "Bearer " + secret, "content-type": "application/json" },
    body: JSON.stringify({
      email: o.email, amount: total * 100, currency: "KES", reference: o.ref,
      mobile_money: { phone, provider: "mpesa" },
      metadata: { act1: { items: o.items, tier: o.items[0].tier, qty: o.qty, name: o.name, phone: o.phone, email: o.email, ...(o.by ? { by: o.by } : {}), ...(o.promo ? { promo: o.promo } : {}) }, first_name: first, last_name: rest.join(" "),
        custom_fields: [{ display_name: "Event", variable_name: "event", value: "Act 1 · 17 Apr 2027" }, { display_name: "Ticket", variable_name: "ticket", value: names }, ...(o.promo ? [{ display_name: "Promo code", variable_name: "promo_code", value: o.promo }] : []), { display_name: "Phone", variable_name: "phone", value: o.phone }] },
    }),
  });
  const d = await r.json().catch(() => ({}));
  const t = (d && d.data) || {};
  if (!r.ok || !d.status) return { status: 502, body: { error: (t.message || d.message || "M-Pesa didn't start.") + " Try again or pay by card.", card: true } };
  if (t.status === "failed") return { status: 402, body: { error: (t.gateway_response || t.message || "M-Pesa declined it.") + " Try again or pay by card.", card: true } };
  return { status: 200, body: { ok: true, status: t.status || "pay_offline", total, phone: phone.replace(/^\+254/, "0"), text: t.display_text || "" } };
}

// Where an M-Pesa payment is: "success", "failed" (cancelled, wrong PIN, timed out) or still waiting.
export async function payStatus(ref) {
  const secret = secretKey();
  if (!secret || !/^ACT1-[A-Za-z0-9-]{6,40}$/.test(String(ref || ""))) return { status: "unknown" };
  const r = await fetch("https://api.paystack.co/transaction/verify/" + encodeURIComponent(ref), { headers: { Authorization: "Bearer " + secret } });
  const d = await r.json().catch(() => ({}));
  const t = (d && d.data) || {};
  if (!r.ok) return { status: "waiting" };
  if (t.status === "success") return { status: "success" };
  if (["failed", "reversed"].includes(t.status)) return { status: "failed", why: t.gateway_response || "" };
  // Paystack can call a payment "abandoned" while the prompt is still on the phone, so the page only gives up on it after a while.
  if (t.status === "abandoned") return { status: "abandoned" };
  return { status: "waiting" };
}

// Checks a buyer's details. Returns an error message, or the cleaned order.
// An order can hold several ticket types: items [{tier, qty}]. Older callers send one tier and qty.
export async function checkOrder(b, cfg) {
  cfg = cfg || await loadSettings();
  let list = b.items;
  if (typeof list === "string") { try { list = JSON.parse(list); } catch { list = null; } }
  if (!Array.isArray(list)) list = [{ tier: b.tier, qty: b.qty }];
  const want = new Map();
  for (const it of list.slice(0, 12)) {
    const tier = String((it && it.tier) || "");
    if (!Object.prototype.hasOwnProperty.call(cfg.tiers, tier)) return { error: "Pick a ticket type." };
    const n = Math.floor(Number(it.qty));
    if (!(n >= 1 && n <= MAX_QTY)) return { error: `You can buy 1 to ${MAX_QTY} tickets at a time.` };
    want.set(tier, (want.get(tier) || 0) + n);
  }
  const items = [...want].map(([tier, qty]) => ({ tier, qty }));
  const qty = items.reduce((a, i) => a + i.qty, 0);
  const name = clean(b.name, 80), email = clean(b.email, 120), phone = clean(b.phone, 20), ref = clean(b.ref, 64);
  if (!items.length) return { error: "Pick a ticket type." };
  if (qty > MAX_QTY) return { error: `You can buy up to ${MAX_QTY} tickets at a time.` };
  if (name.length < 2) return { error: "Enter your name." };
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { error: "Enter a valid email." };
  if (!/^\+?[0-9 ]{9,15}$/.test(phone)) return { error: "Enter a valid phone number." };
  if (!/^ACT1-[A-Za-z0-9-]{6,40}$/.test(ref)) return { error: "Missing payment reference." };
  // The marketer whose link the buyer came through (see _market.js), if any
  const by = String(b.by || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 16);
  // Only an active marketer's code is kept (a paused, removed or made-up code is dropped). Loaded here, not at the top: _market.js imports this file.
  let keep = false;
  if (by.length >= 2) { try { keep = !!(await (await import("./_market.js")).marketerName(by)); } catch { keep = false; } }
  // Whether the promo code works is checked where the order is priced (chargeMpesa and issue).
  const promo = tidyPromo(b.promo);
  return { order: { tier: items[0].tier, qty, items, name, email, phone, ref, ...(keep ? { by } : {}), ...(promo ? { promo } : {}) } };
}

// An order's ticket types with the price paid for each: [{tier, qty, each}]. Older orders have one type.
export const itemsOf = rec => Array.isArray(rec.items) && rec.items.length ? rec.items : [{ tier: rec.tier, qty: rec.qty, each: rec.each }];
// A type's name for tickets and emails: "Squad (group of 5)" for a group type.
export function tierLabel(cfg, tier) {
  const t = cfg.tiers[tier];
  return !t ? tier : (t.people || 1) > 1 ? `${t.name} (group of ${t.people})` : t.name;
}
// "Early Bird" for one type, "Early Bird ×2 + VIP ×1" for several.
export function itemsLabel(rec, cfg) {
  const its = itemsOf(rec), nm = t => (cfg.tiers[t] || {}).name || t;
  return its.length > 1 ? its.map(i => `${nm(i.tier)} ×${i.qty}`).join(" + ") : nm(its[0].tier);
}
// The price paid for one ticket that is now of this type (a ticket moved to another type keeps the order's average).
// A group ticket's price is shared by its people, so each of its codes is worth price / people.
export function priceIn(rec, tier, cfg) {
  const its = itemsOf(rec), each = i => Number(i.each) || (cfg.tiers[i.tier] || {}).price || 0, ppl = i => Number(i.people) || 1;
  const it = its.find(i => i.tier === tier);
  if (it) return Math.round(each(it) / ppl(it));
  const n = its.reduce((a, i) => a + (Number(i.qty) || 0) * ppl(i), 0) || 1;
  return Math.round(its.reduce((a, i) => a + each(i) * (Number(i.qty) || 0), 0) / n);
}

// No email never matches, so a guest order without one can't be opened with just its reference.
const sameEmail = (a, b) => { const x = String(a || "").trim().toLowerCase(); return !!x && x === String(b || "").trim().toLowerCase(); };
// The order's current email, or the one it was paid with if staff changed it since.
const emailOk = (rec, email) => sameEmail(rec.email, email) || (!!rec.payEmail && sameEmail(rec.payEmail, email));

// Tickets the buyer has since transferred to someone else: theirs now, so never shown or emailed to the buyer.
const passedOn = (rec, c) => { const h = (rec.holders || {})[c]; return !!(h && h.passed && !emailOk(rec, h.email)); };

// Issues the tickets for one paid order. Safe to call twice for the same payment (the page and
// Paystack's webhook may both call it): the second call gets the same tickets back.
// Returns { status, body } for the HTTP reply.
export async function issue(o, { paid = null, testMode = true } = {}) {
  const cfg = await loadSettings();
  const want = o.items && o.items.length ? o.items : [{ tier: o.tier, qty: o.qty }];
  if (want.some(i => !cfg.tiers[i.tier])) return { status: 400, body: { error: "That ticket type no longer exists." } };
  const refPath = `act1/refs/${o.ref}.json`, BUSY = { status: 503, body: { error: "Finishing your tickets…" } };
  const answer = full => {
    const rec = { ...full, tickets: (full.tickets || []).filter(c => !passedOn(full, c)) };
    const its = itemsOf(rec), types = {};
    for (const c of rec.tickets) { const t = tierOfCode(c, cfg) || rec.tier; types[c] = { tier: t, tierName: tierLabel(cfg, t) }; }
    const sum = rec.tickets.reduce((a, c) => a + priceIn(rec, types[c].tier, cfg), 0);
    return { status: 200, body: { ok: true, tier: its[0].tier, tierName: itemsLabel(rec, cfg), price: its.length === 1 ? priceIn(rec, its[0].tier, cfg) : undefined, qty: rec.tickets.length, total: sum, name: rec.name, tickets: rec.tickets, types, verified: !!rec.verified, test: !!rec.test, emailed: !!rec.emailedAt, gift: rec.gift || null } };
  };
  // Makes the tickets, emails them and answers; or, when someone else took the last places first, says so.
  const complete = async rec => {
    const done = await finishOrder(o.ref, rec, cfg);
    if (done.busy) return BUSY;
    if (done.why) return refuse(o.ref, rec, done.why);
    return answer(await luckyCheck(o.ref, await mailOrder(o.ref, done, cfg), cfg));
  };

  const prev = await readJson(refPath);
  if (prev) {
    if (prev.status === "done" && emailOk(prev, o.email)) return answer(prev);
    // A claim left half-way (the function stopped mid-order) is finished here instead of blocking the buyer for good.
    // Only one caller can take it over, and whoever had it before can't add tickets after that.
    if (prev.status === "issuing") {
      const seen = prev.claimedAt || prev.at, now = new Date().toISOString();
      if (!(Date.now() - Date.parse(seen) > STUCK_MS) || !emailOk(prev, o.email) || !(await claimOrder(refPath, seen, now))) return BUSY;
      return complete({ ...prev, claimedAt: now });
    }
    if (prev.status === "problem") return { status: 409, body: { error: prev.message } };
    return { status: 409, body: { error: "This payment has already been used." } };
  }

  // Check the payment with Paystack when the secret key is set.
  let tx = paid;
  if (!tx && secretKey()) {
    try { tx = await verifyPaystack(o.ref); }
    catch (e) { return { status: 402, body: { error: e.message + ` Reference: ${o.ref}.` } }; }
  }
  const verified = !!tx, mode = paymentsMode();
  // Without a working secret key no payment can be checked, so only a page in test mode gets tickets (marked TEST).
  if (!verified && (mode !== "off" || testMode === false)) {
    return { status: 503, body: { error: `We can't check payments right now. If you paid, email noctranbo@gmail.com with reference ${o.ref}.` } };
  }
  const test = mode === "off" || mode === "test";
  const at = new Date().toISOString();
  // The price, less the promo code if it worked when they paid. The discounted price is what the order keeps.
  const paidAt = Date.parse((tx && (tx.paid_at || tx.paidAt)) || "") || Date.now();
  // The page can ask again with another promo code for the same payment, so the tries are counted.
  if (o.promo && !paid && verified && !(await take("promoref:" + o.ref, 10, 3600e3))) return { status: 429, body: { error: `Too many tries. Email noctranbo@gmail.com with reference ${o.ref}.` } };
  const promo = o.promo ? await promoForPayment(o.promo, paidAt) : null;
  const items = want.map(i => { const T = cfg.tiers[i.tier]; return { tier: i.tier, qty: i.qty, each: promoPrice(T.price, T.people, promo), ...((T.people || 1) > 1 ? { people: T.people } : {}) }; });
  const total = items.reduce((a, i) => a + i.each * i.qty, 0), qty = items.reduce((a, i) => a + i.qty, 0);
  const places = items.reduce((a, i) => a + i.qty * (i.people || 1), 0);
  const one = items.length === 1;
  const base = { tier: items[0].tier, qty, items, ...(one ? { each: items[0].each } : {}), total, name: o.name, email: o.email, phone: o.phone, ...(o.by ? { by: o.by } : {}), ...(promo ? { promo: promo.code } : {}), at, verified, test };
  if (tx && (tx.currency !== "KES" || Number(tx.amount) < total * 100)) {
    // Paystack's webhook carries the order as it was paid, so keep it for a refund (the price may have changed since).
    // The page's own request isn't saved: wrong details there mustn't block the real order.
    if (paid) {
      const message = `Paid ${tx.currency} ${(Number(tx.amount) / 100).toLocaleString("en-KE")}, but this order costs KSh ${total.toLocaleString("en-KE")} now${o.promo && !promo ? ` (the promo code ${o.promo} isn't working)` : ""}. You were not given tickets; email noctranbo@gmail.com with reference ${o.ref} for a refund.`;
      await save(refPath, { status: "problem", message, ...base });
    }
    return { status: 402, body: { error: `Payment amount does not match. Reference: ${o.ref}.` } };
  }

  // Claim the payment reference first, so the same payment can't make tickets twice.
  try { await save(refPath, { status: "issuing", ...base }); }
  catch { return BUSY; }

  const s = await stats(cfg);
  const room = Math.max(0, s.total - s.totalSold);
  // Someone who was already paying when sales closed still gets their tickets.
  let why = salesClosed(await loadSite(), paidAt, GRACE_MS) ? "ticket sales had closed when you paid" : "";
  if (!why) for (const i of items) {
    const st = s.tiers.find(x => x.id === i.tier), nm = cfg.tiers[i.tier].name;
    if (!st.open) { why = `${nm} isn't on sale right now`; break; }
    if (st.left < i.qty) { why = `${nm} doesn't have ${i.qty} ticket${i.qty > 1 ? "s" : ""} left`; break; }
  }
  if (!why && places > room) why = `there aren't ${places} places left`;
  if (why) return refuse(o.ref, base, why);
  return complete({ status: "issuing", ...base });
}
// Paid but sold out or closed: keep it on record so it can be refunded or honoured.
async function refuse(ref, rec, why) {
  const message = `Sorry, ${why}. You were not given tickets; email noctranbo@gmail.com with reference ${ref} for a refund.`;
  await save(`act1/refs/${ref}.json`, { ...rec, status: "problem", message }, true).catch(() => {});
  return { status: 409, body: { error: message } };
}

// Emails an order's live tickets from the server and notes when, so it is sent once.
// Returns the order record (with emailedAt when it went). A failed email never fails the order.
export async function mailOrder(ref, rec, cfg, force = false) {
  if (!mailConfigured() || !rec.email || (rec.emailedAt && !force)) return rec;
  try {
    cfg = cfg || await loadSettings();
    const tickets = [];
    for (const code of rec.tickets || []) {
      if (passedOn(rec, code)) continue;
      const tier = tierOfCode(code, cfg) || rec.tier;
      if (!(await readJson(`act1/void/${tier}/${code}.json`))) tickets.push({ code, tier, tierName: tierLabel(cfg, tier) });
    }
    if (!tickets.length) return rec;
    const sum = tickets.reduce((a, t) => a + priceIn(rec, t.tier, cfg), 0);
    const total = rec.comp ? "Guest list" : rec.test ? "" : "KSh " + sum.toLocaleString("en-KE");
    let ev = {};
    try { const st = await loadSite(); ev = { name: st.eventName, date: st.eventDate, place: st.eventPlace, instagram: st.instagramUrl, venue: venueOf(st, "holders") }; } catch {}
    const r = await sendTickets({ to: rec.email, name: rec.name, ref, tickets, test: !!rec.test, total: rec.giftFor ? "Free" : total, ev, lucky: rec.giftFor ? rec.lucky : 0 });
    if (!r.sent) return { ...rec, mailError: (r.errors || []).join(" · ") };
    const next = { ...(await readJson(`act1/refs/${ref}.json`) || rec), emailedAt: new Date().toISOString() };
    await save(`act1/refs/${ref}.json`, next, true);
    return next;
  } catch (e) {
    console.error("order email failed:", e && e.code, String((e && e.message) || e).slice(0, 200));
    return { ...rec, mailError: String((e && e.message) || e).slice(0, 200) };
  }
}

// Numbers each real paying customer once (test and guest-list orders don't count). The order that makes the
// 100th (1000th, 2000th…) customer claims that number and gets one free ticket of that number's prize type
// (Regular, VIP, VVIP by default; or the type they bought first if none is set),
// emailed to them as a guest-list order. Each number is claimed once, even if two orders finish together.
async function luckyCheck(ref, rec, cfg) {
  try {
    if (!rec || rec.status !== "done" || rec.test || rec.comp || rec.gift) return rec;
    try { await save(`act1/seq/${ref}.json`, { at: new Date().toISOString() }); } catch {} // already counted
    const n = await countPrefix("act1/seq/");
    for (const L of (cfg.milestones || []).filter(m => n >= m.n && n - m.n < 5)) { // a little slack if orders finish together
      const M = L.n;
      try { await save(`act1/lucky/${M}.json`, { ref, n, at: new Date().toISOString() }); } catch { continue; } // someone else got it
      const tier = L.tier && cfg.tiers[L.tier] ? L.tier : itemsOf(rec)[0].tier, T = cfg.tiers[tier];
      if (!T) return rec;
      const giftRef = "COMP-" + crypto.randomBytes(5).toString("hex").toUpperCase();
      const at = new Date().toISOString(), ppl = T.people || 1;
      const base = { tier, qty: 1, ...(ppl > 1 ? { items: [{ tier, qty: 1, each: 0, people: ppl }] } : {}), name: rec.name, email: rec.email, phone: rec.phone,
        note: `Lucky customer no. ${M}: free ticket (order ${ref})`, at, verified: false, test: false, comp: true, giftFor: ref, lucky: M };
      await save(`act1/refs/${giftRef}.json`, { status: "issuing", ...base });
      const tickets = [];
      for (let i = 0; i < ppl; i++) {
        let code, tries = 0;
        const seat = ppl > 1 ? { group: { n: i + 1, of: ppl, g: 1 } } : {};
        for (;;) {
          code = newCode(T.prefix);
          try { await save(`act1/tickets/${tier}/${code}.json`, { code, ref: giftRef, ...base, ...seat }); break; }
          catch (e) { if (++tries > 4) throw e; }
        }
        tickets.push(code);
      }
      const done = { status: "done", ...base, tickets };
      await save(`act1/refs/${giftRef}.json`, done, true);
      await mailOrder(giftRef, done, cfg);
      const next = { ...(await readJson(`act1/refs/${ref}.json`) || rec), gift: { n: M, ref: giftRef, tier, tierName: tierLabel(cfg, tier), tickets } };
      await save(`act1/refs/${ref}.json`, next, true);
      return next;
    }
  } catch (e) { console.error("lucky check failed:", e && e.code, String((e && e.message) || e).slice(0, 200)); }
  return rec;
}

const STUCK_MS = 90e3;
// Makes the tickets an order still lacks (all of them, or the rest after a stop half-way) and marks it done.
// With no tickets made: { why } when there's no longer room for the whole order or its promo code is used up,
// or { busy } when someone else took the order over in the meantime.
async function finishOrder(ref, rec, cfg) {
  const parts = [];
  for (const it of itemsOf(rec)) {
    const need = it.qty * (Number(it.people) || 1);
    parts.push({ it, need, made: (await listAll(`act1/tickets/${it.tier}/`, true)).filter(b => b.data && b.data.ref === ref).map(b => b.data.code).slice(0, need) });
  }
  // Places, and the use of a limited promo code, are taken in one go. An order that already has some of its tickets keeps its place.
  const started = parts.some(p => p.made.length), use = rec.promo && !rec.test ? await promoUse(rec.promo, ref) : null;
  const order = { path: `act1/refs/${ref}.json`, claim: rec.claimedAt || rec.at };
  const limits = started ? [] : [
    ...(use && use.limit ? [use.limit] : []),
    ...parts.map(({ it }) => ({ made: `act1/tickets/${it.tier}/`, gone: `act1/void/${it.tier}/`, per: cfg.tiers[it.tier].people || 1, add: it.qty, max: cfg.tiers[it.tier].cap })),
    { made: "act1/tickets/", gone: "act1/void/", per: 1, add: parts.reduce((n, p) => n + p.need, 0), max: cfg.total },
  ];
  for (let tries = 0; ; tries++) {
    const docs = [], codes = parts.map(({ it, need, made }) => {
      const ppl = Number(it.people) || 1, all = made.slice();
      while (all.length < need) {
        const code = newCode(cfg.tiers[it.tier].prefix);
        // Group tickets: one code per person, numbered within their group ("2 of 5").
        const seat = ppl > 1 ? { group: { n: (all.length % ppl) + 1, of: ppl, g: Math.floor(all.length / ppl) + 1 } } : {};
        docs.push({ path: `act1/tickets/${it.tier}/${code}.json`, data: { code, tier: it.tier, each: it.each || rec.each, ...seat, name: rec.name, email: rec.email, phone: rec.phone, ref, at: rec.at, verified: rec.verified, test: rec.test } });
        all.push(code);
      }
      return all;
    });
    if (use && !started) docs.push(use.doc);
    try {
      if (docs.length && !(await putDocsWithin(docs, limits, order))) {
        const now = await readJson(order.path);
        if (!now || now.status !== "issuing" || (now.claimedAt || now.at) !== order.claim) return { busy: true };
        return { why: use && await promoFull(use) ? `the promo code ${rec.promo} was used up just before you paid` : "the last tickets just went to someone else" };
      }
    } catch (e) { if (tries >= 4) throw e; continue; } // a code was already taken: try with new ones
    if (use && started) await usePromo(rec.promo, ref).catch(e => console.error("promo use not counted:", ref, String((e && e.message) || e).slice(0, 160)));
    const { claimedAt, ...kept } = rec, done = { ...kept, status: "done", tickets: codes.flat() };
    await save(`act1/refs/${ref}.json`, done, true);
    return done;
  }
}

// Replaces one ticket with a new one on the same order: cancels the old code, saves the new ticket and adds it to the
// order, all or nothing. The order is changed in place, so two of its tickets can change at the same moment.
// Returns "ok", "gone" (the old one was already cancelled) or "used" (it got someone in at the same moment).
export async function swapTicket({ ref, old, tier, next, nextTier, ticket, voided, holder }) {
  const put = "INSERT INTO kv (path, data, created_at, updated_at) VALUES (?, ?, ?, ?)", at = voided.at;
  const oldVoid = `act1/void/${tier}/${old}.json`;
  try {
    await (await sql()).batch([
      { sql: put, args: [oldVoid, JSON.stringify(voided), at, at] },
      { sql: put, args: [`act1/tickets/${nextTier}/${next}.json`, JSON.stringify(ticket), at, at] },
      { sql: `UPDATE kv SET data = json_set(data, '$.tickets[#]', ?${holder ? `, '$.holders."${next}"', json(?)` : ""}), updated_at = ? WHERE path = ?`, args: [next, ...(holder ? [JSON.stringify(holder)] : []), at, `act1/refs/${ref}.json`] },
    ], "write");
  } catch (e) {
    if (await readJson(oldVoid)) return "gone"; // pressed twice
    throw e;
  }
  if (!(await readJson(`act1/used/${old}.json`))) return "ok";
  await save(`act1/void/${nextTier}/${next}.json`, { at, reason: "The first ticket was used at the door" }, true);
  return "used";
}

// Finds the tickets of a payment, for a buyer who lost them (needs the email used to pay).
// "Paid but lost your tickets?" with only an email: emails the tickets of every finished order on that
// email (the buyer's or the Paystack one) to the address on the order. Nothing is shown on the page, so
// knowing someone's email gets a stranger nothing. Returns how many orders were sent (the page doesn't say).
export async function resendByEmail(email) {
  const want = String(email || "").trim().toLowerCase();
  if (!want) return 0;
  const all = (await listAll("act1/refs/", true)).filter(x => x.data && x.data.status === "done");
  const refs = all.filter(x => emailOk(x.data, want));
  let sent = 0;
  for (const x of refs.slice(-5)) { // newest few, in case of a flood
    const ref = x.pathname.replace(/^act1\/refs\//, "").replace(/\.json$/, "");
    const next = await mailOrder(ref, x.data, null, true);
    if (next.emailedAt && next.emailedAt !== x.data.emailedAt) sent++;
  }
  // Tickets someone transferred to this email, on other people's orders.
  const given = all.filter(x => !emailOk(x.data, want)).map(x => ({ ref: x.pathname.split("/").pop().replace(/\.json$/, ""), rec: x.data,
    codes: Object.entries(x.data.holders || {}).filter(([, h]) => h && h.passed && sameEmail(h.email, want)).map(([c]) => c) })).filter(x => x.codes.length);
  if (given.length) {
    const cfg = await loadSettings(), st = await loadSite(), ev = { name: st.eventName, date: st.eventDate, place: st.eventPlace, instagram: st.instagramUrl, venue: venueOf(st, "holders") };
    for (const g of given.slice(-5)) {
      const tickets = [];
      for (const code of g.codes) { const tier = tierOfCode(code, cfg) || g.rec.tier; if (!(await readJson(`act1/void/${tier}/${code}.json`))) tickets.push({ code, tier, tierName: tierLabel(cfg, tier) }); }
      if (tickets.length && (await sendTickets({ to: want, name: g.rec.holders[tickets[0].code].name, ref: g.ref, tickets, test: !!g.rec.test, total: "", ev })).sent) sent++;
    }
  }
  return sent;
}

export async function findByRef(ref, email) {
  if (!/^(ACT1|COMP)-[A-Za-z0-9-]{6,40}$/.test(String(ref || ""))) return null;
  const rec = await readJson(`act1/refs/${ref}.json`);
  if (!rec || rec.status !== "done") return null;
  // The buyer sees the whole order; someone a ticket was given to (admin "Edit ticket") sees only theirs.
  const own = emailOk(rec, email);
  const mine = own ? (rec.tickets || []).filter(c => !passedOn(rec, c)) : Object.entries(rec.holders || {}).filter(([, h]) => h && h.email && sameEmail(h.email, email)).map(([c]) => c).filter(c => (rec.tickets || []).includes(c));
  if (!mine.length) return null;
  // Leave out cancelled tickets (refunds, or old codes from a change of ticket type).
  const cfg = await loadSettings();
  const tickets = [], types = {};
  for (const c of mine) {
    const tier = tierOfCode(c, cfg) || rec.tier;
    if (!(await readJson(`act1/void/${tier}/${c}.json`))) { tickets.push(c); types[c] = { tier, tierName: tierLabel(cfg, tier) }; }
  }
  const h = !own && (rec.holders || {})[mine[0]];
  return { tier: rec.tier, tierName: own ? itemsLabel(rec, cfg) : types[tickets[0]] ? types[tickets[0]].tierName : "", name: h ? h.name : rec.name, tickets, types, test: !!rec.test };
}
