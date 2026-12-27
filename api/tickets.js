// NOCTRA Act 1 tickets (17 April 2027): the page's API. Logic lives in _act1.js.
// Prices and caps live on the server; the browser never decides what a ticket costs.
import { loadSite, venueOf, fillPrice, fromPrice } from "./_site.js";
import { marketerPage, marketerName, organizerPage, eventInfo } from "./_market.js";
import { MAX_QTY, json, readJson, tierOfCode, isCrewCode, readCrew, crewScan, claimEntry, stats, loadSettings, countUsed, paymentsMode, checkOrder, issue, findByRef, resendByEmail, staffOf, can, chargeMpesa, payStatus } from "./_act1.js";
import { take, giveBack, dbConfigured, evenTime, currentLogin, ORGANIZER } from "./_db.js";
import { mailConfigured } from "./_mail.js";
import { addNotify, addNews } from "./_notify.js";
import { checkPromo, promoLabel, promoPrice } from "./_promo.js";
import { transferStart, transferConfirm, ticketStates } from "./_transfer.js";
import { eventIcs } from "./_ics.js";
import { SITE } from "./_mail.js";

const nameOf = (cfg, tier) => (cfg.tiers[tier] || {}).name || tier;
// A group ticket says which of its people this code is for: "Squad · 2 of 5".
const seatName = (cfg, tier, t) => nameOf(cfg, tier) + (t && t.group && t.group.of > 1 ? ` · ${t.group.n} of ${t.group.of}` : "");

const ipOf = req => String(req.headers.get("x-forwarded-for") || "local").split(",")[0].trim().slice(0, 64);
// Looking up ticket codes: only ones that don't exist count, so guessing is slowed and buyers aren't.
const LOOKUPS = [120, 3600e3];

export async function GET(req) {
  const u = new URL(req.url);
  const code = u.searchParams.get("code");
  try {
    if (u.searchParams.has("admin")) {
      const me = await staffOf(req);
      if (!me) return json({ error: "Please log in." }, 401);
      if (!can(me, "door", "find")) return json({ error: "Your login can't use the door scanner." }, 403);
      const s = await stats();
      const money = can(me, "find") ? { revenue: s.tiers.reduce((a, t) => a + t.sold * t.price, 0) } : {};
      return json({ ...s, used: await countUsed(), ...money, payments: paymentsMode() });
    }
    // ?ics=1: the event for the buyer's calendar
    if (u.searchParams.has("ics")) {
      const ics = eventIcs(await loadSite(), SITE());
      if (!ics) return json({ error: "The event has no date yet." }, 404);
      return new Response(ics, { headers: { "content-type": "text/calendar; charset=utf-8", "content-disposition": 'inline; filename="noctra.ics"', "cache-control": "no-store" } });
    }
    if (u.searchParams.has("ref")) {
      const found = await findByRef(u.searchParams.get("ref"), u.searchParams.get("email"));
      if (!found) return json({ error: "No order matches that reference and email. Check the reference on your Paystack receipt, or leave the reference empty and we'll email your tickets to you." }, 404);
      // People with tickets may see the venue once staff share it with ticket holders
      let venue = null; try { venue = venueOf(await loadSite(), "holders"); } catch {}
      return json({ ...found, venue });
    }
    // ?mk=<private key>: a marketer's or organizer's own page. ?by=<code>: the first name on a marketer's link.
    if (u.searchParams.has("mk")) {
      const d = await marketerPage(u.searchParams.get("mk"));
      return d ? json(d) : json({ error: "This link isn't on our list. Ask NOCTRA for your link." }, 404);
    }
    // ?organizer: the logged-in organizer's own sales, and the event's details
    if (u.searchParams.has("organizer")) {
      const me = await currentLogin(req);
      if (!me || me.role !== ORGANIZER) return json({ error: "Please log in." }, 401);
      const d = await organizerPage(me.id);
      return d ? json({ ...d, event: await eventInfo() }) : json({ error: "Your organizer page isn't there any more. Ask NOCTRA about it." }, 404);
    }
    if (u.searchParams.has("by")) return json({ name: await marketerName(u.searchParams.get("by")) });
    // ?venue&code=…: the venue for someone holding a real ticket (when staff share it with ticket holders)
    if (u.searchParams.has("venue")) {
      const cfg = await loadSettings(), c = String(code || "").toUpperCase().trim(), tier = tierOfCode(c, cfg);
      const t = tier ? await readJson(`act1/tickets/${tier}/${c}.json`) : null;
      if (!t || t.test || (await readJson(`act1/void/${tier}/${c}.json`))) return json({ venue: null });
      return json({ venue: venueOf(await loadSite(), "holders") });
    }
    if (code && isCrewCode(code)) {
      const me = await staffOf(req);
      if (!me) return json({ error: "Please log in." }, 401);
      if (!can(me, "door", "crew", "find")) return json({ error: "Your login can't look up crew passes." }, 403);
      const r = await readCrew(code);
      if (!r) return json({ error: "Crew pass not found." }, 404);
      return json({ crew: true, code: r.code, tierName: "Crew", name: r.name, role: r.role || "", email: r.email || "", phone: r.phone || "", lastScan: r.lastScan || null, scans: r.scans || 0, voidAt: r.revokedAt || null });
    }
    if (code) {
      const cfg = await loadSettings();
      const tier = tierOfCode(code, cfg);
      if (!tier) return json({ error: "That doesn't look like a ticket code." }, 400);
      const me = await staffOf(req), k = "lookupip:" + ipOf(req);
      if (!me && !(await take(k, ...LOOKUPS))) return json({ error: "Too many tries. Wait an hour and try again." }, 429);
      const c = code.toUpperCase().trim();
      const t = await readJson(`act1/tickets/${tier}/${c}.json`);
      if (t && !me) await giveBack(k);
      if (!t) return json({ error: "Ticket not found." }, 404);
      const [used, voided] = await Promise.all([readJson(`act1/used/${c}.json`), readJson(`act1/void/${tier}/${c}.json`)]);
      const view = { code: c, tier, tierName: seatName(cfg, tier, t), name: String(t.name || "").split(" ")[0], verified: !!t.verified, test: !!t.test, comp: !!t.comp, usedAt: used ? used.at : null, voidAt: voided ? voided.at : null, passed: !!(voided && voided.passed) };
      if (can(me, "door", "find", "edit", "guests")) Object.assign(view, { name: t.name, email: t.email, phone: t.phone, ref: t.ref, boughtAt: t.at });
      return json(view);
    }
    // The public page sees prices and whether each type is on sale, not how many are left.
    // Types staff added and switched off stay hidden, so they can be set up before launch.
    const s = await stats();
    const tiers = s.tiers.filter(t => !t.custom || t.on).map(t => ({ id: t.id, name: t.name, prefix: t.prefix, custom: t.custom, perks: t.perks, people: t.people, price: t.price, open: t.open, waiting: t.waiting, soldOut: t.left === 0, until: t.until, max: Math.min(MAX_QTY, t.left) }));
    const site = await loadSite();
    // Vercel keeps this answer for 5 seconds, so a rush of visitors doesn't become a rush on the database.
    const res = json({ tiers, payments: paymentsMode(), closed: !!site.ticketsClosed, closedMessage: site.ticketsClosed ? site.closedMessage : "", venue: venueOf(site, "everyone"),
      countdownTo: site.countdownTo, eventEndsAt: site.eventEndsAt || "", eventName: site.eventName, doneLabel: site.doneLabel, doneText: site.doneText, afterLabel: site.afterLabel, afterText: site.afterText,
      faq: fillPrice(site.faq, fromPrice(s.tiers)) });
    if (!u.search) res.headers.set("cache-control", "public, max-age=0, s-maxage=5");
    return res;
  } catch (e) {
    console.error("tickets GET failed:", e && e.code, String((e && e.message) || e).slice(0, 200));
    return json({ error: "Tickets are unavailable right now. Try again in a minute." }, 503);
  }
}

export async function POST(req) {
  let body;
  try { body = await req.json(); } catch { return json({ error: "Bad request." }, 400); }
  try {
    // Lost tickets, email only: they're emailed to the address on the order. Same answer either way.
    if (body.action === "recover") {
      const email = String(body.email || "").trim().toLowerCase().slice(0, 120);
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json({ error: "Enter the email you paid with." }, 400);
      if (!mailConfigured()) return json({ error: "We can't email tickets right now. Enter the reference from your Paystack receipt too (it starts with ACT1-), or email noctranbo@gmail.com." }, 503);
      const ip = ipOf(req);
      if (dbConfigured() && (!(await take("recoverip:" + ip, 10, 3600e3)) || !(await take("recover:" + email, 3, 3600e3)))) return json({ error: "We've already sent these a few times. Wait an hour, check Spam, or email noctranbo@gmail.com." }, 429);
      await evenTime(resendByEmail(email)); // so the wait doesn't say whether that email has tickets
      return json({ ok: true });
    }
    // "My tickets" on someone's phone: which of its saved tickets were upgraded, transferred, used or cancelled.
    if (body.action === "mine") {
      const k = "mineip:" + ipOf(req);
      if (!(await take(k, ...LOOKUPS))) return json({ error: "Too many tries. Wait an hour and try again." }, 429);
      const states = await ticketStates(body.codes);
      if (Object.keys(states).length) await giveBack(k);
      return json({ tickets: states });
    }
    // Passing a ticket to someone else (see _transfer.js)
    if (body.action === "transfer" || body.action === "transfer_confirm") {
      const ip = ipOf(req);
      return json(...await (body.action === "transfer" ? transferStart(body, ip) : transferConfirm(body)));
    }
    // "Tell me when tickets open" while sales are closed. Limited per connection so nobody fills the list.
    if (body.action === "notify") {
      const ip = ipOf(req);
      if (dbConfigured() && !(await take("notifyip:" + ip, 8, 3600e3))) return json({ error: "That's a lot of sign-ups. Try again in an hour." }, 429);
      const r = await addNotify(body.email);
      return r.error ? json(r, 400) : json({ ok: true });
    }
    // The home page newsletter ("Claim your star"). Same limit per connection.
    if (body.action === "news") {
      const ip = ipOf(req);
      if (dbConfigured() && !(await take("newsip:" + ip, 8, 3600e3))) return json({ error: "That's a lot of sign-ups. Try again in an hour." }, 429);
      const r = await addNews(body.email);
      return r.error ? json(r, 400) : json(r);
    }
    if (body.action === "checkin") {
      const me = await staffOf(req);
      if (!me) return json({ error: "Please log in." }, 401);
      if (!can(me, "door", "edit")) return json({ error: "Your login can't let people in." }, 403);
      if (isCrewCode(body.code)) return json(...await crewScan(body.code));
      const cfg = await loadSettings();
      const tier = tierOfCode(body.code, cfg);
      if (!tier) return json({ error: "Not a valid ticket code." }, 400);
      const c = String(body.code).toUpperCase().trim();
      const t = await readJson(`act1/tickets/${tier}/${c}.json`);
      if (!t) return json({ ok: false, error: "Ticket not found." }, 404);
      // Checked and marked used in one step, so a second scanner or a transfer at the same moment can't let in two people.
      const at = new Date().toISOString();
      if (!(await claimEntry(tier, c, at, me.name))) {
        const gone = await readJson(`act1/void/${tier}/${c}.json`);
        if (gone) return json({ ok: false, void: true, error: gone.passed ? "This ticket was transferred to someone else. They have a new QR code." : "This ticket was cancelled.", name: t.name, tierName: seatName(cfg, tier, t) }, 409);
        const prev = await readJson(`act1/used/${c}.json`);
        if (!prev) throw new Error("check-in changed during the scan");
        return json({ ok: false, already: true, usedAt: prev.at, name: t.name, tierName: seatName(cfg, tier, t) }, 409);
      }
      return json({ ok: true, code: c, name: t.name, tierName: seatName(cfg, tier, t), verified: !!t.verified, test: !!t.test, comp: !!t.comp, usedAt: at });
    }

    // A promo code typed at checkout: what it does and each type's price with it. Only wrong codes count towards
    // the limit, which stops guessing; many buyers can share one connection on mobile data.
    if (body.action === "promo") {
      const ip = ipOf(req);
      if (!(await take("promoip:" + ip, 60, 3600e3))) return json({ error: "Too many wrong promo codes. Try again in an hour." }, 429);
      const { error, promo } = await checkPromo(body.code);
      if (error) return json({ error }, 404);
      await giveBack("promoip:" + ip);
      const cfg = await loadSettings();
      const prices = Object.fromEntries(Object.entries(cfg.tiers).filter(([, t]) => !t.custom || t.on).map(([id, t]) => [id, promoPrice(t.price, t.people, promo)]));
      return json({ ok: true, code: promo.code, label: promoLabel(promo), prices });
    }

    // M-Pesa: send the prompt to the buyer's phone. Limited per phone and per connection, so nobody can flood a number with prompts.
    if (body.action === "mpesa") {
      const { error, order } = await checkOrder(body);
      if (error) return json({ error }, 400);
      const ip = ipOf(req);
      const tel = String(order.phone).replace(/[^\d]/g, "").slice(-9);
      if (dbConfigured()) {
        if (!(await take("mpesaip:" + ip, 12, 3600e3)) || !(await take("mpesa:" + tel, 4, 15 * 60e3))) return json({ error: "Too many M-Pesa prompts. Wait a few minutes, or pay by card.", card: true }, 429);
      }
      const r = await chargeMpesa(order);
      return json(r.body, r.status);
    }
    if (body.action === "paystatus") return json(await payStatus(body.ref));
    if (body.action !== "buy") return json({ error: "Unknown action." }, 400);
    const { error, order } = await checkOrder(body);
    if (error) return json({ error }, 400);
    const r = await issue(order, { testMode: body.testMode });
    return json(r.body, r.status);
  } catch (e) {
    console.error("tickets " + String(body && body.action).slice(0, 20) + " failed:", e && e.code, String((e && e.message) || e).slice(0, 200));
    if (body && body.action === "checkin") return json({ ok: false, retry: true, error: "The scan didn't save. Scan it again." }, 503);
    return json({ error: "Something went wrong on our side. If you were charged, email noctranbo@gmail.com with your payment reference." }, 500);
  }
}
