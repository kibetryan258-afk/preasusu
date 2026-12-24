// Passing a ticket to someone else from the ticket page.
//   start:   the holder says who gets it; a 6-digit code goes to the email the ticket is held under
//   confirm: with that code the old ticket is cancelled and the new person gets a new one by email
// Knowing a ticket code isn't enough to move it, and the old QR code stops working straight away.
// The new code is never shown to the person passing it on.
import crypto from "node:crypto";
import { sql, limited, hit } from "./_db.js";
import { readJson, save, remove, tierOfCode, newCode, loadSettings, tierLabel } from "./_act1.js";
import { mailConfigured, sendTickets, sendTransferCode } from "./_mail.js";
import { loadSite, venueOf } from "./_site.js";

// How many times one ticket can change hands. The count travels with the ticket, through upgrades too.
export const MAX_TRANSFERS = 2;
const leftOf = t => Math.max(0, MAX_TRANSFERS - (Number(t.transfers) || 0));
const LIFE = 15 * 60e3, HOUR = 3600e3;
const clean = (s, n) => String(s || "").replace(/[\u0000-\u001f<>]/g, "").trim().slice(0, n);
const okEmail = e => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);
const hash = (code, pin) => crypto.createHash("sha256").update(code + ":" + pin).digest("hex");
const mask = e => String(e).replace(/^(.)[^@]*@/, "$1•••@");
const pathOf = c => `act1/transfer/${c}.json`;

// The ticket, if it can still be passed on: { c, tier, t, rec, cfg } or { error, status }.
async function ticketFor(code) {
  const cfg = await loadSettings(), c = String(code || "").toUpperCase().trim(), tier = tierOfCode(c, cfg);
  if (!tier) return { error: "That doesn't look like a ticket code.", status: 400 };
  const [t, voided, used] = await Promise.all([readJson(`act1/tickets/${tier}/${c}.json`), readJson(`act1/void/${tier}/${c}.json`), readJson(`act1/used/${c}.json`)]);
  if (!t) return { error: "Ticket not found. Check the code.", status: 404 };
  if (voided) return { error: voided.passed ? "This ticket was already transferred." : "This ticket was cancelled.", status: 409 };
  if (used) return { error: "This ticket was already used at the door.", status: 409 };
  const rec = t.ref && await readJson(`act1/refs/${t.ref}.json`);
  if (!rec || rec.status !== "done") return { error: "This ticket isn't ready yet. Try again in a minute.", status: 409 };
  if (!leftOf(t)) return { error: `This ticket has already been transferred ${MAX_TRANSFERS} times, so it can't be transferred again.`, status: 409 };
  if (!t.email) return { error: "This ticket has no email on it, so we can't check it's yours. Email noctranbo@gmail.com.", status: 409 };
  return { c, tier, t, rec, cfg };
}

// What became of the tickets saved on someone's phone: { code: { state, ... } }.
//   ok        still good (with usedAt once it's been scanned)
//   changed   staff moved it to another type: the new code and type, and up: true when it's a dearer one
//   passed    transferred to someone else (their new code is never given out here)
//   cancelled
// A change can be followed by another one, so it walks along until it reaches the ticket that counts now.
export async function ticketStates(codes) {
  const cfg = await loadSettings(), out = {};
  const list = [...new Set((Array.isArray(codes) ? codes : []).map(c => String(c || "").toUpperCase().trim()))].slice(0, 50);
  await Promise.all(list.map(async first => {
    const from = tierOfCode(first, cfg);
    if (!from) return;
    let c = first, tier = from;
    for (let i = 0; i < 8; i++) {
      const v = await readJson(`act1/void/${tier}/${c}.json`);
      if (!v) break;
      if (v.passed) { out[first] = { state: "passed" }; return; }
      const nextTier = v.movedTo && tierOfCode(v.movedTo, cfg);
      if (!nextTier) { out[first] = { state: "cancelled" }; return; }
      c = v.movedTo; tier = nextTier;
    }
    const [t, used] = await Promise.all([readJson(`act1/tickets/${tier}/${c}.json`), readJson(`act1/used/${c}.json`)]);
    if (!t) return; // not known here: the phone keeps what it has
    out[first] = { state: c === first ? "ok" : "changed", tier, tierName: cfg.tiers[tier].name, usedAt: used ? used.at : null, left: leftOf(t),
      ...(c === first ? {} : { code: c, from: cfg.tiers[from].name, up: cfg.tiers[tier].price > cfg.tiers[from].price }) };
  }));
  return out;
}

export async function transferStart(b, ip) {
  const name = clean(b.name, 80), email = clean(b.email, 120).toLowerCase();
  if (name.length < 2) return [{ error: "Enter the name of the person getting the ticket." }, 400];
  if (!okEmail(email)) return [{ error: "Enter their email. Their new ticket is sent there." }, 400];
  if (!mailConfigured()) return [{ error: "We can't send emails right now, so tickets can't be transferred. Try again later." }, 503];
  if (await limited("trip:" + ip, 15, HOUR)) return [{ error: "Too many tries. Wait an hour and try again." }, 429];
  await hit("trip:" + ip, HOUR);
  const x = await ticketFor(b.code);
  if (x.error) return [{ error: x.error }, x.status];
  if (email === String(x.t.email).trim().toLowerCase()) return [{ error: "This ticket is already under that email. Enter the other person's email." }, 400];
  if (await limited("trsend:" + x.c, 4, HOUR)) return [{ error: "We've already sent codes for this ticket. Wait an hour and try again." }, 429];
  await hit("trsend:" + x.c, HOUR);
  const pin = String(crypto.randomInt(0, 1e6)).padStart(6, "0");
  await save(pathOf(x.c), { h: hash(x.c, pin), name, email, exp: Date.now() + LIFE }, true);
  const r = await sendTransferCode({ to: x.t.email, name: x.t.name, pin, toName: name, toEmail: email, code: x.c, tierName: tierLabel(x.cfg, x.tier) });
  if (!r.sent) return [{ error: "The code didn't send. Try again in a minute." }, 502];
  return [{ ok: true, sentTo: mask(x.t.email) }, 200];
}

export async function transferConfirm(b) {
  const x = await ticketFor(b.code);
  if (x.error) return [{ error: x.error }, x.status];
  const { c, tier, t, rec, cfg } = x, ask = await readJson(pathOf(c)), pin = String(b.pin || "").replace(/\D/g, "");
  if (!ask || Date.now() > ask.exp) return [{ error: "That code has run out. Start again to get a new one.", again: true }, 410];
  if (await limited("trpin:" + c, 6, LIFE)) return [{ error: "Too many wrong codes. Wait 15 minutes and start again." }, 429];
  if (hash(c, pin) !== ask.h) { await hit("trpin:" + c, LIFE); return [{ error: "That code isn't right. Check the email and try again." }, 400]; }

  const at = new Date().toISOString(), code = newCode(c.slice(0, 2)), refPath = `act1/refs/${t.ref}.json`;
  const holder = { name: ask.name, email: ask.email, phone: "", note: "", at, passed: true };
  const next = { ...t, code, name: ask.name, email: ask.email, phone: "", movedFrom: c, movedAt: at, transfers: (Number(t.transfers) || 0) + 1 }; delete next.note; delete next.editedAt;
  const put = "INSERT INTO kv (path, data, created_at, updated_at) VALUES (?, ?, ?, ?)";
  // All or nothing. The order is changed in place, so two friends' tickets can move at the same moment.
  try {
    await (await sql()).batch([
      { sql: put, args: [`act1/void/${tier}/${c}.json`, JSON.stringify({ at, reason: `Transferred to ${ask.name}: ${code}`, movedTo: code, passed: true }), at, at] },
      { sql: put, args: [`act1/tickets/${tier}/${code}.json`, JSON.stringify(next), at, at] },
      { sql: `UPDATE kv SET data = json_set(data, '$.tickets[#]', ?, '$.holders."${code}"', json(?)), updated_at = ? WHERE path = ?`, args: [code, JSON.stringify(holder), at, refPath] },
    ], "write");
  } catch (e) {
    if (await readJson(`act1/void/${tier}/${c}.json`)) return [{ error: "This ticket was already transferred." }, 409]; // pressed twice
    throw e;
  }
  // Scanned at the door in the same moment: the old ticket got someone in, so the new one mustn't.
  if (await readJson(`act1/used/${c}.json`)) {
    await save(`act1/void/${tier}/${code}.json`, { at, reason: "The first ticket was used at the door" }, true);
    return [{ error: "This ticket was just used at the door." }, 409];
  }
  await remove(pathOf(c)).catch(() => {});
  let emailed = false;
  try {
    const st = await loadSite(), ev = { name: st.eventName, date: st.eventDate, place: st.eventPlace, instagram: st.instagramUrl, venue: venueOf(st, "holders") };
    emailed = !!(await sendTickets({ to: ask.email, name: ask.name, ref: t.ref, tickets: [{ code, tier, tierName: tierLabel(cfg, tier) }], test: !!rec.test, total: "", ev, from: String(t.name || "").split(" ")[0], movesLeft: leftOf(next) })).sent;
  } catch (e) { console.error("transfer email failed:", String((e && e.message) || e).slice(0, 160)); }
  return [{ ok: true, name: ask.name, email: ask.email, emailed }, 200];
}
