// Staff logins (Turso): log in, log out, change your own password, forgot password, invite links.
// Organizers log in here too, from /organizer/. They always come back as "organizer" and never as "user", so no staff
// page takes one for staff.
// GET  -> { user: { name, email, role, perms }, enabled, setup, mail } for the logged-in browser, or { user: null }
// POST -> { action: "login" | "logout" | "password" | "setup" | "forgot" | "link" | "link_use", ... }
// No open sign-up (anyone could make themselves staff): people with Staff logins access invite staff on
// the admin page, and the invite link lets the new person pick their own password. The one exception is
// "setup", which makes the very first admin while no staff login exists at all. It needs the SETUP_CODE from Vercel.
// forgot:   { email } -> emails a reset link if that email has a login. Same answer either way.
// link:     { token } -> { kind, name, email } if an invite or reset link is still good.
// link_use: { token, password } -> sets the password, uses the link up and logs in.
// name:     { name } -> an admin picks the name they go by. It also changes on their crew tag. Asked once after login (askName).
// join:     { name, email, note } -> an "Ask to join" request. Shows up in Admin > Staff for approval;
//           approving sends the usual invite email. Nobody gets in without an approval.
import crypto from "node:crypto";
import { addLog, isFullAdmin, nameTaken, chooseName, evenTime, dbConfigured, sql, checkPassword, DUMMY_HASH, INVITED, ORGANIZER, mayLogIn, permsOf, noStaffYet, addFirstAdmin, newSession, currentLogin, endSession, sessionCookie, clearCookie, take, giveBack, clearHits, setPassword, newToken, readToken, useToken, addRequest, approverEmails } from "./_db.js";
import { listAll, saveCrew, isAdminRole } from "./_act1.js";
import { mailConfigured, sendStaffLink, sendJoinRequest, SITE } from "./_mail.js";

const reply = (data, status = 200, cookie) => {
  const headers = { "content-type": "application/json", "cache-control": "no-store" };
  if (cookie) headers["set-cookie"] = cookie;
  return new Response(JSON.stringify(data), { status, headers });
};
const OFF = () => reply({ error: "Staff logins aren't switched on yet: the database isn't connected in Vercel." }, 503);
const clean = (s, n) => String(s || "").replace(/[\u0000-\u001f<>]/g, "").trim().slice(0, n);
const ipOf = req => String(req.headers.get("x-forwarded-for") || req.headers.get("x-real-ip") || "local").split(",")[0].trim().slice(0, 64);
const MIN = 60e3;
// The code typed to make the first admin, compared without giving away how much of it was right.
const sha = s => crypto.createHash("sha256").update(String(s || "").trim()).digest();
const setupCodeOk = code => String(process.env.SETUP_CODE || "").trim().length >= 8 && crypto.timingSafeEqual(sha(code), sha(process.env.SETUP_CODE));
// askName: an admin who hasn't picked the name they'll use yet.
const view = u => ({ name: u.name, email: u.email, role: u.role, perms: u.perms, admin: isFullAdmin(u.perms), askName: isFullAdmin(u.perms) && !u.named });
// Puts an admin's new name on their crew pass: the one with their email (or, without an email, an Admin tag in their old name).
async function renameTag(user, name) {
  const low = v => String(v || "").trim().toLowerCase();
  const crew = (await listAll("act1/crew/", true)).map(x => x.data).filter(c => c && !c.revokedAt);
  const mail = crew.filter(c => low(c.email) === low(user.email)), same = mail.filter(c => low(c.name) === low(user.name));
  const mine = same.length ? same : mail.length === 1 ? mail : crew.filter(c => !c.email && isAdminRole(c.role) && low(c.name) === low(user.name));
  for (const c of mine) if (c.name !== name) await saveCrew({ ...c, name });
}
const who = u => u.role === ORGANIZER ? { organizer: { name: u.name, email: u.email } } : { user: view(u) };

// The error's code and a short reason, for logs and the health check. Never the URL or token.
const why = e => [e && e.code, (e && e.message) || String(e), e && e.cause && (e.cause.code || e.cause.message)]
  .filter(Boolean).join(": ").replace(/(libsql|https?|wss?):\/\/\S+/g, "[url]").slice(0, 240);

// Only real, switched-on logins get an email.
async function sendReset(email) {
  const r = await (await sql()).execute({ sql: "SELECT id, name, email, role, perms, disabled_at FROM users WHERE email = ?", args: [email] });
  const u = r.rows[0];
  if (!u || u.disabled_at || !mayLogIn(String(u.role), u.perms)) return;
  const org = u.role === ORGANIZER;
  const token = await newToken(String(u.id), "reset", 60 * MIN);
  const sent = await sendStaffLink({ to: String(u.email), name: String(u.name), link: `${SITE()}/${org ? "organizer" : "staff"}/?link=${token}`, kind: "reset", org });
  if (!sent.sent) console.error("reset email failed for", email.replace(/^(.).*@/, "$1***@"), (sent.errors || []).join(" · "));
}

export async function GET(req) {
  if (!dbConfigured()) return reply({ user: null, enabled: false });
  // ?check=1 -> can the site reach the database? Says only ok or error; the reason goes to the log.
  if (new URL(req.url).searchParams.has("check")) {
    try { await sql(); return reply({ db: "ok" }); }
    catch (e) { console.error("staff db check failed:", why(e)); return reply({ db: "error" }, 503); }
  }
  try {
    const user = await currentLogin(req);
    return reply({ user: null, ...(user ? who(user) : {}), enabled: true, setup: user ? false : await noStaffYet(), mail: mailConfigured() });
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
      const ek = "login:" + email + "|" + ip, ak = "loginall:" + email, ik = "loginip:" + ip;
      // Counted before the password is checked; a right password takes its count back.
      const slow = () => reply({ error: "Too many tries. Wait 15 minutes, then try again." }, 429);
      if (!(await take(ik, 30, 15 * MIN))) return slow();
      // 8 tries for a login from one connection, so a stranger's wrong guesses don't lock its owner out. The much
      // higher limit from everywhere together still stops guessing spread over many connections.
      if (!(await take(ek, 8, 15 * MIN))) { await giveBack(ik); return slow(); }
      if (!(await take(ak, 100, 15 * MIN))) return slow();
      const r = await (await sql()).execute({ sql: "SELECT id, name, email, pass, role, perms, disabled_at, named_at FROM users WHERE email = ?", args: [email] });
      const u = r.rows[0];
      const good = await checkPassword(pw, u && String(u.pass) !== INVITED ? String(u.pass) : DUMMY_HASH);
      // Same answer for a wrong email, a wrong password, a switched-off login or a row with no staff role.
      if (!u || !good || u.disabled_at || !mayLogIn(String(u.role), u.perms)) return reply({ error: "Wrong email or password." }, 401);
      await clearHits(ek); await giveBack(ak); await giveBack(ik);
      return reply({ ok: true, ...who({ name: String(u.name), email: String(u.email), role: String(u.role), perms: permsOf(String(u.role), u.perms), named: !!u.named_at }) }, 200, sessionCookie(await newSession(String(u.id))));
    }

    if (b.action === "setup") {
      if (!(await take("setup:" + ip, 10, 15 * MIN))) return reply({ error: "Too many tries. Wait 15 minutes, then try again." }, 429);
      if (!setupCodeOk(b.code)) return reply({ error: process.env.SETUP_CODE ? "That setup code isn't right. It's SETUP_CODE in Vercel." : "Add SETUP_CODE (8 or more characters) in Vercel's environment variables and redeploy, then type it here." }, 403);
      const name = clean(b.name, 60), email = clean(b.email, 120).toLowerCase(), pw = String(b.password || "");
      if (name.length < 2) return reply({ error: "Enter your name." }, 400);
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return reply({ error: "Enter a valid email." }, 400);
      if (pw.length < 10) return reply({ error: "Use at least 10 characters for the password." }, 400);
      if (pw.length > 200) return reply({ error: "That password is too long." }, 400);
      const id = await addFirstAdmin({ name, email, password: pw });
      if (!id) return reply({ error: "The first admin has already been made. Log in instead." }, 409);
      await chooseName(id, name); // they just typed it
      console.log("first admin login made:", email.replace(/^(.).*@/, "$1***@"));
      return reply({ ok: true, user: view({ name, email, role: "admin", perms: permsOf("admin"), named: true }) }, 200, sessionCookie(await newSession(id)));
    }

    if (b.action === "forgot") {
      const email = clean(b.email, 120).toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return reply({ error: "Enter the email you log in with." }, 400);
      if (!(await take("forgotip:" + ip, 10, 60 * MIN)) || !(await take("forgot:" + email + "|" + ip, 3, 60 * MIN)) || !(await take("forgotall:" + email, 10, 60 * MIN))) return reply({ error: "Too many reset emails asked for. Wait an hour, or ask an admin for a reset link." }, 429);
      if (!mailConfigured()) return reply({ error: "This site can't send emails yet. Ask an admin to make you a reset link on the admin page (Staff tab)." }, 503);
      // The same answer and the same wait either way, so this can't be used to find out who is staff.
      await evenTime(sendReset(email));
      return reply({ ok: true });
    }

    if (b.action === "join") {
      const name = clean(b.name, 60), email = clean(b.email, 120).toLowerCase(), note = clean(b.note, 200);
      if (name.length < 2) return reply({ error: "Enter your name." }, 400);
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return reply({ error: "Enter a valid email." }, 400);
      if (String(b.website || "")) return reply({ ok: true }); // a hidden box only bots fill in
      if (!(await take("joinip:" + ip, 5, 60 * MIN))) return reply({ error: "Too many requests from here. Try again in an hour." }, 429);
      const r = await addRequest({ name, email, note });
      if (r === "full") return reply({ error: "Too many people are waiting right now. Ask an admin to add you directly." }, 503);
      // Tell the approvers about new requests (not repeats, not people who already have a login).
      // Once an hour and 6 times a day at most, whoever asks: a flood of fake requests mustn't use up the emails that tickets need.
      if (r === "added" && mailConfigured() && await take("joinmail", 1, 60 * MIN) && await take("joinmailday", 6, 24 * 60 * MIN)) {
        try { for (const to of (await approverEmails()).slice(0, 15)) await sendJoinRequest({ to, name, email, note }); }
        catch (e) { console.error("join request email failed:", why(e)); }
      }
      // The same answer whatever happened, so this can't be used to find out who is staff.
      return reply({ ok: true });
    }

    if (b.action === "link" || b.action === "link_use") {
      const k = "link:" + ip;
      // Only links that don't work count towards the limit.
      if (!(await take(k, 20, 15 * MIN))) return reply({ error: "Too many tries. Wait 15 minutes, then try again." }, 429);
      const token = String(b.token || "").slice(0, 120);
      if (b.action === "link") {
        const t = await readToken(token);
        if (!t) return reply({ error: "This link has expired or was already used. Ask for a new one." }, 410);
        await giveBack(k);
        return reply({ ok: true, kind: t.kind, name: t.name, email: t.email });
      }
      const pw = String(b.password || "");
      if (pw.length < 8) return reply({ error: "Use at least 8 characters for the password." }, 400);
      if (pw.length > 200) return reply({ error: "That password is too long." }, 400);
      const t = await useToken(token, pw);
      if (!t) return reply({ error: "This link has expired or was already used. Ask for a new one." }, 410);
      await giveBack(k);
      await clearHits("login:" + t.email.toLowerCase() + "|" + ip); await clearHits("loginall:" + t.email.toLowerCase());
      return reply({ ok: true, kind: t.kind, ...who(t) }, 200, sessionCookie(await newSession(t.id)));
    }

    if (b.action === "logout") {
      await endSession(req);
      return reply({ ok: true }, 200, clearCookie());
    }

    const user = await currentLogin(req);
    if (!user) return reply({ error: "Log in first." }, 401);

    if (b.action === "name") {
      if (!isFullAdmin(user.perms)) return reply({ error: "Only an admin can choose their name. Ask an admin to change yours." }, 403);
      const name = clean(b.name, 200).replace(/\s+/g, " ");
      if (name.length < 2) return reply({ error: "Enter the name you'll use." }, 400);
      if (name.length > 40) return reply({ error: "Use 40 letters or fewer, so it fits on your tag." }, 400);
      if (!(await take("name:" + user.id, 20, 60 * MIN))) return reply({ error: "That's a lot of changes. Try again in an hour." }, 429);
      if (await nameTaken(user.id, name)) return reply({ error: "Someone else on the team already uses that name. Add your last name or an initial." }, 409);
      await renameTag(user, name);
      await chooseName(user.id, name);
      if (name !== user.name) await addLog(user, "own_name", user.name + " → " + name).catch(e => console.error("staff log not saved: own_name", why(e)));
      return reply({ ok: true, user: view({ ...user, name, named: true }) });
    }

    if (b.action === "password") {
      const old = String(b.old || "").slice(0, 200), pw = String(b.password || "");
      const k = "pw:" + user.id;
      if (!(await take(k, 8, 15 * MIN))) return reply({ error: "Too many tries. Wait 15 minutes, then try again." }, 429);
      const r = await (await sql()).execute({ sql: "SELECT pass FROM users WHERE id = ?", args: [user.id] });
      if (!r.rows[0] || !(await checkPassword(old, String(r.rows[0].pass)))) return reply({ error: "Your current password is wrong." }, 400);
      await clearHits(k);
      if (pw.length < 8) return reply({ error: "Use at least 8 characters for the new password." }, 400);
      if (pw.length > 200) return reply({ error: "That password is too long." }, 400);
      await setPassword(user.id, pw); // logs out every device, then this one gets a fresh login
      return reply({ ok: true }, 200, sessionCookie(await newSession(user.id)));
    }
    return reply({ error: "Unknown action." }, 400);
  } catch (e) {
    console.error("staff " + String(b.action).slice(0, 20) + " failed:", why(e));
    return reply({ error: "Something went wrong. Try again in a minute." }, 500);
  }
}
