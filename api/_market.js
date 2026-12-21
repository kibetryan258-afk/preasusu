// Marketers: people who sell Act 1 tickets with their own link (/act1/?m=CODE). Every paid order made through a
// link is credited to that marketer (the order keeps "by": CODE), and the one who sells the most gets the reward.
// Stored at act1/marketers.json: { reward, list: [{ code, name, phone, email, note, key, at, off }] }.
// "key" is a private code for the marketer's own stats page (/act1/m/?k=KEY): it shows their sales and rank.
import crypto from "node:crypto";
import { readJson, save, listAll, loadSettings, priceIn, tierOfCode } from "./_act1.js";

const PATH = "act1/marketers.json";
const clean = (s, n) => String(s || "").replace(/[\u0000-\u001f<>]/g, "").replace(/\s+/g, " ").trim().slice(0, n);
export const tidyMk = c => String(c || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 16);
export const okMk = c => /^[A-Z0-9]{2,16}$/.test(c);
const DEFAULT_REWARD = "The marketer who sells the most tickets wins a reward from NOCTRA.";

export async function loadMarketers() {
  const d = (await readJson(PATH)) || {};
  const m = { reward: typeof d.reward === "string" ? d.reward : DEFAULT_REWARD, list: Array.isArray(d.list) ? d.list : [] };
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
  if (b.action === "mk_reward") { m.reward = clean(b.reward, 300); await store(m); return { ok: true }; }
  if (b.action === "mk_add") {
    const name = clean(b.name, 60);
    if (name.length < 2) return { error: "Type the marketer's name." };
    if (b.code && !okMk(tidyMk(b.code))) return { error: "A link code is 2 to 16 letters or numbers." };
    if (b.code && m.list.some(x => x.code === tidyMk(b.code))) return { error: "That link code is taken. Choose another." };
    if (m.list.length >= 300) return { error: "That's the most marketers the list can hold." };
    const rec = { rnd: true, code: codeFor(m, name, b.code), name, phone: clean(b.phone, 20), email: clean(b.email, 120), note: clean(b.note, 120), key: crypto.randomBytes(12).toString("base64url"), at: new Date().toISOString(), off: false };
    m.list.push(rec); await store(m); return { ok: true, code: rec.code };
  }
  const rec = m.list.find(x => x.code === tidyMk(b.code));
  if (!rec) return { error: "That marketer isn't on the list." };
  if (b.action === "mk_edit") {
    if (b.name !== undefined) { const n = clean(b.name, 60); if (n.length < 2) return { error: "Type the marketer's name." }; rec.name = n; }
    if (b.phone !== undefined) rec.phone = clean(b.phone, 20);
    if (b.email !== undefined) rec.email = clean(b.email, 120);
    if (b.note !== undefined) rec.note = clean(b.note, 120);
    if (b.off !== undefined) rec.off = !!b.off;
    await store(m); return { ok: true };
  }
  if (b.action === "mk_newkey") { rec.key = crypto.randomBytes(12).toString("base64url"); await store(m); return { ok: true }; }
  if (b.action === "mk_remove") { m.list = m.list.filter(x => x !== rec); await store(m); return { ok: true }; }
  return { error: "Unknown action." };
}

// Who sold what: real paid orders only (no test orders, no guest list), cancelled tickets left out.
// Ranked by tickets sold, then by money. A group ticket counts once per person it lets in.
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
  rows.forEach((r, i) => { const k = r.tickets + ":" + r.money; if (k !== prev) { rank = i + 1; prev = k; } r.rank = r.tickets ? rank : null; });
  return rows;
}

// A marketer's own page: their numbers, their rank, and the top of the board (first names only).
export async function marketerPage(key) {
  key = String(key || "");
  if (!/^[A-Za-z0-9_-]{12,40}$/.test(key)) return null;
  const m = await loadMarketers();
  const me = m.list.find(x => x.key === key);
  if (!me) return null;
  const rows = await marketerStats(m);
  const mine = rows.find(r => r.code === me.code);
  return {
    name: me.name, code: me.code, off: !!me.off, reward: m.reward,
    tickets: mine.tickets, orders: mine.orders, money: mine.money, rank: mine.rank, of: rows.filter(r => r.tickets).length,
    board: rows.filter(r => r.tickets).slice(0, 10).map(r => ({ name: r.name.split(" ")[0], tickets: r.tickets, rank: r.rank, me: r.code === me.code })),
  };
}

// The first name on a link, for "You're buying through Kibet's link" on the ticket page. Paused links show nothing.
export async function marketerName(code) {
  code = tidyMk(code);
  if (!okMk(code)) return null;
  const rec = (await loadMarketers()).list.find(x => x.code === code && !x.off);
  return rec ? rec.name.split(" ")[0] : null;
}
