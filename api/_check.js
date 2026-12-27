// "Check database" on the admin Staff tab: reads every record and reports what doesn't add up.
// It changes nothing, except one small test record (act1/health.json) that proves saving works.
import { sql, getDoc, putDoc } from "./_db.js";

const HEALTH = "act1/health.json", STUCK_MS = 10 * 60e3;
const file = p => p.split("/").pop().replace(/\.json$/, "");
const low = v => String(v || "").trim().toLowerCase();

export async function checkDatabase(now = Date.now()) {
  const items = [];
  const add = (label, bad, okText, level = "bad", fix = "") => items.push({ label, level: bad.length ? level : "ok", text: bad.length ? "" : okText, count: bad.length, list: bad.slice(0, 20), fix: bad.length ? fix : "" });
  const c = await sql();

  const t0 = Date.now(), stamp = new Date(now).toISOString();
  let saved = false;
  try { await putDoc(HEALTH, { at: stamp }, true); saved = ((await getDoc(HEALTH)) || {}).at === stamp; } catch (e) { console.error("db check save failed:", String((e && e.message) || e).slice(0, 160)); }
  add("Saving and reading", saved ? [] : ["A test record didn't save."], "Works (" + (Date.now() - t0) + " ms).", "bad", "New tickets may not save. Check the noctranbo database in Turso.");

  // Everything in one go, so all the checks look at the same moment.
  const [kv, users] = (await c.batch(["SELECT path, data FROM kv", "SELECT id, email, name, role, perms, disabled_at FROM users WHERE role IS NOT NULL"], "read")).map(r => r.rows);
  const broken = [], docs = new Map();
  for (const r of kv) { try { docs.set(String(r.path), JSON.parse(String(r.data))); } catch { broken.push(String(r.path)); } }
  add("Records can be opened", broken, docs.size + " records, none damaged.", "bad", "Tell your developer: these records are damaged.");
  const under = pre => [...docs].filter(([p]) => p.startsWith(pre));

  const tickets = new Map(under("act1/tickets/").map(([p, d]) => [file(p), d || {}]));
  const orders = under("act1/refs/").map(([p, d]) => ({ ref: file(p), ...(d || {}) })), done = orders.filter(o => o.status === "done");
  const owner = new Map(), twice = [], missing = [], short = [];
  for (const o of done) {
    const codes = Array.isArray(o.tickets) ? o.tickets : [];
    for (const code of codes) {
      if (owner.has(code)) twice.push(code + " (orders " + owner.get(code) + " and " + o.ref + ")"); else owner.set(code, o.ref);
      if (!tickets.has(code)) missing.push(code + " (order " + o.ref + ")");
    }
    const lines = Array.isArray(o.items) && o.items.length ? o.items : [{ qty: o.qty, people: o.people }];
    const want = lines.reduce((n, it) => n + (Number(it.qty) || 0) * (Number(it.people) || 1), 0);
    if (!codes.length || codes.length < want) short.push(o.ref + ": " + codes.length + " of " + want + " tickets");
  }
  add("Orders have all their tickets", short, done.length + " finished order" + (done.length === 1 ? "" : "s") + ", all complete.", "bad", "These people may be missing tickets. Find the order on the Orders tab.");
  add("Tickets work at the door", missing, tickets.size + " ticket" + (tickets.size === 1 ? "" : "s") + ", all found.", "bad", "The door would refuse these codes. Cancel them and send a guest ticket.");
  add("No ticket sold twice", twice, "Every code belongs to one order.", "bad", "The same code is on two orders.");
  const stuck = orders.filter(o => o.status === "issuing" && !(now - Date.parse(o.at) < STUCK_MS)).map(o => o.ref);
  add("No order stuck half-way", stuck, "None.", "bad", "Paid, but the tickets weren't finished. Find the order on the Orders tab.");
  const problem = orders.filter(o => o.status === "problem").map(o => o.ref + (o.message ? ": " + String(o.message).slice(0, 120) : ""));
  add("No payment problems", problem, "None.", "warn", "Paid, but no ticket could be given. They may need a refund or a ticket.");
  const refs = new Set(orders.map(o => o.ref));
  const loose = [...tickets].filter(([code, t]) => !owner.has(code) && !(refs.has(t.ref) && !done.some(o => o.ref === t.ref))).map(([code, t]) => code + (t.ref ? " (order " + t.ref + ")" : ""));
  add("Every ticket has an order", loose, "None left over.", "warn", "These tickets work at the door but aren't on a finished order.");
  const ghosts = under("act1/used/").map(([p]) => file(p)).filter(code => !tickets.has(code));
  const voids = under("act1/void/").map(([p]) => file(p)).filter(code => !tickets.has(code));
  add("Check-ins and cancellations match", ghosts.concat(voids), "All match a real ticket.", "warn", "These point to tickets that don't exist.");

  const crew = under("act1/crew/").map(([, d]) => d || {}).filter(x => !x.revokedAt), seen = new Map(), dup = new Set();
  for (const x of crew) { if (!x.email) continue; const k = low(x.email) + "|" + low(x.name); if (seen.has(k)) dup.add(x.name + ": " + seen.get(k) + " and " + x.code); else seen.set(k, x.code); }
  add("One crew tag per person", [...dup], crew.length + " active tag" + (crew.length === 1 ? "" : "s") + ", no doubles.", "warn", "Each of their codes gets someone in. Revoke the spare on the Crew tab.");
  const active = users.filter(u => !u.disabled_at), emails = new Set(active.map(u => low(u.email)));
  const gone = users.filter(u => u.disabled_at && !emails.has(low(u.email))).flatMap(u => crew.filter(x => low(x.email) === low(u.email)).map(x => x.name + " (" + x.code + ")"));
  add("Switched-off staff have no working tag", gone, "None.", "warn", "Their login is off but their tag still gets them in. Revoke it on the Crew tab.");
  return { ok: items.every(i => i.level === "ok"), at: stamp, items };
}
