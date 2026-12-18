// Website accounts (Turso): sign up, log in, log out, and the Act 1 tickets linked to the account.
// GET  -> { user, tickets } for the logged-in browser, or { user: null }
// POST -> { action: "signup" | "login" | "logout" | "link" | "unlink", ... }
// Tickets are linked by payment reference + the email it was paid with (the same proof as
// "lost my tickets"), never by account email: the site can't check who owns an email yet.
import crypto from "node:crypto";
import { readJson, tierOfCode, loadSettings, findByRef } from "./_act1.js";
import { dbConfigured, sql, hashPassword, checkPassword, DUMMY_HASH, newSession, currentUser, endSession, sessionCookie, clearCookie, limited, hit, clearHits, linkOrder, ordersOf, unlinkOrder } from "./_db.js";

const reply = (data, status = 200, cookie) => {
  const headers = { "content-type": "application/json", "cache-control": "no-store" };
  if (cookie) headers["set-cookie"] = cookie;
  return new Response(JSON.stringify(data), { status, headers });
};
const OFF = () => reply({ error: "Accounts aren't switched on yet. Try again later." }, 503);
const clean = (s, n) => String(s || "").replace(/[\u0000-\u001f<>]/g, "").trim().slice(0, n);
const ipOf = req => String(req.headers.get("x-forwarded-for") || req.headers.get("x-real-ip") || "local").split(",")[0].trim().slice(0, 64);
const MIN = 60e3;

// The account's tickets, read from the Act 1 order records in Blob.
async function ticketsOf(userId) {
  const cfg = await loadSettings(), out = [];
  for (const { ref } of await ordersOf(userId)) {
    const rec = await readJson(`act1/refs/${ref}.json`);
    if (!rec || rec.status !== "done") continue;
    for (const code of rec.tickets || []) {
      const tier = tierOfCode(code, cfg) || rec.tier;
      const [voided, used] = await Promise.all([readJson(`act1/void/${tier}/${code}.json`), readJson(`act1/used/${code}.json`)]);
      if (voided) continue; // refunded, or replaced by a change of type
      out.push({ code, ref, tier, tierName: (cfg.tiers[tier] || {}).name || tier, name: rec.name, usedAt: used ? used.at : null, test: !!rec.test, comp: !!rec.comp, boughtAt: rec.at });
    }
  }
  return out;
}

export async function GET(req) {
  if (!dbConfigured()) return reply({ user: null, enabled: false });
  try {
    const user = await currentUser(req);
    if (!user) return reply({ user: null, enabled: true });
    return reply({ user: { name: user.name, email: user.email, since: user.createdAt }, enabled: true, tickets: await ticketsOf(user.id) });
  } catch {
    return reply({ error: "Your account couldn't load. Try again in a minute." }, 503);
  }
}

export async function POST(req) {
  if (!dbConfigured()) return OFF();
  // JSON only: a plain form on another site can't send this, which blocks cross-site posts.
  if (!String(req.headers.get("content-type") || "").includes("application/json")) return reply({ error: "Bad request." }, 415);
  let b;
  try { b = await req.json(); } catch { return reply({ error: "Bad request." }, 400); }
  const ip = ipOf(req);
  try {
    if (b.action === "signup") {
      const name = clean(b.name, 60), email = clean(b.email, 120).toLowerCase(), pw = String(b.password || "");
      if (name.length < 2) return reply({ error: "Enter your name." }, 400);
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return reply({ error: "Enter a valid email." }, 400);
      if (pw.length < 8) return reply({ error: "Use at least 8 characters for your password." }, 400);
      if (pw.length > 200) return reply({ error: "That password is too long." }, 400);
      if (await limited("signup:" + ip, 10, 60 * MIN)) return reply({ error: "Too many new accounts from here. Try again in an hour." }, 429);
      await hit("signup:" + ip, 60 * MIN);
      const c = await sql(), id = "u_" + crypto.randomBytes(9).toString("base64url");
      try {
        await c.execute({ sql: "INSERT INTO users (id, email, name, pass, created_at) VALUES (?, ?, ?, ?, ?)", args: [id, email, name, await hashPassword(pw), new Date().toISOString()] });
      } catch (e) {
        if (/UNIQUE/i.test(String(e && e.message))) return reply({ error: "There's already an account with this email. Log in instead." }, 409);
        throw e;
      }
      return reply({ ok: true, user: { name, email } }, 200, sessionCookie(await newSession(id)));
    }

    if (b.action === "login") {
      const email = clean(b.email, 120).toLowerCase(), pw = String(b.password || "").slice(0, 200);
      const ek = "login:" + email, ik = "loginip:" + ip;
      if (await limited(ek, 8, 15 * MIN) || await limited(ik, 30, 15 * MIN)) return reply({ error: "Too many tries. Wait 15 minutes, then try again." }, 429);
      const r = await (await sql()).execute({ sql: "SELECT id, name, email, pass FROM users WHERE email = ?", args: [email] });
      const u = r.rows[0];
      const good = await checkPassword(pw, u ? String(u.pass) : DUMMY_HASH);
      if (!u || !good) { await hit(ek, 15 * MIN); await hit(ik, 15 * MIN); return reply({ error: "Wrong email or password." }, 401); }
      await clearHits(ek);
      return reply({ ok: true, user: { name: String(u.name), email: String(u.email) } }, 200, sessionCookie(await newSession(String(u.id))));
    }

    if (b.action === "logout") {
      await endSession(req);
      return reply({ ok: true }, 200, clearCookie());
    }

    const user = await currentUser(req);
    if (!user) return reply({ error: "Log in first." }, 401);

    if (b.action === "link") {
      const ref = clean(b.ref, 64).toUpperCase(), email = clean(b.email, 120);
      const k = "link:" + user.id;
      if (await limited(k, 15, 15 * MIN)) return reply({ error: "Too many tries. Wait 15 minutes, then try again." }, 429);
      const found = await findByRef(ref, email);
      if (!found) { await hit(k, 15 * MIN); return reply({ error: "No tickets found for that reference and email. Use the email the tickets were paid with." }, 404); }
      await linkOrder(user.id, ref);
      return reply({ ok: true, added: found.tickets.length, tickets: await ticketsOf(user.id) });
    }
    if (b.action === "unlink") {
      await unlinkOrder(user.id, clean(b.ref, 64).toUpperCase());
      return reply({ ok: true, tickets: await ticketsOf(user.id) });
    }
    return reply({ error: "Unknown action." }, 400);
  } catch {
    return reply({ error: "Something went wrong. Try again in a minute." }, 500);
  }
}
