// Marketers: people who sell Act 1 tickets with their own link (/act1/?m=CODE). Every paid order made through a
// link is credited to that marketer (the order keeps "by": CODE), and the one who sells the most gets the reward.
// Stored at act1/marketers.json: { reward, list: [{ code, name, phone, email, note, key, at, off, org }] }.
// Organizers (org: true) are in the same list, so their links work the same way, but only an admin manages them (the
// org_ actions) and they are left out of the marketers' board and reward. Their page shows only their own sales.
// "uid" is an organizer's login (users table); with one, their page is /organizer/ and the private key opens nothing.
// "welcome" is the admin's message in the organizers' welcome email.
// "key" is a private code for the marketer's own stats page (/act1/m/?k=KEY): it shows their sales and rank.
import crypto from "node:crypto";
import { readJson, save, listAll, loadSettings, priceIn, tierOfCode, stats } from "./_act1.js";
import { loadSite } from "./_site.js";

const PATH = "act1/marketers.json";
const clean = (s, n) => String(s || "").replace(/[\u0000-\u001f<>]/g, "").replace(/\s+/g, " ").trim().slice(0, n);
export const tidyMk = c => String(c || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 16);
export const okMk = c => /^[A-Z0-9]{2,16}$/.test(c);
const DEFAULT_WELCOME = "We're glad to have you with us for Act 1. Your login, your ticket link and the event details are all here.";
const DEFAULT_REWARD = "The marketer who sells the most tickets wins a reward from NOCTRA.";

export async function loadMarketers() {
  const d = (await readJson(PATH)) || {};
  const m = { reward: typeof d.reward === "string" ? d.reward : DEFAULT_REWARD, welcome: typeof d.welcome === "string" && d.welcome ? d.welcome : DEFAULT_WELCOME, list: Array.isArray(d.list) ? d.list : [] };
  // Links used to be made from the first name (KIBET, KIBET2). Give those a random code; sales under the old code still count.
  let moved = false;
  for (const x of m.list) {
    const first = tidyMk(String(x.name || "").split(" ")[0]);
    if (!x.rnd && first && new RegExp("^" + first + "X?\\d*$").test(x.code)) { x.old = [...(x.old || []), x.code]; x.code = codeFor(m, x.name); moved = true; }
    x.rnd = true;
  }
  if (moved) await store(m);
  return m;
}
const store = m => save(PATH, m, true);

// A link code is random, so the link doesn't show who it belongs to. No 0/O or 1/I, so it reads clearly if typed.
const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
function codeFor(m, name, want) {
  if (want && okMk(tidyMk(want)) && !m.list.some(x => x.code === tidyMk(want))) return tidyMk(want);
  for (;;) {
    const c = Array.from(crypto.randomBytes(6), n => CODE_CHARS[n % CODE_CHARS.length]).join("");
    if (!m.list.some(x => x.code === c)) return c;
  }
}

export async function marketerAction(b) {
  const m = await loadMarketers();
  // org_add, org_edit… do the same as mk_add, mk_edit… for organizers. Neither can touch the other's people.
  const org = String(b.action).startsWith("org_"), who = org ? "organizer" : "marketer";
  if (org) b = { ...b, action: "mk_" + b.action.slice(4) };
  if (org && b.action === "mk_reward") return { error: "Unknown action." };
  if (b.action === "mk_reward") { m.reward = clean(b.reward, 300); await store(m); return { ok: true }; }
  if (b.action === "mk_add") {
    const name = clean(b.name, 60);
    if (name.length < 2) return { error: `Type the ${who}'s name.` };
    if (b.code && !okMk(tidyMk(b.code))) return { error: "A link code is 2 to 16 letters or numbers." };
    if (b.code && m.list.some(x => x.code === tidyMk(b.code))) return { error: "That link code is taken. Choose another." };
    if (m.list.length >= 300) return { error: "That's the most people the list can hold." };
    const rec = { rnd: true, code: codeFor(m, name, b.code), name, phone: clean(b.phone, 20), email: clean(b.email, 120), note: clean(b.note, 120), key: crypto.randomBytes(12).toString("base64url"), at: new Date().toISOString(), off: false, ...(org ? { org: true, ...(b.uid ? { uid: b.uid } : {}) } : {}) };
    m.list.push(rec); await store(m); return { ok: true, code: rec.code };
  }
  const rec = m.list.find(x => x.code === tidyMk(b.code) && !!x.org === org);
  if (!rec) return { error: `That ${who} isn't on the list.` };
  if (b.action === "mk_edit") {
    if (b.name !== undefined) { const n = clean(b.name, 60); if (n.length < 2) return { error: `Type the ${who}'s name.` }; rec.name = n; }
    if (b.phone !== undefined) rec.phone = clean(b.phone, 20);
    if (b.email !== undefined) rec.email = clean(b.email, 120);
    if (b.note !== undefined) rec.note = clean(b.note, 120);
    if (b.off !== undefined) rec.off = !!b.off;
    await store(m); return { ok: true };
  }
  if (b.action === "mk_newkey") { rec.key = crypto.randomBytes(12).toString("base64url"); await store(m); return { ok: true }; }
  // An organizer is owed money for what they sold, so that record can't be deleted.
  if (b.action === "mk_remove" && org && (await marketerStats(m)).find(x => x.code === rec.code).tickets) return { error: "They have sales, so they can't be removed. Pause their link instead." };
  if (b.action === "mk_remove") { m.list = m.list.filter(x => x !== rec); await store(m); return { ok: true }; }
  return { error: "Unknown action." };
}

// For the server only (act1-admin.js checks who is asking): sets an organizer's login, and the welcome message.
export const findOrganizer = async code => (await loadMarketers()).list.find(x => x.org && x.code === tidyMk(code)) || null;
export async function linkOrganizer(code, uid, email) {
  const m = await loadMarketers(), rec = m.list.find(x => x.org && x.code === tidyMk(code));
  if (!rec) throw new Error("organizer gone");
  Object.assign(rec, { uid, email }); await store(m);
}
export async function saveWelcome(text) {
  const m = await loadMarketers();
  m.welcome = String(text || "").replace(/\r/g, "").replace(/[\u0000-\u0009\u000b-\u001f<>]/g, "").trim().slice(0, 1000) || DEFAULT_WELCOME;
  await store(m);
}

// Who sold what: real paid orders only (no test orders, no guest list), cancelled tickets left out.
// Marketers are ranked by tickets sold, then by money; organizers aren't ranked. A group ticket counts once per person it lets in.
export async function marketerStats(m) {
  m = m || await loadMarketers();
  const cfg = await loadSettings();
  const [refs, voids] = await Promise.all([listAll("act1/refs/", true), listAll("act1/void/")]);
  const voided = new Set(voids.map(v => v.pathname.split("/").pop().replace(/\.json$/, "")));
  const by = new Map(m.list.map(x => [x.code, { tickets: 0, orders: 0, money: 0, last: null }]));
  const owner = new Map(m.list.flatMap(x => [[x.code, x.code], ...(x.old || []).map(o => [o, x.code])]));
  for (const { data: r } of refs) {
    if (!r || r.status !== "done" || r.test || r.comp || r.giftFor || !r.by || !owner.has(r.by)) continue;
    const live = (r.tickets || []).filter(c => !voided.has(c));
    if (!live.length) continue;
    const s = by.get(owner.get(r.by));
    s.orders++; s.tickets += live.length;
    s.money += live.reduce((a, c) => a + priceIn(r, tierOfCode(c, cfg) || r.tier, cfg), 0);
    if (!s.last || r.at > s.last) s.last = r.at;
  }
  const rows = m.list.map(x => ({ ...x, ...by.get(x.code) }))
    .sort((a, b) => b.tickets - a.tickets || b.money - a.money || String(a.at).localeCompare(String(b.at)));
  let rank = 0, prev = null;
  rows.filter(r => !r.org).forEach((r, i) => { const k = r.tickets + ":" + r.money; if (k !== prev) { rank = i + 1; prev = k; } r.rank = r.tickets ? rank : null; });
  return rows;
}

// A marketer's own page: their numbers, their rank, and the top of the board (first names only).
export async function marketerPage(key) {
  key = String(key || "");
  if (!/^[A-Za-z0-9_-]{12,40}$/.test(key)) return null;
  const m = await loadMarketers();
  const me = m.list.find(x => x.key === key);
  if (!me) return null;
  if (me.uid) return { login: true };
  const rows = await marketerStats(m);
  const mine = rows.find(r => r.code === me.code);
  if (me.org) return orgView(mine);
  const others = rows.filter(r => !r.org && r.tickets);
  return {
    name: me.name, code: me.code, off: !!me.off, reward: m.reward,
    tickets: mine.tickets, orders: mine.orders, money: mine.money, rank: mine.rank, of: others.length,
    board: others.slice(0, 10).map(r => ({ name: r.name.split(" ")[0], tickets: r.tickets, rank: r.rank, me: r.code === me.code })),
  };
}

const orgView = x => ({ org: true, name: x.name, code: x.code, off: !!x.off, tickets: x.tickets, orders: x.orders, money: x.money, last: x.last });
// The same for an organizer who logged in.
export async function organizerPage(uid) {
  const mine = (await marketerStats()).find(x => x.org && x.uid && x.uid === uid);
  return mine ? orgView(mine) : null;
}
// The event as organizers see it, in their welcome email and on their page.
export async function eventInfo() {
  const [st, s] = await Promise.all([loadSite(), stats()]);
  return { name: st.eventName, date: st.eventDate, place: st.eventPlace, prices: st.ticketsClosed ? [] : s.tiers.filter(t => t.open && t.left > 0).map(t => ({ name: t.name, price: t.price })) };
}

// The first name on a link, for "You're buying through Kibet's link" on the ticket page. Paused links show nothing.
export async function marketerName(code) {
  code = tidyMk(code);
  if (!okMk(code)) return null;
  const rec = (await loadMarketers()).list.find(x => x.code === code && !x.off);
  return rec ? rec.name.split(" ")[0] : null;
}
