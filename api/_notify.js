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

// Emails everyone not emailed yet: the "tell me when tickets open" list and the home page newsletter, together.
// Someone on both lists gets one email. A batch at a time so one call stays well inside the time limit;
// the admin page calls again while some are left. Each newsletter address is emailed about an opening once.
async function waiting() {
  const [notify, news] = await Promise.all([listNotify(), listNews()]);
  const m = new Map();
  for (const x of notify) if (!x.sentAt) m.set(x.email, { email: x.email, notify: x });
  for (const x of news) if (!x.sentAt) { const o = m.get(x.email) || { email: x.email }; o.news = x; m.set(x.email, o); }
  return [...m.values()];
}
export async function waitingCounts() {
  const w = await waiting();
  return { total: w.length, notify: w.filter(x => x.notify).length, news: w.filter(x => x.news && !x.notify).length };
}
export async function sendNotify(ev, batch = 25) {
  const todo = await waiting();
  let sent = 0, failed = 0;
  for (const x of todo.slice(0, batch)) {
    try {
      await sendOpenNotice({ to: x.email, ev, news: !x.notify });
      const at = new Date().toISOString();
      if (x.notify) await save(pathOf(x.email), { ...x.notify, sentAt: at }, true);
      if (x.news) await save(newsPath(x.email), { ...x.news, sentAt: at }, true);
      sent++;
    } catch (e) { failed++; console.error("open notice failed:", String((e && e.message) || e).slice(0, 160)); }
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
