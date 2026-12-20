// Staff logins (Turso): log in, log out, change your own password.
// GET  -> { user: { name, email, role, perms }, enabled, setup } for the logged-in browser, or { user: null }
// POST -> { action: "login" | "logout" | "password" | "setup", ... }
// No sign-up: people with Staff logins access add staff on the admin page. The one exception is
// "setup", which makes the very first admin while no staff login exists at all.
import { dbConfigured, sql, checkPassword, DUMMY_HASH, ROLES, permsOf, noStaffYet, addFirstAdmin, newSession, currentUser, endSession, sessionCookie, clearCookie, limited, hit, clearHits, setPassword } from "./_db.js";

const reply = (data, status = 200, cookie) => {
  const headers = { "content-type": "application/json", "cache-control": "no-store" };
  if (cookie) headers["set-cookie"] = cookie;
  return new Response(JSON.stringify(data), { status, headers });
};
const OFF = () => reply({ error: "Staff logins aren't switched on yet: the database isn't connected in Vercel." }, 503);
const clean = (s, n) => String(s || "").replace(/[\u0000-\u001f<>]/g, "").trim().slice(0, n);
const ipOf = req => String(req.headers.get("x-forwarded-for") || req.headers.get("x-real-ip") || "local").split(",")[0].trim().slice(0, 64);
const MIN = 60e3;
const view = u => ({ name: u.name, email: u.email, role: u.role, perms: u.perms });

// The error's code and a short reason, for logs and the health check. Never the URL or token.
const why = e => [e && e.code, (e && e.message) || String(e), e && e.cause && (e.cause.code || e.cause.message)]
  .filter(Boolean).join(": ").replace(/(libsql|https?|wss?):\/\/\S+/g, "[url]").slice(0, 240);

export async function GET(req) {
  if (!dbConfigured()) return reply({ user: null, enabled: false });
  // ?check=1 -> can the site reach the database? Says only ok, or the error code.
  if (new URL(req.url).searchParams.has("check")) {
    try { await sql(); return reply({ db: "ok" }); }
    catch (e) { console.error("staff db check failed:", why(e)); return reply({ db: "error", why: why(e) }, 503); }
  }
  try {
    const user = await currentUser(req);
    return reply({ user: user ? view(user) : null, enabled: true, setup: user ? false : await noStaffYet() });
  } catch (e) {
    console.error("staff GET failed:", why(e));
    return reply({ error: "Couldn't check your login. Try again in a minute." }, 503);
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
    if (b.action === "login") {
      const email = clean(b.email, 120).toLowerCase(), pw = String(b.password || "").slice(0, 200);
      const ek = "login:" + email, ik = "loginip:" + ip;
      if (await limited(ek, 8, 15 * MIN) || await limited(ik, 30, 15 * MIN)) return reply({ error: "Too many tries. Wait 15 minutes, then try again." }, 429);
      const r = await (await sql()).execute({ sql: "SELECT id, name, email, pass, role, perms, disabled_at FROM users WHERE email = ?", args: [email] });
      const u = r.rows[0];
      const good = await checkPassword(pw, u ? String(u.pass) : DUMMY_HASH);
      // Same answer for a wrong email, a wrong password, a switched-off login or a row with no staff role.
      if (!u || !good || u.disabled_at || !ROLES.includes(String(u.role)) || !permsOf(String(u.role), u.perms).length) { await hit(ek, 15 * MIN); await hit(ik, 15 * MIN); return reply({ error: "Wrong email or password." }, 401); }
      await clearHits(ek);
      return reply({ ok: true, user: { name: String(u.name), email: String(u.email), role: String(u.role), perms: permsOf(String(u.role), u.perms) } }, 200, sessionCookie(await newSession(String(u.id))));
    }

    if (b.action === "setup") {
      if (await limited("setup:" + ip, 10, 15 * MIN)) return reply({ error: "Too many tries. Wait 15 minutes, then try again." }, 429);
      await hit("setup:" + ip, 15 * MIN);
      const name = clean(b.name, 60), email = clean(b.email, 120).toLowerCase(), pw = String(b.password || "");
      if (name.length < 2) return reply({ error: "Enter your name." }, 400);
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return reply({ error: "Enter a valid email." }, 400);
      if (pw.length < 10) return reply({ error: "Use at least 10 characters for the password." }, 400);
      if (pw.length > 200) return reply({ error: "That password is too long." }, 400);
      const id = await addFirstAdmin({ name, email, password: pw });
      if (!id) return reply({ error: "The first admin has already been made. Log in instead." }, 409);
      console.log("first admin login made:", email.replace(/^(.).*@/, "$1***@"));
      return reply({ ok: true, user: { name, email, role: "admin", perms: permsOf("admin") } }, 200, sessionCookie(await newSession(id)));
    }

    if (b.action === "logout") {
      await endSession(req);
      return reply({ ok: true }, 200, clearCookie());
    }

    const user = await currentUser(req);
    if (!user) return reply({ error: "Log in first." }, 401);

    if (b.action === "password") {
      const old = String(b.old || "").slice(0, 200), pw = String(b.password || "");
      const k = "pw:" + user.id;
      if (await limited(k, 8, 15 * MIN)) return reply({ error: "Too many tries. Wait 15 minutes, then try again." }, 429);
      const r = await (await sql()).execute({ sql: "SELECT pass FROM users WHERE id = ?", args: [user.id] });
      if (!r.rows[0] || !(await checkPassword(old, String(r.rows[0].pass)))) { await hit(k, 15 * MIN); return reply({ error: "Your current password is wrong." }, 400); }
      if (pw.length < 8) return reply({ error: "Use at least 8 characters for the new password." }, 400);
      if (pw.length > 200) return reply({ error: "That password is too long." }, 400);
      await setPassword(user.id, pw); // logs out every device, then this one gets a fresh login
      await clearHits(k);
      return reply({ ok: true }, 200, sessionCookie(await newSession(user.id)));
    }
    return reply({ error: "Unknown action." }, 400);
  } catch (e) {
    console.error("staff " + String(b.action).slice(0, 20) + " failed:", why(e));
    return reply({ error: "Something went wrong. Try again in a minute." }, 500);
  }
}
