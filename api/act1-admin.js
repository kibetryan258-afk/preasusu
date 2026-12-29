// NOCTRA Act 1 ticket admin. Needs a staff login (made at /staff/) with the permission each action asks for.
// GET  -> every order with its tickets, check-ins and cancellations, plus totals.
// POST -> { action: "uncheckin" | "void" | "unvoid" | "comp" | "edit" | "retier"
//            | "settings" | "type_add" | "type_delete" | "crew_add" | "crew_revoke" | "crew_restore"
//            | "sales_target" { target } (how many paid tickets to aim for; empty or 0 removes it)
//            | "promo_add" | "promo_on" | "promo_off" | "promo_delete"
//            | "staff_add" | "staff_role" | "staff_off" | "staff_on" | "staff_password" | "staff_link" | "staff_decline" | "staff_delete" | "staff_log", ... }
//   staff_decline { rid } removes an "Ask to join" request; approving one is staff_add with their name and email.
//   staff_add without a password invites them: they get an email with a link to pick their own.
//   staff_link makes a new invite or reset link (emailed, and returned so it can be sent by WhatsApp too).
import crypto from "node:crypto";
import { MAX_QTY, json, readJson, save, remove, listAll, stats, paymentsMode, tierOfCode, newCode, swapTicket, staffOf, loadSettings, saveSettings, addType, deleteType, isCrewCode, readCrew, saveCrew, mailOrder, isAdminRole, can, itemsOf, itemsLabel, priceIn, tierLabel } from "./_act1.js";
import { loadLineup, saveLineup, saveImage, readImage, listGuesses, guessCounts, pickWinner, setWinner } from "./_lineup.js";
import { mailConfigured, mailProviders, sendCrew, sendTest, sendStaffLink, sendOrganizerWelcome, sendTickets, SITE } from "./_mail.js";
import { addOrganizerLogin, organizerLogins, renameOrganizer, moveOrganizer, take, addLog, listLog, dbConfigured, PERMS, ALL_PERMS, cleanPerms, listStaff, getStaff, addStaff, setPerms, setDisabled, setPassword, removeStaff, newToken, INVITED, permsOf, listRequests, getRequest, deleteRequest } from "./_db.js";
import { loadSite, saveSite, savePoster, venueOf } from "./_site.js";
import { loadMarketers, marketerAction, marketerStats, findOrganizer, linkOrganizer, saveWelcome, eventInfo } from "./_market.js";
import { promoList, promoAction } from "./_promo.js";
import { checkDatabase } from "./_check.js";
import { listNotify, sendNotify, listNews, waitingCounts } from "./_notify.js";

const codeOf = pathname => pathname.split("/").pop().replace(/\.json$/, "");
const iso = d => (d ? new Date(d).toISOString() : null);

// Staff with any admin-page permission. Door-only staff get a 403 so the page can send them to the scanner.
const PAGE_PERMS = ALL_PERMS.filter(p => p !== "door");
async function gate(req) {
  const me = await staffOf(req);
  if (!me) return { res: json({ error: "Please log in." }, 401) };
  if (!can(me, ...PAGE_PERMS)) return { res: json({ error: "Your login is for the door scanner only.", role: me.role }, 403) };
  return { me };
}
// Organizers are for full admins only (every permission ticked).
const isAdmin = me => ALL_PERMS.every(p => can(me, p));
const meView = me => ({ via: me.via, name: me.name || "", email: me.email || "", id: me.id || null, perms: me.perms, askName: isAdmin(me) && !me.named });
// Which permission each action needs.
const NEEDS = {
  uncheckin: "edit", void: "edit", unvoid: "edit", edit: "edit", ticket_edit: "edit", retier: "edit", resend: "edit",
  comp: "guests",
  settings: "settings", type_add: "settings", type_delete: "settings",
  crew_add: "crew", crew_revoke: "crew", crew_restore: "crew", crew_email: "crew", crew_email_many: "crew", crew_staff: "crew", crew_admins: "crew",
  db_check: "staff",
  mail_test: "settings", sales_target: "settings",
  site: "site", site_poster: "site", notify_send: "site",
  promo_add: "settings", promo_on: "settings", promo_off: "settings", promo_delete: "settings",
  mk_add: "settings", mk_edit: "settings", mk_remove: "settings", mk_reward: "settings", mk_newkey: "settings",
  org_add: "staff", org_edit: "staff", org_remove: "staff", org_newkey: "staff",
  org_login: "staff", org_invite: "staff", org_login_off: "staff", org_login_on: "staff", org_welcome: "staff",
  lineup_save: "site", lineup_img: "site", lineup_guesses: "site", lineup_draw: "site", lineup_clear: "site",
};

export async function GET(req) {
  const { res, me } = await gate(req);
  if (res) return res;
  // A lineup photo, hidden acts included (only for people who edit the site).
  const imgId = new URL(req.url).searchParams.get("lineupImg");
  if (imgId) {
    if (!can(me, "site")) return json({ error: "No access." }, 403);
    const img = await readImage(String(imgId).slice(0, 20), true);
    return img ? new Response(Buffer.from(img.data, "base64"), { headers: { "content-type": img.type, "cache-control": "no-store" } }) : new Response("Not found", { status: 404 });
  }
  try {
    const cfg = await loadSettings();
    // One query per kind of record, data included.
    const [refBlobs, usedBlobs, voidBlobs, crewBlobs, s] = await Promise.all([listAll("act1/refs/", true), listAll("act1/used/"), listAll("act1/void/", true), listAll("act1/crew/", true), stats(cfg)]);
    const nowPrice = Object.fromEntries(s.tiers.map(t => [t.id, t.price]));
    const crew = crewBlobs.map(b => b.data).filter(Boolean)
      .map(c => ({ code: c.code, name: c.name, role: c.role || "", email: c.email || "", phone: c.phone || "", note: c.note || "", at: c.at, lastScan: c.lastScan || null, scans: c.scans || 0, revokedAt: c.revokedAt || null, revokeReason: c.revokeReason || "", emailedAt: c.emailedAt || null }))
      .sort((a, b) => String(b.at).localeCompare(String(a.at)));
    const used = new Map(usedBlobs.map(b => [codeOf(b.pathname), iso(b.uploadedAt)]));
    const voidRecs = voidBlobs.map(b => b.data);
    const voided = new Map(voidBlobs.map((b, i) => [codeOf(b.pathname), { at: (voidRecs[i] && voidRecs[i].at) || iso(b.uploadedAt), reason: (voidRecs[i] && voidRecs[i].reason) || "", movedTo: (voidRecs[i] && voidRecs[i].movedTo) || null }]));
    const recs = refBlobs.map(b => b.data);

    let revenue = 0, comps = 0, test = 0, inside = 0, tickets = 0;
    const orders = recs.map((r, i) => {
      if (!r) return null;
      const one = itemsOf(r).length === 1;
      const T = { name: itemsLabel(r, cfg), price: one ? (r.each || nowPrice[r.tier] || 0) : priceIn(r, "", cfg) }; // the price they paid (per group for group types)
      const list = (r.tickets || []).map(code => {
        const v = voided.get(code);
        const tier = tierOfCode(code, cfg) || r.tier;
        const h = (r.holders || {})[code];
        return { code, tier, tierName: (cfg.tiers[tier] || T).name, price: (cfg.tiers[tier] || {}).people > 1 || !one ? priceIn(r, tier, cfg) : T.price, holder: h || null, usedAt: used.get(code) || null, voidAt: v ? v.at : null, voidReason: v ? v.reason : "", movedTo: v ? v.movedTo : null };
      });
      const live = list.filter(t => !t.voidAt);
      if (r.status === "done") {
        if (r.test) test += live.length;
        else if (r.comp) comps += live.length;
        else revenue += live.reduce((n, t) => n + t.price, 0);
        if (!r.test) { tickets += live.length; inside += live.filter(t => t.usedAt).length; }
      }
      return {
        ref: codeOf(refBlobs[i].pathname), status: r.status, tier: r.tier, tierName: T.name, price: T.price, multi: !one,
        paid: r.status === "done" ? live.reduce((n, t) => n + t.price, 0) : itemsOf(r).reduce((n, it) => n + (Number(it.each) || nowPrice[it.tier] || 0) * (Number(it.qty) || 0), 0),
        qty: r.qty, name: r.name, email: r.email, phone: r.phone, at: r.at, note: r.note || "", by: r.by || "", promo: r.promo || "",
        verified: !!r.verified, test: !!r.test, comp: !!r.comp, lucky: r.lucky || (r.gift && r.gift.n) || null, giftFor: r.giftFor || null, refund: r.refund || null, dispute: r.dispute || null, message: r.message || "", editedAt: r.editedAt || null, tickets: list,
      };
    }).filter(Boolean).sort((a, b) => String(b.at).localeCompare(String(a.at)));

    const crewIn = crew.filter(c => c.scans && !c.revokedAt).length;
    let staff = null;
    let requests = [];
    if (dbConfigured() && can(me, "staff")) { try { staff = await listStaff(); requests = await listRequests(); } catch (e) { console.error("staff list failed:", e && e.code, String((e && e.message) || e).slice(0, 200)); staff = null; } }
    const seesOrders = can(me, "find", "edit", "guests");
    return json({ me: meView(me), perms: PERMS, logins: dbConfigured(), staff: can(me, "staff") ? staff : null, requests: can(me, "staff") ? requests : [], site: can(me, "site") ? await loadSite() : null, lineup: can(me, "site") ? await lineupView() : null, notify: can(me, "site") ? await notifyView() : null, news: can(me, "site") ? await newsView() : null, ...(await marketersView(me)), promos: can(me, "settings") ? await promosView() : null, summary: { tiers: s.tiers, total: s.total, milestones: cfg.milestones || [], customers: await countDocsSafe("act1/seq/"), totalSold: s.totalSold, ...(seesOrders ? { revenue } : {}), tickets, inside, comps, test, crew: crew.filter(c => !c.revokedAt).length, crewIn, payments: paymentsMode(), mail: mailConfigured(), mailVia: mailProviders(), now: new Date().toISOString() }, sales: seesOrders ? await salesView() : null, orders: seesOrders ? orders : [], crew: can(me, "crew") ? crew : [] });
  } catch {
    return json({ error: "Couldn't load the orders. Try again in a minute." }, 503);
  }
}

// The sales target and the event day, for the sales chart. Kept apart from the ticket settings, so saving it never touches prices.
const TARGET = "act1/target.json";
const int = n => Math.floor(Number(n)) || 0;
async function salesView() {
  try { const [t, site] = await Promise.all([readJson(TARGET), loadSite()]); return { target: (t && t.target) || null, eventAt: site.countdownTo || null }; }
  catch (e) { console.error("sales target failed:", String((e && e.message) || e).slice(0, 160)); return { target: null, eventAt: null, error: true }; }
}
async function notifyView() {
  try { const l = await listNotify(); return { list: l.map(x => ({ email: x.email, at: x.at, sentAt: x.sentAt || null })), waiting: await waitingCounts() }; }
  catch (e) { console.error("notify list failed:", String((e && e.message) || e).slice(0, 160)); return { list: [], error: true }; }
}
async function newsView() {
  try { return { list: (await listNews()).map(x => ({ email: x.email, at: x.at, sentAt: x.sentAt || null })) }; }
  catch (e) { console.error("news list failed:", String((e && e.message) || e).slice(0, 160)); return { list: [], error: true }; }
}
// The promo codes and how often each was used, for the Settings tab
async function promosView() {
  try { return { list: await promoList() }; }
  catch (e) { console.error("promo codes failed:", String((e && e.message) || e).slice(0, 160)); return { list: [], error: true }; }
}
// The marketers and the organizers with their sales, for the tabs this login may see
async function marketersView(me) {
  const mk = can(me, "settings"), org = isAdmin(me);
  if (!mk) return { marketers: null, organizers: null };
  try {
    const m = await loadMarketers(), rows = await marketerStats(m), logins = org ? await organizerLogins() : null;
    return { marketers: { reward: m.reward, list: rows.filter(x => !x.org) }, organizers: org ? { welcome: m.welcome, list: rows.filter(x => x.org).map(x => ({ ...x, login: logins.get(x.uid) || null })) } : null };
  } catch (e) { console.error("marketers failed:", e && e.code, String((e && e.message) || e).slice(0, 200)); return { marketers: { reward: "", list: [], error: true }, organizers: org ? { list: [], error: true } : null }; }
}

// How many real paying customers there have been (for the lucky customer numbers).
async function countDocsSafe(prefix) { try { return (await listAll(prefix)).length; } catch { return null; } }
const clean = (s, n) => String(s || "").replace(/[\u0000-\u001f<>]/g, "").trim().slice(0, n);

// What goes in the staff log for an action: who or what it was done to. Never passwords or links.
const NOT_LOGGED = ["lineup_guesses", "db_check", "staff_log"];
async function targetOf(b) {
  const a = String(b.action);
  let s;
  if (a.startsWith("staff_") || a === "crew_staff") {
    const u = b.id ? await getStaff(b.id) : b.rid ? await getRequest(b.rid) : null, perms = Array.isArray(b.perms) ? cleanPerms(b.perms) : null;
    s = (u ? u.name + " (" + u.email + ")" : clean(b.name, 60) + " (" + clean(b.email, 120) + ")") + (perms ? ": " + perms.join(", ") : "");
  } else if (a === "comp") s = [`${b.qty} × ${b.tier}`, b.name, b.email].filter(Boolean).join(", ");
  else if (a === "crew_email_many") s = (Array.isArray(b.codes) ? b.codes : []).join(", ");
  else if (a === "settings") s = [b.total !== undefined && "total " + b.total, ...Object.entries(b.tiers || {}).map(([k, t]) => t && `${k}: ${t.price} × ${t.cap}${t.on === false ? " off" : ""}`)].filter(Boolean).join("; ");
  else if (a === "sales_target") s = int(b.target) ? int(b.target) + " tickets" : "removed";
  else if (a === "site") s = b.ticketsClosed === undefined ? "" : b.ticketsClosed ? "sales closed" : "sales open";
  else s = [b.code || b.ref || b.slot || b.id, a === "retier" && "to " + b.tier, b.name, b.reason, b.to].filter(Boolean).join(", ");
  return clean(s, 300);
}

export async function POST(req) {
  const { res, me } = await gate(req);
  if (res) return res;
  let b;
  try { b = await req.json(); } catch { return json({ error: "Bad request." }, 400); }
  const need = String(b.action || "").startsWith("staff_") ? "staff" : NEEDS[b.action];
  if (!need) return json({ error: "Unknown action." }, 400);
  if (!can(me, need)) return json({ error: "Your login doesn't have " + PERMS[need] + " access. Ask someone with Staff logins access." }, 403);
  if (b.action.startsWith("org_") && !isAdmin(me)) return json({ error: "Only an admin can manage organizers." }, 403);
  // Read before the action: a deleted login or request is gone afterwards.
  const log = !NOT_LOGGED.includes(b.action), target = log ? await targetOf(b).catch(() => "") : "";
  const out = await act(b, me);
  if (log && out.status === 200) await addLog(me, String(b.action), target).catch(e => console.error("staff log not saved:", b.action, String((e && e.message) || e).slice(0, 160)));
  return out;
}
async function act(b, me) {
  try {
    if (b.action === "lineup_save") { const r = await saveLineup(b); return r.error ? json(r, 400) : json({ ok: true, lineup: await lineupView() }); }
    if (b.action === "lineup_img") { const r = await saveImage(String(b.slot || ""), b.data); return r.error ? json(r, 400) : json({ ok: true, lineup: await lineupView() }); }
    if (b.action === "lineup_guesses") {
      const r = await listGuesses(String(b.slot || ""));
      return r ? json({ ok: true, label: r.slot.label, rows: r.rows }) : json({ error: "That act isn't in the lineup." }, 404);
    }
    // A draw makes a free ticket, and clearing the winner allows another one, so both need that access too.
    if ((b.action === "lineup_draw" || b.action === "lineup_clear") && !can(me, "guests")) return json({ error: "Your login doesn't have " + PERMS.guests + " access, which free tickets need." }, 403);
    if (b.action === "lineup_draw") return json(...await lineupDraw(b));
    if (b.action === "lineup_clear") { await setWinner(String(b.slot || ""), null); return json({ ok: true, lineup: await lineupView() }); }
    if (String(b.action || "").startsWith("promo_")) {
      const r = await promoAction(b);
      return r.error ? json(r, 400) : json({ ...r, promos: await promosView() });
    }
    if (String(b.action || "").startsWith("org_")) return json(...await organizerAction(b, me));
    if (String(b.action || "").startsWith("mk_")) {
      const r = await marketerAction(b);
      if (r.error) return json({ error: r.error }, 400);
      return json({ ok: true, code: r.code, ...(await marketersView(me)) });
    }
    // Email everyone who asked to hear when tickets open, and the home page newsletter list. Only once sales are open, so the link works.
    if (b.action === "notify_send") {
      const st = await loadSite();
      if (st.ticketsClosed) return json({ error: "Ticket sales are closed. Open them first (Ticket sales, above), then send." }, 400);
      if (!mailConfigured()) return json({ error: "No email service is set up, so nothing can be sent." }, 503);
      const r = await sendNotify({ name: st.eventName, date: st.eventDate });
      return json({ ok: true, ...r, notify: await notifyView(), news: await newsView() });
    }
    if (b.action === "site_poster") {
      const r = await savePoster(b.data, me.name || me.email);
      return r.error ? json({ error: r.error }, 400) : json({ ok: true, site: r.site });
    }
    if (b.action === "site") {
      const r = await saveSite(b, me.name || me.email);
      if (r.error) return json({ error: r.error }, 400);
      return json({ ok: true, site: r.site });
    }
    if (String(b.action || "").startsWith("staff_")) return json(...await staffAction(b, me));
    if (b.action === "comp") return json(...await comp(b));
    if (b.action === "edit") return json(...await edit(b));
    if (b.action === "ticket_edit") return json(...await ticketEdit(b));
    if (b.action === "retier") return json(...await retier(b));
    if (b.action === "settings") {
      const err = await saveSettings(b);
      if (err) return json({ error: err }, 400);
      return json({ ok: true, summary: await stats() });
    }
    if (b.action === "sales_target") {
      const none = b.target === "" || b.target === null || b.target === undefined, n = none ? 0 : Number(b.target);
      if (!Number.isInteger(n) || n < 0 || n > 100000) return json({ error: "The target must be a whole number from 1 to 100,000." }, 400);
      await save(TARGET, { target: n, at: new Date().toISOString() }, true);
      return json({ ok: true, target: n || null });
    }
    if (b.action === "type_add") {
      const r = await addType(b);
      if (r.error) return json({ error: r.error }, 400);
      return json({ ok: true, id: r.id, tier: r.tier, summary: await stats() });
    }
    if (b.action === "type_delete") {
      const r = await deleteType(String(b.id || ""));
      if (r.error) return json({ error: r.error }, r.status || 400);
      return json({ ok: true, summary: await stats() });
    }
    if (b.action === "crew_add") return json(...await crewAdd(b));
    if (b.action === "resend") return json(...await resend(b));
    if (b.action === "crew_email") return json(...await crewEmail(b));
    if (b.action === "crew_email_many") return json(...await crewEmailMany(b));
    // Uses the staff list, so it needs that access as well as Crew passes.
    if (b.action === "crew_staff") return can(me, "staff") ? json(...await crewStaff(b)) : json({ error: "Your login doesn't have " + PERMS.staff + " access." }, 403);
    if (b.action === "crew_admins") return can(me, "staff") ? json(...await crewAdmins()) : json({ error: "Your login doesn't have " + PERMS.staff + " access." }, 403);
    if (b.action === "db_check") return dbConfigured() ? json(await checkDatabase()) : json({ error: "The database isn't set up." }, 503);
    if (b.action === "mail_test" && !(await take("mailtest:" + me.id, 5, 3600e3))) return json({ error: "That's 5 test emails this hour. Try again later." }, 429);
    if (b.action === "mail_test") return json(...await mailTest(b));
    if (b.action === "crew_revoke" || b.action === "crew_restore") {
      if (!isCrewCode(b.code)) return json({ error: "Not a crew pass code." }, 400);
      const c = await readCrew(b.code);
      if (!c) return json({ error: "Crew pass not found." }, 404);
      if (b.action === "crew_revoke") {
        if (c.revokedAt) return json({ error: "Already revoked." }, 409);
        await saveCrew({ ...c, revokedAt: new Date().toISOString(), revokeReason: clean(b.reason, 200) });
      } else {
        if (!c.revokedAt) return json({ error: "This pass isn't revoked." }, 409);
        const { revokedAt, revokeReason, ...rest } = c;
        await saveCrew(rest);
      }
      return json({ ok: true, code: c.code });
    }

    const tier = tierOfCode(b.code, await loadSettings());
    if (!tier) return json({ error: "Not a valid ticket code." }, 400);
    const c = String(b.code).toUpperCase().trim();
    if (!(await readJson(`act1/tickets/${tier}/${c}.json`))) return json({ error: "Ticket not found." }, 404);
    const voidPath = `act1/void/${tier}/${c}.json`;

    if (b.action === "uncheckin") {
      await remove(`act1/used/${c}.json`);
      return json({ ok: true, code: c });
    }
    if (b.action === "void") {
      if (await readJson(voidPath)) return json({ error: "Already cancelled." }, 409);
      await save(voidPath, { at: new Date().toISOString(), reason: clean(b.reason, 200) });
      return json({ ok: true, code: c });
    }
    if (b.action === "unvoid") {
      const vr = await readJson(voidPath);
      if (!vr) return json({ error: "This ticket isn't cancelled." }, 409);
      if (vr.movedTo) return json({ error: `This ticket was changed to ${vr.movedTo}. Use that one.` }, 409);
      const st = (await stats()).tiers.find(t => t.id === tier);
      if (st.left < 1) return json({ error: `${st.name} is full, so this ticket can't come back.` }, 409);
      await remove(voidPath);
      return json({ ok: true, code: c });
    }
    return json({ error: "Unknown action." }, 400);
  } catch (e) {
    console.error("admin " + String(b && b.action).slice(0, 20) + " failed:", e && e.code, String((e && e.message) || e).slice(0, 200));
    return json({ error: "Something went wrong. Try again." }, 500);
  }
}

// The lineup for the admin page: every act with its answer, plus how many guesses (and right ones) it has.
async function lineupView() {
  const c = await loadLineup(), counts = await guessCounts(c);
  return { ...c, slots: c.slots.map(s => ({ ...s, guesses: counts[s.id] || { total: 0, right: 0 } })) };
}
// Draws a winner for a revealed act and gives them a free ticket of the chosen type, emailed to them.
async function lineupDraw(b) {
  const slot = String(b.slot || "");
  const p = await pickWinner(slot);
  if (p.error) return [p, 409];
  const [r, status] = await comp({ tier: b.tier, qty: 1, name: p.winner.name, email: p.winner.email, phone: "", note: "Lineup winner: " + p.slot.label + " (" + p.slot.name + ")" });
  if (status !== 200) return [r, status];
  await setWinner(slot, { name: p.winner.name, email: p.winner.email, ref: r.ref });
  return [{ ok: true, winner: { name: p.winner.name, email: p.winner.email, guess: p.winner.guess }, ref: r.ref, tickets: r.tickets, emailed: r.emailed, pool: p.pool, lineup: await lineupView() }, 200];
}

// Free guest-list tickets. They take a place in the tier (even before it opens) but earn nothing.
async function comp(b) {
  const cfg = await loadSettings();
  const tier = String(b.tier || ""), T = Object.prototype.hasOwnProperty.call(cfg.tiers, tier) ? cfg.tiers[tier] : null;
  const qty = Math.floor(Number(b.qty));
  const name = clean(b.name, 80), email = clean(b.email, 120), phone = clean(b.phone, 20), note = clean(b.note, 200);
  if (!T) return [{ error: "Pick a ticket type." }, 400];
  if (!(qty >= 1 && qty <= MAX_QTY * 2)) return [{ error: `Give 1 to ${MAX_QTY * 2} tickets at a time.` }, 400];
  if (name.length < 2) return [{ error: "Enter the guest's name." }, 400];
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return [{ error: "That email doesn't look right." }, 400];
  const st = (await stats(cfg)).tiers.find(t => t.id === tier);
  if (st.left < qty) return [{ error: `${T.name} has only ${st.left} places left.` }, 409];

  const ref = "COMP-" + crypto.randomBytes(5).toString("hex").toUpperCase();
  const at = new Date().toISOString();
  const base = { tier, qty, ...((T.people || 1) > 1 ? { items: [{ tier, qty, each: 0, people: T.people }] } : {}), name, email, phone, note, at, verified: false, test: false, comp: true };
  await save(`act1/refs/${ref}.json`, { status: "issuing", ...base });
  const tickets = [], ppl = T.people || 1;
  // A group type gives one code per person in each group.
  for (let i = 0; i < qty * ppl; i++) {
    let code, tries = 0;
    const seat = ppl > 1 ? { group: { n: (i % ppl) + 1, of: ppl, g: Math.floor(i / ppl) + 1 } } : {};
    for (;;) {
      code = newCode(T.prefix);
      try { await save(`act1/tickets/${tier}/${code}.json`, { code, ref, ...base, ...seat }); break; }
      catch (e) { if (++tries > 4) throw e; }
    }
    tickets.push(code);
  }
  const rec = await mailOrder(ref, await (async () => { const r = { status: "done", ...base, tickets }; await save(`act1/refs/${ref}.json`, r, true); return r; })(), cfg);
  return [{ ok: true, ref, tier, tierName: tierLabel(cfg, tier), name, email, qty: tickets.length, tickets, emailed: !!rec.emailedAt }, 200];
}

// Sends an order's tickets again from the server (Gmail).
async function resend(b) {
  if (!mailConfigured()) return [{ error: "Server email isn't set up." }, 503];
  const ref = String(b.ref || "");
  if (!/^(ACT1|COMP)-[A-Za-z0-9-]{6,40}$/.test(ref)) return [{ error: "Not a valid order." }, 400];
  const rec = await readJson(`act1/refs/${ref}.json`);
  if (!rec || rec.status !== "done") return [{ error: "Order not found." }, 404];
  if (!rec.email) return [{ error: "This order has no email." }, 400];
  const next = await mailOrder(ref, rec, null, true);
  if (!next.emailedAt || next.emailedAt === rec.emailedAt) return [{ error: "The email didn't send. " + (next.mailError || "Try again in a minute.") }, 502];
  return [{ ok: true, to: rec.email }, 200];
}
// Sends a short test email and says which service took it, or why each one refused.
async function mailTest(b) {
  if (!mailConfigured()) return [{ error: "No email service is set up in Vercel." }, 503];
  const to = clean(b.to, 120);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) return [{ error: "That email doesn't look right." }, 400];
  const r = await sendTest(to);
  if (!r.sent) return [{ error: "The test email didn't send.", errors: r.errors || [] }, 502];
  return [{ ok: true, to, via: r.via, id: r.id }, 200];
}
async function crewEmail(b) {
  if (!mailConfigured()) return [{ error: "Server email isn't set up." }, 503];
  if (!isCrewCode(b.code)) return [{ error: "Not a crew pass code." }, 400];
  const c = await readCrew(b.code);
  if (!c) return [{ error: "Crew pass not found." }, 404];
  if (!c.email) return [{ error: "This pass has no email." }, 400];
  const r = await sendCrew({ to: c.email, name: c.name, role: c.role, code: c.code, noQr: isAdminRole(c.role) });
  if (!r.sent) return [{ error: "The email didn't send. " + ((r.errors || []).join(" · ") || "Try again in a minute.") }, 502];
  await saveCrew({ ...c, emailedAt: new Date().toISOString() });
  return [{ ok: true, to: c.email }, 200];
}
// Emails a staff member their crew tag. Uses the active pass they already have (same email, and same name if
// several passes share it); makes one only when there is none, so pressing it again never makes a second.
async function crewStaff(b) {
  if (!mailConfigured()) return [{ error: "Server email isn't set up, so the tag can't be sent." }, 503];
  const u = await getStaff(b.id);
  if (!u) return [{ error: "Staff login not found." }, 404];
  if (u.disabled_at) return [{ error: "This login is switched off." }, 409];
  const low = v => String(v || "").trim().toLowerCase(), name = clean(u.name, 80);
  const same = (await listAll("act1/crew/", true)).map(x => x.data).filter(c => c && !c.revokedAt && low(c.email) === low(u.email));
  let code = (same.find(c => low(c.name) === low(name)) || (same.length === 1 ? same[0] : {})).code, made = false;
  if (!code) {
    const role = clean(b.role, 40);
    if (!role) return [{ error: "Enter their role." }, 400];
    const [d, status] = await crewAdd({ name, role, email: String(u.email) });
    if (status !== 200) return [d, status];
    code = d.codes[0]; made = true;
  }
  const [d, status] = await crewEmail({ code });
  return [{ ...d, code, made }, status];
}
// Makes an Admin tag for every admin login that has no pass yet, and emails nobody. Returns every working Admin tag.
// An admin who already has a pass with another role keeps it, and is named in "other".
async function crewAdmins() {
  const low = v => String(v || "").trim().toLowerCase();
  const crew = (await listAll("act1/crew/", true)).map(x => x.data).filter(c => c && !c.revokedAt);
  const tags = crew.filter(c => isAdminRole(c.role)).map(c => ({ code: c.code, name: c.name })), made = [], other = [];
  for (const u of await listStaff()) {
    if (u.disabledAt || !ALL_PERMS.every(p => u.perms.includes(p))) continue;
    const name = clean(u.name, 80), theirs = crew.filter(c => low(c.email) === low(u.email) || (!c.email && low(c.name) === low(name)));
    if (theirs.some(c => isAdminRole(c.role))) continue;
    if (theirs.length) { other.push({ name, role: theirs[0].role || "Crew" }); continue; }
    const [d, status] = await crewAdd({ name, role: "Admin", email: u.email });
    if (status !== 200) return [d, status];
    tags.push({ code: d.codes[0], name }); made.push(name);
  }
  return [{ ok: true, tags: tags.sort((a, b) => a.name.localeCompare(b.name)), made, other }, 200];
}
// Emails several crew passes at once (the ticked ones). The page sends a few codes per call, so a big
// crew doesn't run past the time limit. Revoked passes and ones without an email are skipped.
async function crewEmailMany(b) {
  if (!mailConfigured()) return [{ error: "Server email isn't set up, so passes can't be emailed." }, 503];
  const codes = [...new Set((Array.isArray(b.codes) ? b.codes : []).map(c => String(c || "").toUpperCase().trim()).filter(isCrewCode))].slice(0, 10);
  if (!codes.length) return [{ error: "Tick at least one crew pass." }, 400];
  const sent = [], skipped = [], failed = [];
  for (const code of codes) {
    const c = await readCrew(code);
    if (!c || c.revokedAt || !c.email) { skipped.push({ code, name: c ? c.name : code, why: !c ? "not found" : c.revokedAt ? "revoked" : "no email" }); continue; }
    const r = await sendCrew({ to: c.email, name: c.name, role: c.role, code: c.code, noQr: isAdminRole(c.role) });
    if (!r.sent) { failed.push({ code, name: c.name, why: (r.errors || []).join(" · ") || "didn't send" }); continue; }
    await saveCrew({ ...c, emailedAt: new Date().toISOString() });
    sent.push({ code, name: c.name, to: c.email });
  }
  return [{ ok: true, sent, skipped, failed }, 200];
}

// Changes the name, email, phone or note on an order and on each of its tickets.
// The codes stay the same, so tickets already sent keep working.
async function edit(b) {
  const ref = String(b.ref || "");
  if (!/^(ACT1|COMP)-[A-Za-z0-9-]{6,40}$/.test(ref)) return [{ error: "Not a valid order." }, 400];
  const refPath = `act1/refs/${ref}.json`;
  const rec = await readJson(refPath);
  if (!rec) return [{ error: "Order not found." }, 404];
  if (rec.status === "issuing") return [{ error: "This order is still being made. Try again in a minute." }, 409];
  const name = clean(b.name, 80), email = clean(b.email, 120), phone = clean(b.phone, 20), note = clean(b.note, 200);
  if (name.length < 2) return [{ error: "Enter a name." }, 400];
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return [{ error: "That email doesn't look right." }, 400];
  if (!email && !rec.comp) return [{ error: "Paid orders need an email." }, 400];
  if (phone && !/^\+?[0-9 ]{9,15}$/.test(phone)) return [{ error: "That phone number doesn't look right." }, 400];

  const changes = { name, email, phone, note };
  // Remember the email it was paid with, so the buyer's old link and Paystack retries still find it.
  const payEmail = rec.payEmail || (rec.email && rec.email.toLowerCase() !== email.toLowerCase() ? rec.email : undefined);
  const next = { ...rec, ...changes, editedAt: new Date().toISOString() };
  if (payEmail) next.payEmail = payEmail;

  const cfg = await loadSettings();
  for (const code of rec.tickets || []) {
    if ((rec.holders || {})[code]) continue; // a ticket given to someone else keeps its own holder
    const p = `act1/tickets/${tierOfCode(code, cfg) || rec.tier}/${code}.json`;
    const t = await readJson(p);
    if (t) await save(p, { ...t, ...changes }, true);
  }
  await save(refPath, next, true);
  return [{ ok: true, ref, name, email, phone, note }, 200];
}

// Edits one ticket: who holds it (a friend in a group, or a ticket passed on). The door shows this name.
// With send, that one ticket is emailed to the holder. Clearing the name gives it back to the buyer.
async function ticketEdit(b) {
  const cfg = await loadSettings();
  const tier = tierOfCode(b.code, cfg);
  if (!tier) return [{ error: "Not a valid ticket code." }, 400];
  const c = String(b.code).toUpperCase().trim(), p = `act1/tickets/${tier}/${c}.json`;
  const t = await readJson(p);
  if (!t) return [{ error: "Ticket not found." }, 404];
  const refPath = `act1/refs/${t.ref}.json`, rec = t.ref && await readJson(refPath);
  if (!rec || rec.status !== "done") return [{ error: "Couldn't find this ticket's order." }, 404];
  const name = clean(b.name, 80), email = clean(b.email, 120), phone = clean(b.phone, 20), note = clean(b.note, 200);
  const holders = { ...(rec.holders || {}) };
  let next;
  if (!name && !email && !phone && !note) { // back to the buyer
    delete holders[c];
    next = { ...t, name: rec.name, email: rec.email, phone: rec.phone }; delete next.note;
  } else {
    if (name.length < 2) return [{ error: "Enter the name of the person holding this ticket." }, 400];
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return [{ error: "That email doesn't look right." }, 400];
    if (phone && !/^\+?[0-9 ]{9,15}$/.test(phone)) return [{ error: "That phone number doesn't look right." }, 400];
    holders[c] = { name, email, phone, note, at: new Date().toISOString(), ...((holders[c] || {}).passed ? { passed: true } : {}) };
    next = { ...t, name, email, phone, note, editedAt: holders[c].at };
  }
  await save(p, next, true);
  await save(refPath, { ...rec, holders }, true);
  let emailed = false, mailError = "";
  if (b.send && next.email) {
    if (await readJson(`act1/void/${tier}/${c}.json`)) return [{ error: "Saved, but this ticket is cancelled, so it wasn't emailed." }, 409];
    if (!mailConfigured()) mailError = "Server email isn't set up.";
    else {
      let ev = {};
      try { const st = await loadSite(); ev = { name: st.eventName, date: st.eventDate, place: st.eventPlace, instagram: st.instagramUrl, venue: venueOf(st, "holders") }; } catch {}
      const r = await sendTickets({ to: next.email, name: next.name, ref: t.ref, tickets: [{ code: c, tier, tierName: tierLabel(cfg, tier) }], test: !!rec.test, total: "", ev });
      emailed = !!r.sent; if (!r.sent) mailError = (r.errors || []).join(" · ") || "The email didn't send.";
    }
  }
  return [{ ok: true, code: c, name: next.name, email: next.email || "", phone: next.phone || "", holder: holders[c] || null, emailed, mailError }, 200];
}

// Moves one ticket to another type: a new code of the new type joins the same order and the old
// code is cancelled. The order keeps the price that was paid; any difference is settled by staff.
async function retier(b) {
  const cfg = await loadSettings();
  const from = tierOfCode(b.code, cfg), to = String(b.tier || ""), T = Object.prototype.hasOwnProperty.call(cfg.tiers, to) ? cfg.tiers[to] : null;
  if (!from) return [{ error: "Not a valid ticket code." }, 400];
  if (!T) return [{ error: "Pick a ticket type." }, 400];
  if (from === to) return [{ error: `It's already ${T.name}.` }, 400];
  const c = String(b.code).toUpperCase().trim();
  const t = await readJson(`act1/tickets/${from}/${c}.json`);
  if (!t) return [{ error: "Ticket not found." }, 404];
  if (await readJson(`act1/void/${from}/${c}.json`)) return [{ error: "This ticket is cancelled." }, 409];
  if (await readJson(`act1/used/${c}.json`)) return [{ error: "This ticket was already used at the door. Undo the check-in first." }, 409];
  const rec = t.ref && await readJson(`act1/refs/${t.ref}.json`);
  if (!rec || rec.status !== "done") return [{ error: "Couldn't find this ticket's order." }, 404];
  const st = (await stats(cfg)).tiers.find(x => x.id === to);
  if (st.left < 1) return [{ error: `${T.name} is full.` }, 409];

  const at = new Date().toISOString(), code = newCode(T.prefix), holder = (rec.holders || {})[c]; // the new code keeps the person it was given to
  const did = await swapTicket({ ref: t.ref, old: c, tier: from, next: code, nextTier: to, ticket: { ...t, code, tier: to, group: undefined, movedFrom: c, movedAt: at }, holder, voided: { at, reason: `Changed to ${T.name}: ${code}`, movedTo: code } });
  if (did === "gone") return [{ error: "This ticket was already changed or cancelled. Refresh the page." }, 409];
  if (did === "used") return [{ error: "This ticket was just used at the door, so it wasn't changed." }, 409];
  return [{ ok: true, from: c, code, tier: to, tierName: T.name }, 200];
}

// Crew passes: one CR- code per person. They get crew in and out all night and use no ticket place.
async function crewAdd(b) {
  const qty = b.qty === undefined || b.qty === "" ? 1 : Math.floor(Number(b.qty));
  const name = clean(b.name, 80), role = clean(b.role, 40), email = clean(b.email, 120), phone = clean(b.phone, 20), note = clean(b.note, 200);
  if (name.length < 2) return [{ error: "Enter the crew member's name." }, 400];
  if (!(qty >= 1 && qty <= 50)) return [{ error: "Make 1 to 50 passes at a time." }, 400];
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return [{ error: "That email doesn't look right." }, 400];
  const at = new Date().toISOString(), codes = [];
  for (let i = 0; i < qty; i++) {
    let code, tries = 0;
    for (;;) {
      code = newCode("CR");
      try { await saveCrew({ code, name: qty > 1 ? `${name} ${i + 1}` : name, role, email, phone, note, at, scans: 0 }, false); break; }
      catch (e) { if (++tries > 4) throw e; }
    }
    codes.push(code);
  }
  return [{ ok: true, codes, name, role, email }, 200];
}

// ---------- organizers (admins only, checked in POST) ----------
// org_add { name, email } makes the organizer and their login, and emails the welcome. org_login { code, email } gives one
// a login or moves it to another email. org_invite sends the welcome again. The rest is in _market.js.
async function organizerAction(b, me) {
  const done = async (extra = {}) => [{ ok: true, ...extra, ...(await marketersView(me)) }, 200];
  const email = clean(b.email, 120).toLowerCase();
  const TAKEN = [{ error: "Someone already logs in with that email. Use a different one." }, 409];
  const unique = err => { if (/UNIQUE/i.test(String(err && err.message))) return TAKEN; throw err; };
  if (b.action === "org_welcome") { await saveWelcome(b.text); return done(); }
  if (b.action === "org_add") {
    const name = clean(b.name, 60);
    if (name.length < 2) return [{ error: "Type the organizer's name." }, 400];
    if (!emailOk(email)) return [{ error: "Type the organizer's email. They log in with it." }, 400];
    let uid;
    try { uid = await addOrganizerLogin({ name, email }); } catch (err) { return unique(err); }
    let r;
    try { r = await marketerAction({ action: "org_add", name, email, uid }); } catch (err) { await removeStaff(uid); throw err; }
    if (r.error) { await removeStaff(uid); return [{ error: r.error }, 400]; }
    return done({ code: r.code, sent: await organizerWelcome(await findOrganizer(r.code), me) });
  }
  const rec = await findOrganizer(b.code);
  if (!rec) return [{ error: "That organizer isn't on the list." }, 400];
  if (b.action === "org_login") {
    if (!emailOk(email)) return [{ error: "Type a valid email." }, 400];
    let uid = rec.uid;
    try { if (uid) await moveOrganizer(uid, email); else uid = await addOrganizerLogin({ name: rec.name, email }); } catch (err) { return unique(err); }
    try { await linkOrganizer(rec.code, uid, email); } catch (err) { if (!rec.uid) await removeStaff(uid); throw err; }
    return done({ sent: await organizerWelcome({ ...rec, uid, email }, me) });
  }
  if (["org_invite", "org_login_off", "org_login_on"].includes(b.action)) {
    const login = rec.uid && (await organizerLogins()).get(rec.uid);
    if (!login) return [{ error: "They have no login yet. Add their email first." }, 400];
    if (b.action !== "org_invite") { await setDisabled(rec.uid, b.action === "org_login_off"); return done(); }
    if (login.off) return [{ error: "Their login is switched off. Switch it on first." }, 409];
    return done({ sent: await organizerWelcome(rec, me) });
  }
  const r = await marketerAction({ action: b.action, code: b.code, name: b.name, note: b.note, off: b.off });
  if (r.error) return [{ error: r.error }, 400];
  if (rec.uid && b.action === "org_remove") await removeStaff(rec.uid);
  if (rec.uid && b.action === "org_edit" && b.name !== undefined) await renameOrganizer(rec.uid, clean(b.name, 60));
  return done();
}
// Emails the welcome. Until they have a password it carries a one-time link to pick one, also returned for WhatsApp.
async function organizerWelcome(rec, me) {
  const login = (await organizerLogins()).get(rec.uid), fresh = login.invited;
  const link = `${SITE()}/organizer/` + (fresh ? "?link=" + await newToken(rec.uid, "invite", 7 * 864e5, me.id) : "");
  let emailed = false, mailError = "";
  if (mailConfigured()) {
    try {
      const r = await sendOrganizerWelcome({ to: login.email, name: rec.name, message: (await loadMarketers()).welcome, link, fresh, sale: `${SITE()}/act1/?m=${rec.code}`, ev: await eventInfo() });
      emailed = !!r.sent; mailError = (r.errors || []).join(" · ");
    } catch (e) { console.error("organizer welcome failed:", String((e && e.message) || e).slice(0, 160)); }
  }
  return { link, kind: fresh ? "orginvite" : "orginfo", emailed, mailError, to: login.email, name: rec.name };
}

// ---------- staff logins ----------
const emailOk = e => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);
function pwErr(pw) {
  if (pw.length < 8) return "Use at least 8 characters for the password.";
  if (pw.length > 200) return "That password is too long.";
  return "";
}
const permsIn = b => cleanPerms(b.perms);
// A one-time link for a login: invite (7 days) or reset (24 hours from the admin page). Emailed when the
// site can send email; always returned too, so the admin can copy it into WhatsApp.
async function staffLink(u, kind, me) {
  const token = await newToken(u.id, kind, kind === "invite" ? 7 * 864e5 : 864e5, me.id);
  const link = `${SITE()}/staff/?link=${token}`;
  let emailed = false, mailError = "";
  if (mailConfigured()) {
    const r = await sendStaffLink({ to: u.email, name: u.name, link, kind, by: kind === "invite" ? (me && me.name) || "" : "" });
    emailed = !!r.sent; mailError = (r.errors || []).join(" · ");
  }
  return { link, kind, emailed, mailError, to: u.email, name: u.name };
}
async function staffAction(b, me) {
  if (!dbConfigured()) return [{ error: "Staff logins aren't switched on. Add TURSO_DATABASE_URL and TURSO_AUTH_TOKEN in Vercel." }, 503];
  if (b.action === "staff_log") return [{ ok: true, rows: await listLog() }, 200];
  if (b.action === "staff_decline") {
    const q = await getRequest(b.rid);
    if (!q) return [{ error: "That request is already gone." }, 404];
    await deleteRequest(String(q.id));
    return [{ ok: true, staff: await listStaff(), requests: await listRequests() }, 200];
  }
  // Nobody can hand out access they don't have, or touch the login of someone who has more: otherwise
  // Staff logins access alone would be enough to become an admin.
  const within = perms => perms.every(p => can(me, p));
  const TOO_MUCH = [{ error: "You can only give access that you have yourself." }, 403];
  if (b.action === "staff_add") {
    const name = clean(b.name, 60), email = clean(b.email, 120).toLowerCase(), pw = String(b.password || ""), perms = permsIn(b);
    if (name.length < 2) return [{ error: "Enter their name." }, 400];
    if (!emailOk(email)) return [{ error: "Enter a valid email." }, 400];
    if (!perms.length) return [{ error: "Tick at least one thing they can do." }, 400];
    if (!within(perms)) return TOO_MUCH;
    if (pw) { const e = pwErr(pw); if (e) return [{ error: e }, 400]; }
    let id;
    try { id = await addStaff({ name, email, password: pw, perms }); }
    catch (err) {
      if (/UNIQUE/i.test(String(err && err.message))) return [{ error: "Someone already logs in with that email." }, 409];
      throw err;
    }
    if (pw) return [{ ok: true, staff: await listStaff(), requests: await listRequests() }, 200];
    return [{ ok: true, ...(await staffLink({ id, name, email }, "invite", me)), staff: await listStaff(), requests: await listRequests() }, 200];
  }
  const u = await getStaff(b.id);
  if (!u) return [{ error: "Staff login not found." }, 404];
  if (!within(permsOf(String(u.role), u.perms))) return [{ error: "This person has access that you don't, so you can't change their login. Ask someone with full access." }, 403];
  const self = me.via === "login" && me.id === String(u.id);
  // Stops anyone locking themselves out by accident: there is no master key to get back in.
  // Their own password needs the old one, so it's changed at /staff/: a login left open mustn't be enough to take it over.
  if (self) return [{ error: b.action === "staff_password" || b.action === "staff_link" ? "Change your own password at /staff/." : "You can't change your own access. Ask another person with Staff logins access." }, 409];
  if (b.action === "staff_perms" || b.action === "staff_role") {
    // staff_role (older pages): "admin" = everything, "door" = scanner only.
    const perms = b.action === "staff_role" ? (b.role === "admin" ? ALL_PERMS.slice() : b.role === "door" ? ["door"] : []) : permsIn(b);
    if (!perms.length) return [{ error: "Tick at least one thing they can do, or switch the login off." }, 400];
    if (!within(perms)) return TOO_MUCH;
    await setPerms(String(u.id), perms);
  } else if (b.action === "staff_off") {
    await setDisabled(String(u.id), true);
  } else if (b.action === "staff_on") {
    await setDisabled(String(u.id), false);
  } else if (b.action === "staff_password") {
    const pw = String(b.password || ""), e = pwErr(pw); if (e) return [{ error: e }, 400];
    await setPassword(String(u.id), pw);
  } else if (b.action === "staff_link") {
    const kind = String(u.pass) === INVITED ? "invite" : "reset";
    return [{ ok: true, ...(await staffLink({ id: String(u.id), name: String(u.name), email: String(u.email) }, kind, me)), staff: await listStaff() }, 200];
  } else if (b.action === "staff_delete") {
    await removeStaff(String(u.id));
  } else return [{ error: "Unknown action." }, 400];
  return [{ ok: true, staff: await listStaff() }, 200];
}
