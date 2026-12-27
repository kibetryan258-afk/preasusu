// Staff logins (Turso): sign up, log in, log out, change your own password.
// GET  -> { user: { name, email, role }, enabled } for the logged-in browser, or { user: null }
// POST -> { action: "signup" | "login" | "logout" | "password", ... }
// Sign-ups can't do anything until an admin approves them and picks a role (see act1-admin.js).
import { dbConfigured, sql, checkPassword, DUMMY_HASH, ROLES, newSession, currentUser, endSession, sessionCookie, clearCookie, limited, hit, clearHits, setPassword, addStaff, hasAdmin } from "./_db.js";

const reply = (data, status = 200, cookie) => {
  const headers = { "content-type": "application/json", "cache-control": "no-store" };
  if (cookie) headers["set-cookie"] = cookie;
  return new Response(JSON.stringify(data), { status, headers });
};
const OFF = () => reply({ error: "Staff logins aren't switched on yet." }, 503);
const clean = (s, n) => String(s || "").replace(/[\u0000-\u001f<>]/g, "").trim().slice(0, n);
const ipOf = req => String(req.headers.get("x-forwarded-for") || req.headers.get("x-real-ip") || "local").split(",")[0].trim().slice(0, 64);
const MIN = 60e3;
const view = u => ({ name: u.name, email: u.email, role: u.role, ...(u.role === "organizer" && u.code ? { code: u.code } : {}) });

// The error's code and a short reason, for logs and the health check. Never the URL or token.
const why = e => [e && e.code, (e && e.message) || String(e), e && e.cause && (e.cause.code || e.cause.message)]
  .filter(Boolean).join(": ").replace(/(libsql|https?|wss?):\/\/\S+/g, "[url]").slice(0, 240);

export async function GET(req) {
  if (!dbConfigured()) return reply({ user: null, enabled: false });
  // ?check=1 -> can the site reach the database? Says only ok, or the error code.
  if (new URL(req.url).searchParams.has("check")) {
    try { await sql(); return reply({ db: "ok", admin: await hasAdmin() }); }
    catch (e) { console.error("staff db check failed:", why(e)); return reply({ db: "error", why: why(e) }, 503); }
  }
  try {
    const user = await currentUser(req);
    return reply({ user: user ? view(user) : null, enabled: true });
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
    if (b.action === "signup") {
      const name = clean(b.name, 60), email = clean(b.email, 120).toLowerCase(), pw = String(b.password || "");
      if (name.length < 2) return reply({ error: "Enter your name." }, 400);
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return reply({ error: "Enter a valid email." }, 400);
      if (pw.length < 8) return reply({ error: "Use at least 8 characters for your password." }, 400);
      if (pw.length > 200) return reply({ error: "That password is too long." }, 400);
      if (await limited("signup:" + ip, 10, 60 * MIN)) return reply({ error: "Too many sign-ups from here. Try again in an hour." }, 429);
      await hit("signup:" + ip, 60 * MIN);
      try { await addStaff({ name, email, password: pw }); }
      catch (e) {
        if (/UNIQUE/i.test(String(e && e.message))) return reply({ error: "There's already a login with this email. Log in instead, or ask an admin." }, 409);
        throw e;
      }
      return reply({ ok: true, pending: true });
    }

    if (b.action === "login") {
      const email = clean(b.email, 120).toLowerCase(), pw = String(b.password || "").slice(0, 200);
      const ek = "login:" + email, ik = "loginip:" + ip;
      if (await limited(ek, 8, 15 * MIN) || await limited(ik, 30, 15 * MIN)) return reply({ error: "Too many tries. Wait 15 minutes, then try again." }, 429);
      const r = await (await sql()).execute({ sql: "SELECT id, name, email, pass, role, code, disabled_at FROM users WHERE email = ?", args: [email] });
      const u = r.rows[0];
      const good = await checkPassword(pw, u ? String(u.pass) : DUMMY_HASH);
      // Same answer for a wrong email, a wrong password or a switched-off login.
      if (!u || !good || u.disabled_at) { await hit(ek, 15 * MIN); await hit(ik, 15 * MIN); return reply({ error: "Wrong email or password." }, 401); }
      await clearHits(ek);
      if (!ROLES.includes(String(u.role))) return reply({ error: "An admin hasn't approved your account yet. Ask them to approve it on the admin page.", pending: true }, 403);
      return reply({ ok: true, user: view(u) }, 200, sessionCookie(await newSession(String(u.id))));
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
