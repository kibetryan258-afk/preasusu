// Staff logins, stored in Turso (libSQL). Files starting with "_" are not routes on Vercel.
// Needs the database's URL and token in Vercel's environment variables: the Turso integration on Vercel
// TURSO_DATABASE_URL / TURSO_AUTH_TOKEN (the noctranbo database); the Vercel integration's NOCTRA_TURSO_* are a fallback.
// There is no public sign-up: an admin adds staff on the admin page.
// Tables:
//   users        one row per staff member (email + scrypt password hash, role admin|door|staff, perms).
//                Organizers log in from here too, with role "organizer": they are not staff, and currentUser never returns them.
//   sessions     logged-in browsers; only a SHA-256 of the cookie token is stored
//   attempts     counters that slow down password guessing
//   requests     "Ask to join" requests from /staff/, waiting for someone with Staff logins access to approve or decline
//   tokens       one-time links: "invite" (a new login picks its password) and "reset" (forgot password); only a SHA-256 is stored
//   staff_log    who did what on the admin page; rows are only ever added
//   kv           tickets, orders, crew passes and settings, one JSON row per path (was Vercel Blob)
import crypto from "node:crypto";

let client = null, ready = null;

// TURSO_DATABASE_URL / TURSO_AUTH_TOKEN first: that's the noctranbo database. The Vercel integration's
// NOCTRA_ names are only used when those aren't set.
const env = () => {
  const e = process.env;
  if (e.TURSO_DATABASE_URL) return { url: e.TURSO_DATABASE_URL, token: e.TURSO_AUTH_TOKEN };
  return { url: e.NOCTRA_TURSO_DATABASE_URL, token: e.NOCTRA_TURSO_AUTH_TOKEN };
};
export const dbConfigured = () => !!env().url;

async function db() {
  if (client) return client;
  // "turso://" is what some dashboards show; the client wants libsql://.
  const { url: rawUrl, token } = env();
  const url = String(rawUrl || "").trim().replace(/^turso:\/\//, "libsql://");
  if (!url) throw new Error("not configured");
  // The web client talks to Turso over HTTPS with no native code; a file: URL (local tests) needs the full client.
  const { createClient } = url.startsWith("file:") ? await import("@libsql/client") : await import("@libsql/client/web");
  client = createClient({ url, authToken: String(token || "").trim() || undefined });
  return client;
}

async function setup() {
  const c = await db();
  await c.batch([
    `CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE COLLATE NOCASE, name TEXT NOT NULL, pass TEXT NOT NULL, created_at TEXT NOT NULL, role TEXT, disabled_at TEXT)`,
    `CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, created_at TEXT NOT NULL, expires_at INTEGER NOT NULL)`,
    `CREATE INDEX IF NOT EXISTS sessions_user ON sessions (user_id)`,
    `CREATE TABLE IF NOT EXISTS attempts (k TEXT PRIMARY KEY, n INTEGER NOT NULL, since INTEGER NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS requests (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE COLLATE NOCASE, name TEXT NOT NULL, note TEXT, created_at TEXT NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS tokens (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, kind TEXT NOT NULL, created_at TEXT NOT NULL, expires_at INTEGER NOT NULL, created_by TEXT)`,
    `CREATE TABLE IF NOT EXISTS staff_log (at TEXT NOT NULL, user_id TEXT, who TEXT NOT NULL, action TEXT NOT NULL, target TEXT NOT NULL)`,
    `CREATE INDEX IF NOT EXISTS staff_log_at ON staff_log (at)`,
    `CREATE TABLE IF NOT EXISTS kv (path TEXT PRIMARY KEY, data TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
  ], "write");
  // Older databases get the newer columns. Only the missing ones are added, so a warm database
  // costs one extra query here instead of three failing ones (each a round trip to the database).
  const have = new Set((await c.execute("PRAGMA table_info(users)")).rows.map(r => String(r.name)));
  for (const col of ["role TEXT", "disabled_at TEXT", "perms TEXT", "named_at TEXT"]) {
    if (!have.has(col.split(" ")[0])) { try { await c.execute(`ALTER TABLE users ADD COLUMN ${col}`); } catch {} }
  }
  const tokenCols = (await c.execute("PRAGMA table_info(tokens)")).rows.map(r => String(r.name));
  if (!tokenCols.includes("created_by")) { try { await c.execute("ALTER TABLE tokens ADD COLUMN created_by TEXT"); } catch {} }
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
  // Tidy up while we're here: everyone's expired logins, and guess counters older than a day.
  await c.batch([
    { sql: "DELETE FROM sessions WHERE expires_at < ?", args: [now] },
    { sql: "DELETE FROM attempts WHERE since < ?", args: [now - 864e5] },
  ], "write");
  return token;
}
export function cookieOf(req) {
  const m = new RegExp("(?:^|;\\s*)" + COOKIE + "=([A-Za-z0-9_-]{20,100})").exec(req.headers.get("cookie") || "");
  return m ? m[1] : "";
}
export const ROLES = ["admin", "door", "staff"];
// What each staff login may do, ticked per person on the admin page.
export const PERMS = {
  find: "Find tickets",       // orders, search, CSV, overview
  edit: "Edit tickets",       // edit details, change type, cancel/restore, undo check-in, resend
  guests: "Guest list",       // free tickets
  crew: "Crew passes",        // make, revoke, email and print crew tags
  door: "Door scanner",       // scan tickets and crew passes in
  settings: "Ticket settings",// prices, numbers on sale, ticket types
  site: "Main website",       // all home page text, countdown, close ticket sales
  staff: "Staff logins",      // add staff and change their access
};
export const ALL_PERMS = Object.keys(PERMS);
// Admin rows have every permission; door rows the scanner; "staff" rows what was ticked.
export function permsOf(role, perms) {
  if (role === "admin") return ALL_PERMS.slice();
  let list = [];
  try { list = JSON.parse(perms || "[]"); } catch {}
  list = Array.isArray(list) ? ALL_PERMS.filter(p => list.includes(p)) : [];
  if (role === "door" && !list.length) list = ["door"];
  return list;
}
// The role stored with a set of permissions, so older pages keep working.
export const roleFor = perms => perms.length === ALL_PERMS.length ? "admin" : perms.length === 1 && perms[0] === "door" ? "door" : "staff";
export const cleanPerms = list => ALL_PERMS.filter(p => Array.isArray(list) && list.includes(p));
// Organizers (Admin > Organizers): a login that only opens their own sales page at /organizer/.
export const ORGANIZER = "organizer";
export const mayLogIn = (role, perms) => role === ORGANIZER || (ROLES.includes(role) && permsOf(role, perms).length > 0);
// The logged-in staff member for this request, or null. Organizers, switched-off staff and rows with no role don't count.
export async function currentUser(req) {
  const u = await currentLogin(req);
  return u && u.role !== ORGANIZER ? u : null;
}
// Whoever is logged in, staff or organizer. Only for things every login may do; anything for staff uses currentUser.
export async function currentLogin(req) {
  const token = cookieOf(req);
  if (!token || !dbConfigured()) return null;
  const c = await sql();
  const r = await c.execute({ sql: "SELECT u.id, u.email, u.name, u.created_at, u.role, u.perms, u.named_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ? AND u.disabled_at IS NULL", args: [sha(token), Date.now()] });
  const u = r.rows[0];
  if (!u || !mayLogIn(String(u.role), u.perms)) return null;
  const perms = u.role === ORGANIZER ? [] : permsOf(String(u.role), u.perms);
  return { id: String(u.id), email: String(u.email), name: String(u.name), createdAt: String(u.created_at), role: String(u.role), perms, named: !!u.named_at };
}
export async function endSession(req) {
  const token = cookieOf(req);
  if (token && dbConfigured()) await (await sql()).execute({ sql: "DELETE FROM sessions WHERE token_hash = ?", args: [sha(token)] });
}
export const sessionCookie = token => `${COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}`;
export const clearCookie = () => `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;

// ---------- the name an admin goes by ----------
export const isFullAdmin = perms => ALL_PERMS.every(p => (perms || []).includes(p));
// True when another staff login already uses this name. The door checks admins by name, so two can't share one.
export async function nameTaken(id, name) {
  const r = await (await sql()).execute({ sql: "SELECT name FROM users WHERE id != ? AND disabled_at IS NULL AND role IS NOT NULL AND role != ?", args: [id, ORGANIZER] });
  return r.rows.some(u => String(u.name).trim().toLowerCase() === name.toLowerCase());
}
export async function chooseName(id, name) {
  await (await sql()).execute({ sql: "UPDATE users SET name = ?, named_at = ? WHERE id = ?", args: [name, new Date().toISOString(), id] });
}

// ---------- slowing down guessing ----------
// Counts one try for key k and says whether it's allowed: true for the first `max` inside the window. The counting
// and the answer are one statement, so tries sent at the same moment can't all slip in before the count goes up.
// Call it before the thing it protects, never after.
export async function take(k, max, windowMs) {
  const now = Date.now();
  const r = await (await sql()).execute({ sql: `INSERT INTO attempts (k, n, since) VALUES (?, 1, ?)
    ON CONFLICT(k) DO UPDATE SET n = CASE WHEN ? - since > ? THEN 1 ELSE n + 1 END, since = CASE WHEN ? - since > ? THEN ? ELSE since END
    RETURNING n`, args: [k, now, now, windowMs, now, windowMs, now] });
  return Number(r.rows[0].n) <= max;
}
// Un-counts a try that turned out right, for limits that should only count wrong ones.
export const giveBack = async k => (await sql()).execute({ sql: "UPDATE attempts SET n = MAX(0, n - 1) WHERE k = ?", args: [k] });
export const clearHits = async k => (await sql()).execute({ sql: "DELETE FROM attempts WHERE k = ?", args: [k] });

// Waits at least this long, so an answer that sends an email first isn't slower than one that has nobody to email.
export const evenTime = async (work, ms = 1500) => (await Promise.all([work, new Promise(r => setTimeout(r, ms))]))[0];

// ---------- staff list (managed on the admin page) ----------
export async function listStaff() {
  const r = await (await sql()).execute("SELECT id, email, name, role, perms, created_at, disabled_at, pass = 'invited' AS invited, (SELECT MAX(created_at) FROM sessions WHERE user_id = users.id) AS last_login FROM users WHERE role IS NOT NULL AND role != 'organizer' ORDER BY created_at");
  return r.rows.map(u => ({ id: String(u.id), email: String(u.email), name: String(u.name), role: String(u.role), perms: permsOf(String(u.role), u.perms), createdAt: String(u.created_at), disabledAt: u.disabled_at ? String(u.disabled_at) : null, lastLogin: u.last_login ? String(u.last_login) : null, invited: !!Number(u.invited) }));
}
export async function getStaff(id) {
  const r = await (await sql()).execute({ sql: "SELECT id, email, name, role, perms, disabled_at, pass FROM users WHERE id = ? AND role IS NOT NULL AND role != 'organizer'", args: [String(id || "")] });
  return r.rows[0] || null;
}
// Without a password the login is "invited": it can't log in until the person opens their invite link
// and picks one. INVITED is not a valid hash, so checkPassword always says no to it.
export const INVITED = "invited";
export async function addStaff({ name, email, password, perms }) {
  const id = "u_" + crypto.randomBytes(9).toString("base64url");
  await (await sql()).execute({ sql: "INSERT INTO users (id, email, name, pass, created_at, role, perms) VALUES (?, ?, ?, ?, ?, ?, ?)", args: [id, email, name, password ? await hashPassword(password) : INVITED, new Date().toISOString(), roleFor(perms), JSON.stringify(perms)] });
  await (await sql()).execute({ sql: "DELETE FROM requests WHERE email = ?", args: [email] }); // approved: the request is done
  return id;
}

// ---------- organizer logins ----------
// Made without a password: their welcome email has a link to pick one.
export async function addOrganizerLogin({ name, email }) {
  const id = "o_" + crypto.randomBytes(9).toString("base64url");
  await (await sql()).execute({ sql: "INSERT INTO users (id, email, name, pass, created_at, role, perms) VALUES (?, ?, ?, ?, ?, ?, '[]')", args: [id, email, name, INVITED, new Date().toISOString(), ORGANIZER] });
  return id;
}
export async function organizerLogins() {
  const r = await (await sql()).execute({ sql: "SELECT id, email, disabled_at, pass = 'invited' AS invited, (SELECT MAX(created_at) FROM sessions WHERE user_id = users.id) AS last_login FROM users WHERE role = ?", args: [ORGANIZER] });
  return new Map(r.rows.map(u => [String(u.id), { email: String(u.email), off: !!u.disabled_at, invited: !!Number(u.invited), lastLogin: u.last_login ? String(u.last_login) : null }]));
}
export async function renameOrganizer(id, name) {
  await (await sql()).execute({ sql: "UPDATE users SET name = ? WHERE id = ? AND role = ?", args: [name, id, ORGANIZER] });
}
// A different email means a different inbox, so the old password, logins and links all stop working.
export async function moveOrganizer(id, email) {
  await (await sql()).execute({ sql: "UPDATE users SET email = ?, pass = ? WHERE id = ? AND role = ?", args: [email, INVITED, id, ORGANIZER] });
  await endSessionsOf(id);
  await dropLinks(id);
}

// ---------- "Ask to join" requests ----------
// Returns "added", "again" (same email asked before: the request is refreshed), "staff" (already has a login) or "full".
export async function addRequest({ name, email, note }) {
  const c = await sql();
  if ((await c.execute({ sql: "SELECT 1 FROM users WHERE email = ? AND role IS NOT NULL", args: [email] })).rows.length) return "staff";
  const old = (await c.execute({ sql: "SELECT id FROM requests WHERE email = ?", args: [email] })).rows[0];
  if (old) { await c.execute({ sql: "UPDATE requests SET name = ?, note = ?, created_at = ? WHERE id = ?", args: [name, note, new Date().toISOString(), String(old.id)] }); return "again"; }
  // A cap, so a flood of fake requests can't fill the database.
  if (Number((await c.execute("SELECT COUNT(*) AS n FROM requests")).rows[0].n) >= 100) return "full";
  await c.execute({ sql: "INSERT INTO requests (id, email, name, note, created_at) VALUES (?, ?, ?, ?, ?)", args: ["r_" + crypto.randomBytes(9).toString("base64url"), email, name, note, new Date().toISOString()] });
  return "added";
}
export async function listRequests() {
  const r = await (await sql()).execute("SELECT id, email, name, note, created_at FROM requests ORDER BY created_at DESC");
  return r.rows.map(q => ({ id: String(q.id), email: String(q.email), name: String(q.name), note: q.note ? String(q.note) : "", at: String(q.created_at) }));
}
export async function getRequest(id) {
  return (await (await sql()).execute({ sql: "SELECT id, email, name FROM requests WHERE id = ?", args: [String(id || "")] })).rows[0] || null;
}
export async function deleteRequest(id) {
  await (await sql()).execute({ sql: "DELETE FROM requests WHERE id = ?", args: [String(id || "")] });
}
// Emails of the people who can approve requests (Staff logins access, switched on).
export async function approverEmails() {
  return (await listStaff()).filter(u => !u.disabledAt && !u.invited && u.perms.includes("staff")).map(u => u.email);
}

// ---------- one-time links (invite and forgot password) ----------
// Makes a new link for a login and cancels its older ones. "Forgot password?" (no "by") only cancels links asked for
// the same way: anyone can press it, so it mustn't kill an invite or a link an admin made. "by" is the staff member who made it (none for
// "Forgot password?"), so their links can be cancelled with their access. Returns the token for the link (only its hash is kept).
export async function newToken(userId, kind, ms, by = null) {
  const c = await sql(), token = crypto.randomBytes(32).toString("base64url"), now = Date.now();
  await c.batch([
    { sql: `DELETE FROM tokens WHERE expires_at < ? OR (user_id = ?${by ? "" : " AND kind = 'reset' AND created_by IS NULL"})`, args: [now, userId] },
    { sql: "INSERT INTO tokens (token_hash, user_id, kind, created_at, expires_at, created_by) VALUES (?, ?, ?, ?, ?, ?)", args: [sha(token), userId, kind, new Date(now).toISOString(), now + ms, by] },
  ], "write");
  return token;
}
// The login a link belongs to, if the link is still good: { id, name, email, kind, role, perms }.
export async function readToken(token) {
  if (!/^[A-Za-z0-9_-]{30,100}$/.test(String(token || ""))) return null;
  const r = await (await sql()).execute({ sql: "SELECT t.kind, t.expires_at, u.id, u.name, u.email, u.role, u.perms, u.disabled_at, u.named_at FROM tokens t JOIN users u ON u.id = t.user_id WHERE t.token_hash = ?", args: [sha(String(token))] });
  const t = r.rows[0];
  if (!t || Number(t.expires_at) < Date.now() || t.disabled_at || !mayLogIn(String(t.role), t.perms)) return null;
  return { id: String(t.id), name: String(t.name), email: String(t.email), kind: String(t.kind), role: String(t.role), perms: permsOf(String(t.role), t.perms), named: !!t.named_at };
}
// Sets the password from a link, once: the link (and any other for this login) stops working.
export async function useToken(token, password) {
  const t = await readToken(token);
  if (!t) return null;
  const r = await (await sql()).execute({ sql: "DELETE FROM tokens WHERE token_hash = ?", args: [sha(String(token))] });
  if (!r.rowsAffected) return null; // someone else used it a moment ago
  await (await sql()).execute({ sql: "DELETE FROM tokens WHERE user_id = ?", args: [t.id] });
  await setPassword(t.id, password);
  return t;
}
// Cancels every link for a login, and the links that login made for others (only the reset ones, if asked).
async function dropLinks(id, onlyResets = false) {
  await (await sql()).execute({ sql: `DELETE FROM tokens WHERE user_id = ? OR (created_by = ?${onlyResets ? " AND kind = 'reset'" : ""})`, args: [id, id] });
}
// True while no staff login exists at all: /staff/ then offers to make the first admin.
export async function noStaffYet() {
  const r = await (await sql()).execute("SELECT 1 FROM users WHERE role IS NOT NULL AND role != 'organizer' LIMIT 1");
  return !r.rows.length;
}
// Makes the first admin login, only if there is still no staff login. Returns the new id, or null if
// someone already exists (the check and the insert are one statement, so two people can't both do it).
export async function addFirstAdmin({ name, email, password }) {
  const id = "u_" + crypto.randomBytes(9).toString("base64url");
  const r = await (await sql()).execute({ sql: "INSERT INTO users (id, email, name, pass, created_at, role, perms) SELECT ?, ?, ?, ?, ?, 'admin', ? WHERE NOT EXISTS (SELECT 1 FROM users WHERE role IS NOT NULL AND role != 'organizer')",
    args: [id, email, name, await hashPassword(password), new Date().toISOString(), JSON.stringify(ALL_PERMS)] });
  return r.rowsAffected ? id : null;
}
export async function setPerms(id, perms) {
  await (await sql()).execute({ sql: "UPDATE users SET role = ?, perms = ? WHERE id = ?", args: [roleFor(perms), JSON.stringify(perms), id] });
  // Without Staff logins access, the links they made for others stop working too.
  if (!perms.includes("staff")) await (await sql()).execute({ sql: "DELETE FROM tokens WHERE created_by = ?", args: [id] });
}
export async function endSessionsOf(userId) {
  await (await sql()).execute({ sql: "DELETE FROM sessions WHERE user_id = ?", args: [userId] });
}
export async function setRole(id, role) {
  await (await sql()).execute({ sql: "UPDATE users SET role = ? WHERE id = ?", args: [role, id] });
}
export async function setDisabled(id, off) {
  await (await sql()).execute({ sql: "UPDATE users SET disabled_at = ? WHERE id = ?", args: [off ? new Date().toISOString() : null, id] });
  if (off) { await endSessionsOf(id); await dropLinks(id); }
}
// A new password logs the person out everywhere and cancels their reset links, and any reset links made from their
// login: whoever knew the old password could have made those.
export async function setPassword(id, password) {
  await (await sql()).execute({ sql: "UPDATE users SET pass = ? WHERE id = ?", args: [await hashPassword(password), id] });
  await endSessionsOf(id);
  await dropLinks(id, true);
}
export async function removeStaff(id) {
  await endSessionsOf(id);
  await dropLinks(id);
  await (await sql()).execute({ sql: "DELETE FROM users WHERE id = ?", args: [id] });
}

// ---------- what staff did ----------
export async function addLog(me, action, target) {
  await (await sql()).execute({ sql: "INSERT INTO staff_log (at, user_id, who, action, target) VALUES (?, ?, ?, ?, ?)", args: [new Date().toISOString(), me.id || null, `${me.name} (${me.email})`, action, target] });
}
export async function listLog(n = 300) {
  const r = await (await sql()).execute({ sql: "SELECT at, who, action, target FROM staff_log ORDER BY at DESC, rowid DESC LIMIT ?", args: [n] });
  return r.rows.map(x => ({ at: String(x.at), who: String(x.who), action: String(x.action), target: String(x.target) }));
}

// ---------- tickets, orders and settings (the kv table) ----------
// Works like the old Blob store: one JSON document per path, listed by path prefix.
// putDoc without overwrite fails when the path exists, which is how a payment or a code is claimed once.
// The paths that start with a prefix, as a range, so the database goes straight to them instead of reading every row.
const UNDER = "path >= ? AND path < ?";
const prefixArgs = prefix => [prefix, prefix.slice(0, -1) + String.fromCharCode(prefix.charCodeAt(prefix.length - 1) + 1)];
export async function getDoc(path) {
  const r = await (await sql()).execute({ sql: "SELECT data FROM kv WHERE path = ?", args: [path] });
  return r.rows[0] ? JSON.parse(String(r.rows[0].data)) : null;
}
export async function putDoc(path, data, overwrite = false) {
  const now = new Date().toISOString(), body = JSON.stringify(data);
  await (await sql()).execute(overwrite
    ? { sql: "INSERT INTO kv (path, data, created_at, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(path) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at", args: [path, body, now, now] }
    : { sql: "INSERT INTO kv (path, data, created_at, updated_at) VALUES (?, ?, ?, ?)", args: [path, body, now, now] });
}
// Adds all of these documents ([{ path, data }]) or none of them, and only while there is room. Checked and saved in
// one statement, so two orders can't both take the last place. Each limit is { made, gone, per, add, max }: the documents
// under "made" minus those under "gone", counted in groups of "per", plus "add", may not pass max. With order ({ path, claim }), also only while
// that order is still being made by whoever holds that claim (see claimOrder). Returns false when there's no
// room or the claim is gone; throws when a path is already taken.
const CLAIM = "json_extract(data, '$.status') = 'issuing' AND COALESCE(json_extract(data, '$.claimedAt'), json_extract(data, '$.at')) = ?";
export async function putDocsWithin(docs, limits, order = null) {
  const now = new Date().toISOString(), args = [], checks = [];
  const count = `(SELECT COUNT(*) FROM kv WHERE ${UNDER})`;
  for (const d of docs) args.push(d.path, JSON.stringify(d.data), now, now);
  for (const l of limits) {
    // CAST: numbers arrive as decimals, and this division has to be a whole one.
    checks.push(`(MAX(0, ${count} - ${count}) + CAST(? AS INTEGER) - 1) / CAST(? AS INTEGER) + ? <= ?`);
    args.push(...prefixArgs(l.made), ...prefixArgs(l.gone), l.per, l.per, l.add, l.max);
  }
  if (order) { checks.push(`EXISTS (SELECT 1 FROM kv WHERE path = ? AND ${CLAIM})`); args.push(order.path, order.claim); }
  const r = await (await sql()).execute({ sql: `INSERT INTO kv (path, data, created_at, updated_at)
    SELECT * FROM (VALUES ${docs.map(() => "(?, ?, ?, ?)").join(", ")}) WHERE ${checks.join(" AND ") || "1"}`, args });
  return r.rowsAffected > 0;
}
// Takes over an order that was left half-way, if its claim is still the one we saw. Only one caller can: the others get false.
export async function claimOrder(path, seen, at) {
  const r = await (await sql()).execute({ sql: `UPDATE kv SET data = json_set(data, '$.claimedAt', ?), updated_at = ? WHERE path = ? AND ${CLAIM}`, args: [at, at, path, seen] });
  return r.rowsAffected > 0;
}
// Notes something on a document that exists, leaving the rest of it as it is. False when it isn't there.
export async function setInDoc(path, key, value) {
  const r = await (await sql()).execute({ sql: "UPDATE kv SET data = json_set(data, ?, json(?)), updated_at = ? WHERE path = ?", args: ["$." + key, JSON.stringify(value), new Date().toISOString(), path] });
  return r.rowsAffected > 0;
}
// Saves a document once, and only while another path doesn't exist, in one statement. False when either is there already.
export async function putDocUnless(path, data, blocker) {
  const now = new Date().toISOString();
  const r = await (await sql()).execute({ sql: `INSERT INTO kv (path, data, created_at, updated_at)
    SELECT ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM kv WHERE path = ?) ON CONFLICT(path) DO NOTHING`, args: [path, JSON.stringify(data), now, now, blocker] });
  return r.rowsAffected > 0;
}
export async function delDoc(path) {
  await (await sql()).execute({ sql: "DELETE FROM kv WHERE path = ?", args: [path] });
}
// [{ pathname, uploadedAt }] under a prefix, or with data too ([{ pathname, uploadedAt, data }]).
export async function listDocs(prefix, withData = false) {
  const r = await (await sql()).execute({ sql: `SELECT path, created_at${withData ? ", data" : ""} FROM kv WHERE ${UNDER} ORDER BY path`, args: prefixArgs(prefix) });
  return r.rows.map(x => ({ pathname: String(x.path), uploadedAt: String(x.created_at), ...(withData ? { data: JSON.parse(String(x.data)) } : {}) }));
}
export async function countDocs(prefix) {
  const r = await (await sql()).execute({ sql: `SELECT COUNT(*) AS n FROM kv WHERE ${UNDER}`, args: prefixArgs(prefix) });
  return Number(r.rows[0].n);
}
