// "Tell me when tickets open": emails left on the ticket page while sales are closed.
// One doc per address (act1/notify/<hash>.json, { email, at, sentAt }), so signing up twice keeps one entry.
// Staff email the whole list from the admin Site tab once sales open; each address is emailed once.
import crypto from "node:crypto";
import { readJson, save, listAll } from "./_act1.js";
import { sendOpenNotice } from "./_mail.js";

const pathOf = email => "act1/notify/" + crypto.createHash("sha256").update(email).digest("hex").slice(0, 32) + ".json";
export const okEmail = e => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);

export async function addNotify(raw) {
  const email = String(raw || "").trim().toLowerCase().slice(0, 120);
  if (!okEmail(email)) return { error: "Enter a valid email." };
  const old = await readJson(pathOf(email));
  // Signing up again after the email went out puts them back on the list for the next opening.
  await save(pathOf(email), { email, at: (old && !old.sentAt && old.at) || new Date().toISOString(), sentAt: null }, true);
  return { ok: true };
}

export async function listNotify() {
  const docs = await listAll("act1/notify/", true);
  return docs.map(d => d.data).filter(d => d && d.email).sort((a, b) => String(a.at).localeCompare(String(b.at)));
}

// Emails the people not emailed yet, a batch at a time so one call stays well inside the time limit.
// The admin page calls again while some are left.
export async function sendNotify(ev, batch = 25) {
  const all = await listNotify(), todo = all.filter(x => !x.sentAt);
  let sent = 0, failed = 0;
  for (const x of todo.slice(0, batch)) {
    try { await sendOpenNotice({ to: x.email, ev }); await save(pathOf(x.email), { ...x, sentAt: new Date().toISOString() }, true); sent++; }
    catch (e) { failed++; console.error("open notice failed:", String((e && e.message) || e).slice(0, 160)); }
  }
  return { sent, failed, left: Math.max(0, todo.length - sent - failed) };
}

// The home page newsletter ("Claim your star"): one doc per address under news/, so joining twice keeps one entry.
// Staff see and copy the list in the admin Site tab.
const newsPath = email => "news/" + crypto.createHash("sha256").update(email).digest("hex").slice(0, 32) + ".json";
export async function addNews(raw) {
  const email = String(raw || "").trim().toLowerCase().slice(0, 120);
  if (!okEmail(email)) return { error: "Please enter a valid email address." };
  const old = await readJson(newsPath(email));
  if (old && old.email) return { ok: true, had: true };
  await save(newsPath(email), { email, at: new Date().toISOString() }, true);
  return { ok: true, had: false };
}
export async function listNews() {
  const docs = await listAll("news/", true);
  return docs.map(d => d.data).filter(d => d && d.email).sort((a, b) => String(b.at).localeCompare(String(a.at)));
}
