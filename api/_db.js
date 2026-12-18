// Website accounts, stored in Turso (libSQL). Files starting with "_" are not routes on Vercel.
// Needs TURSO_DATABASE_URL (libsql://…) and TURSO_AUTH_TOKEN in Vercel's environment variables.
// Tables:
//   users        one row per account (email + scrypt password hash)
//   sessions     logged-in browsers; only a SHA-256 of the cookie token is stored
//   user_orders  Act 1 payment references linked to an account (the tickets stay in Blob)
//   attempts     counters that slow down password guessing and sign-up spam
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
    `CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE COLLATE NOCASE, name TEXT NOT NULL, pass TEXT NOT NULL, created_at TEXT NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, created_at TEXT NOT NULL, expires_at INTEGER NOT NULL)`,
    `CREATE INDEX IF NOT EXISTS sessions_user ON sessions (user_id)`,
    `CREATE TABLE IF NOT EXISTS user_orders (user_id TEXT NOT NULL, ref TEXT NOT NULL, added_at TEXT NOT NULL, PRIMARY KEY (user_id, ref))`,
    `CREATE TABLE IF NOT EXISTS attempts (k TEXT PRIMARY KEY, n INTEGER NOT NULL, since INTEGER NOT NULL)`,
  ], "write");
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
// The logged-in user for this request, or null.
export async function currentUser(req) {
  const token = cookieOf(req);
  if (!token || !dbConfigured()) return null;
  const c = await sql();
  const r = await c.execute({ sql: "SELECT u.id, u.email, u.name, u.created_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ?", args: [sha(token), Date.now()] });
  const u = r.rows[0];
  return u ? { id: String(u.id), email: String(u.email), name: String(u.name), createdAt: String(u.created_at) } : null;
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

// ---------- linked orders ----------
export async function linkOrder(userId, ref) {
  await (await sql()).execute({ sql: "INSERT OR IGNORE INTO user_orders (user_id, ref, added_at) VALUES (?, ?, ?)", args: [userId, ref, new Date().toISOString()] });
}
export async function ordersOf(userId) {
  const r = await (await sql()).execute({ sql: "SELECT ref, added_at FROM user_orders WHERE user_id = ? ORDER BY added_at DESC LIMIT 100", args: [userId] });
  return r.rows.map(x => ({ ref: String(x.ref), addedAt: String(x.added_at) }));
}
export async function unlinkOrder(userId, ref) {
  await (await sql()).execute({ sql: "DELETE FROM user_orders WHERE user_id = ? AND ref = ?", args: [userId, ref] });
}
