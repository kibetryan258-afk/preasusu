// NOCTRA Act 1 tickets (17 April 2027): the page's API. Logic lives in _act1.js.
// Prices and caps live on the server; the browser never decides what a ticket costs.
import { TIERS, json, readJson, save, tierOfCode, stats, countUsed, paymentsMode, checkOrder, issue, findByRef, adminOk } from "./_act1.js";

export async function GET(req) {
  const u = new URL(req.url);
  const code = u.searchParams.get("code");
  try {
    if (u.searchParams.has("admin")) {
      if (!adminOk(req)) return json({ error: "Wrong key." }, 401);
      const s = await stats();
      const revenue = Object.entries(s.sold).reduce((a, [k, n]) => a + n * TIERS[k].price, 0);
      return json({ ...s, used: await countUsed(), revenue, payments: paymentsMode() });
    }
    if (u.searchParams.has("ref")) {
      const found = await findByRef(u.searchParams.get("ref"), u.searchParams.get("email"));
      if (!found) return json({ error: "No tickets found for that reference and email." }, 404);
      return json(found);
    }
    if (code) {
      const tier = tierOfCode(code);
      if (!tier) return json({ error: "That doesn't look like a ticket code." }, 400);
      const c = code.toUpperCase().trim();
      const t = await readJson(`act1/tickets/${tier}/${c}.json`);
      if (!t) return json({ error: "Ticket not found." }, 404);
      const [used, voided] = await Promise.all([readJson(`act1/used/${c}.json`), readJson(`act1/void/${tier}/${c}.json`)]);
      const view = { code: c, tier, tierName: TIERS[tier].name, name: String(t.name || "").split(" ")[0], verified: !!t.verified, test: !!t.test, comp: !!t.comp, usedAt: used ? used.at : null, voidAt: voided ? voided.at : null };
      if (adminOk(req)) Object.assign(view, { name: t.name, email: t.email, phone: t.phone, ref: t.ref, boughtAt: t.at });
      return json(view);
    }
    const s = await stats();
    return json({ tiers: s.tiers, payments: paymentsMode() });
  } catch (e) {
    return json({ error: "Tickets are unavailable right now. Try again in a minute." }, 503);
  }
}

export async function POST(req) {
  let body;
  try { body = await req.json(); } catch { return json({ error: "Bad request." }, 400); }
  try {
    if (body.action === "checkin") {
      if (!adminOk(req)) return json({ error: "Wrong key." }, 401);
      const tier = tierOfCode(body.code);
      if (!tier) return json({ error: "Not a valid ticket code." }, 400);
      const c = String(body.code).toUpperCase().trim();
      const t = await readJson(`act1/tickets/${tier}/${c}.json`);
      if (!t) return json({ ok: false, error: "Ticket not found." }, 404);
      if (await readJson(`act1/void/${tier}/${c}.json`)) return json({ ok: false, void: true, error: "This ticket was cancelled.", name: t.name, tierName: TIERS[tier].name }, 409);
      const prev = await readJson(`act1/used/${c}.json`);
      if (prev) return json({ ok: false, already: true, usedAt: prev.at, name: t.name, tierName: TIERS[tier].name }, 409);
      const at = new Date().toISOString();
      try { await save(`act1/used/${c}.json`, { at }); }
      catch { return json({ ok: false, already: true, name: t.name, tierName: TIERS[tier].name }, 409); }
      return json({ ok: true, code: c, name: t.name, tierName: TIERS[tier].name, verified: !!t.verified, test: !!t.test, comp: !!t.comp, usedAt: at });
    }

    if (body.action !== "buy") return json({ error: "Unknown action." }, 400);
    const { error, order } = checkOrder(body);
    if (error) return json({ error }, 400);
    const r = await issue(order, { testMode: body.testMode });
    return json(r.body, r.status);
  } catch (e) {
    return json({ error: "Something went wrong on our side. If you were charged, email noctranbo@gmail.com with your payment reference." }, 500);
  }
}
