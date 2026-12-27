// Staff logins, stored in Turso (libSQL). Files starting with "_" are not routes on Vercel.
// Needs TURSO_DATABASE_URL (libsql://…) and TURSO_AUTH_TOKEN in Vercel's environment variables.
// Staff sign up at /staff/?signup, then wait: a row with no role can't do anything until an
// admin approves it on the admin page and picks a role. Admins can also add staff directly.
// Tables:
//   users        one row per staff member (email + scrypt password hash, role admin|organizer|door|NULL=waiting;
//                code is an organizer's own ticket link: /act1/?by=code)
//   sessions     logged-in browsers; only a SHA-256 of the cookie token is stored
//   attempts     counters that slow down password guessing
import crypto from "node:crypto";

let client = null, ready = null;

export const dbConfigured = () => !!process.env.TURSO_DATABASE_URL;

async function db() {
  if (client) return client;
  // "turso://" is what some dashboards show; the client wants libsql://.
  const url = String(process.env.TURSO_DATABASE_URL || "").trim().replace(/^turso:\/\//, "libsql://");
  if (!url) throw new Error("not configured");
  // The web client talks to Turso over HTTPS with no native code; a file: URL (local tests) needs the full client.
  const { createClient } = url.startsWith("file:") ? await import("@libsql/client") : await import("@libsql/client/web");
  client = createClient({ url, authToken: String(process.env.TURSO_AUTH_TOKEN || "").trim() || undefined });
  return client;
}

async function setup() {
  const c = await db();
  await c.batch([
    `CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE COLLATE NOCASE, name TEXT NOT NULL, pass TEXT NOT NULL, created_at TEXT NOT NULL, role TEXT, disabled_at TEXT, code TEXT)`,
    `CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, created_at TEXT NOT NULL, expires_at INTEGER NOT NULL)`,
    `CREATE INDEX IF NOT EXISTS sessions_user ON sessions (user_id)`,
    `CREATE TABLE IF NOT EXISTS attempts (k TEXT PRIMARY KEY, n INTEGER NOT NULL, since INTEGER NOT NULL)`,
  ], "write");
  // Databases made before staff roles existed get the new columns. Rows without a role are waiting for approval.
  for (const col of ["role TEXT", "disabled_at TEXT", "code TEXT"]) {
    try { await c.execute(`ALTER TABLE users ADD COLUMN ${col}`); } catch {}
  }
  return c;
}
// The database, with its tables made on first use.
export async function sql() {
  if (!ready) ready = setup().catch(e => { ready = null; throw e; });
  return ready;
}

// ---------- passwords ----------
const N = 16384, KEYLEN = 64;
const scrypt = (pw, salt) => new Promise((res, rej) => crypto.scrypt(pw, salt, KEYLEN, { N, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }, (e, k) => e ? rej(e) : res(k)));
export async function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  return `scrypt$${N}$${salt.toString("base64")}$${(await scrypt(pw, salt)).toString("base64")}`;
}
export async function checkPassword(pw, stored) {
  const [kind, n, salt, hash] = String(stored || "").split("$");
  if (kind !== "scrypt" || Number(n) !== N || !salt || !hash) return false;
  const got = await scrypt(pw, Buffer.from(salt, "base64")), want = Buffer.from(hash, "base64");
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}
// Used when the email isn't found, so a wrong email takes as long as a wrong password.
export const DUMMY_HASH = "scrypt$16384$AAAAAAAAAAAAAAAAAAAAAA==$" + Buffer.alloc(64).toString("base64");

// ---------- sessions ----------
export const COOKIE = "noctra_session";
export const SESSION_DAYS = 30;
const sha = s => crypto.createHash("sha256").update(s).digest("hex");

export async function newSession(userId) {
  const c = await sql(), token = crypto.randomBytes(32).toString("base64url");
  const now = Date.now();
  await c.execute({ sql: "INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)", args: [sha(token), userId, new Date(now).toISOString(), now + SESSION_DAYS * 864e5] });
  // Clear this person's expired sessions while we're here.
  await c.execute({ sql: "DELETE FROM sessions WHERE user_id = ? AND expires_at < ?", args: [userId, now] });
  return token;
}
export function cookieOf(req) {
  const m = new RegExp("(?:^|;\\s*)" + COOKIE + "=([A-Za-z0-9_-]{20,100})").exec(req.headers.get("cookie") || "");
  return m ? m[1] : "";
}
export const ROLES = ["admin", "organizer", "door"];
// The logged-in staff member for this request, or null. Switched-off staff and rows with no role don't count.
export async function currentUser(req) {
  const token = cookieOf(req);
  if (!token || !dbConfigured()) return null;
  const c = await sql();
  const r = await c.execute({ sql: "SELECT u.id, u.email, u.name, u.created_at, u.role, u.code FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ? AND u.disabled_at IS NULL", args: [sha(token), Date.now()] });
  const u = r.rows[0];
  if (!u || !ROLES.includes(String(u.role))) return null;
  return { id: String(u.id), email: String(u.email), name: String(u.name), createdAt: String(u.created_at), role: String(u.role), code: u.code ? String(u.code) : null };
}
export async function endSession(req) {
  const token = cookieOf(req);
  if (token && dbConfigured()) await (await sql()).execute({ sql: "DELETE FROM sessions WHERE token_hash = ?", args: [sha(token)] });
}
export const sessionCookie = token => `${COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}`;
export const clearCookie = () => `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;

// ---------- slowing down guessing ----------
// Returns true when key k has had `max` or more hits inside the window.
export async function limited(k, max, windowMs) {
  const c = await sql(), r = await c.execute({ sql: "SELECT n, since FROM attempts WHERE k = ?", args: [k] });
  const row = r.rows[0];
  return !!row && Date.now() - Number(row.since) < windowMs && Number(row.n) >= max;
}
export async function hit(k, windowMs) {
  const c = await sql(), now = Date.now();
  await c.execute({ sql: `INSERT INTO attempts (k, n, since) VALUES (?, 1, ?)
    ON CONFLICT(k) DO UPDATE SET n = CASE WHEN ? - since > ? THEN 1 ELSE n + 1 END, since = CASE WHEN ? - since > ? THEN ? ELSE since END`, args: [k, now, now, windowMs, now, windowMs, now] });
}
export const clearHits = async k => (await sql()).execute({ sql: "DELETE FROM attempts WHERE k = ?", args: [k] });

// ---------- staff list (managed on the admin page) ----------
export async function listStaff() {
  const r = await (await sql()).execute("SELECT id, email, name, role, code, created_at, disabled_at, (SELECT MAX(created_at) FROM sessions WHERE user_id = users.id) AS last_login FROM users ORDER BY created_at");
  return r.rows.map(u => ({ id: String(u.id), email: String(u.email), name: String(u.name), role: ROLES.includes(String(u.role)) ? String(u.role) : null, pending: !ROLES.includes(String(u.role)), code: u.code ? String(u.code) : null, createdAt: String(u.created_at), disabledAt: u.disabled_at ? String(u.disabled_at) : null, lastLogin: u.last_login ? String(u.last_login) : null }));
}
export async function getStaff(id) {
  const r = await (await sql()).execute({ sql: "SELECT id, email, name, role, disabled_at FROM users WHERE id = ?", args: [String(id || "")] });
  return r.rows[0] || null;
}
// Organizers get a code for their ticket link, made once and kept, so past sales stay theirs.
async function giveCode(id) {
  const c = await sql(), u = (await c.execute({ sql: "SELECT name, code FROM users WHERE id = ?", args: [id] })).rows[0];
  if (!u || u.code) return;
  const first = String(u.name).split(" ")[0].normalize("NFKD").toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 14) || "team";
  await c.execute({ sql: "UPDATE users SET code = ? WHERE id = ?", args: [first + "-" + crypto.randomBytes(3).toString("hex"), id] });
}
// role null = signed up, waiting for an admin to approve.
export async function addStaff({ name, email, password, role = null }) {
  const id = "u_" + crypto.randomBytes(9).toString("base64url");
  await (await sql()).execute({ sql: "INSERT INTO users (id, email, name, pass, created_at, role) VALUES (?, ?, ?, ?, ?, ?)", args: [id, email, name, await hashPassword(password), new Date().toISOString(), role] });
  if (role === "organizer") await giveCode(id);
  return id;
}
export async function hasAdmin() {
  const r = await (await sql()).execute("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND disabled_at IS NULL");
  return Number(r.rows[0].n) > 0;
}
export async function endSessionsOf(userId) {
  await (await sql()).execute({ sql: "DELETE FROM sessions WHERE user_id = ?", args: [userId] });
}
export async function setRole(id, role) {
  await (await sql()).execute({ sql: "UPDATE users SET role = ? WHERE id = ?", args: [role, id] });
  if (role === "organizer") await giveCode(id);
}
export async function setDisabled(id, off) {
  await (await sql()).execute({ sql: "UPDATE users SET disabled_at = ? WHERE id = ?", args: [off ? new Date().toISOString() : null, id] });
  if (off) await endSessionsOf(id);
}
// A new password logs the person out everywhere.
export async function setPassword(id, password) {
  await (await sql()).execute({ sql: "UPDATE users SET pass = ? WHERE id = ?", args: [await hashPassword(password), id] });
  await endSessionsOf(id);
}
export async function removeStaff(id) {
  await endSessionsOf(id);
  await (await sql()).execute({ sql: "DELETE FROM users WHERE id = ?", args: [id] });
}
