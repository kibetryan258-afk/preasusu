// POST /api/orders - the checkout saves a new order here (status "received")
// Nothing about money is taken on trust from the shop page:
//  - items must be real products in real sizes, and the total is worked out here from PRICES
//  - "paid online" is only recorded after asking Paystack directly (needs PAYSTACK_SECRET_KEY); otherwise the
//    dashboard shows the payment as NOT verified, so a fake "paid" order can't trick anyone into dispatching
import { json, validRef, last9, hashPhone, saveOrder, str, PRICES, validSize, ksh } from "./_store.js";

async function verifyPaystack(reference, totalKsh) {
  const secret = process.env.PAYSTACK_SECRET_KEY || "";
  if (!secret) return "Online payment NOT verified (Paystack secret key not set) - check Paystack before dispatch";
  try {
    const r = await fetch("https://api.paystack.co/transaction/verify/" + encodeURIComponent(reference), { headers: { authorization: "Bearer " + secret } });
    const d = (await r.json()).data || {};
    const ok = r.ok && d.status === "success" && d.currency === "KES" && d.reference === reference && Number(d.amount) >= Math.round(totalKsh * 100);
    if (ok) return (/^sk_test_/.test(secret) ? "TEST payment verified (not real money)" : "Paid online - verified with Paystack") + " (" + ksh(d.amount / 100) + ")";
    return "Online payment FAILED verification - do not dispatch (Paystack: " + str(d.status || "not found", 20) + ")";
  } catch { return "Online payment NOT verified (could not reach Paystack) - check Paystack before dispatch"; }
}

export async function POST(request) {
  let b;
  try { b = await request.json(); } catch { return json({ error: "Invalid request" }, 400); }
  if (!validRef(b.ref)) return json({ error: "Invalid order number" }, 400);
  if (last9(b.phone).length !== 9) return json({ error: "Invalid phone number" }, 400);
  const raw = Array.isArray(b.items) ? b.items.slice(0, 30) : [];
  const items = raw.map(i => ({ name: str(i && i.name, 80), size: str(i && i.size, 24), q: Math.max(1, Math.min(99, parseInt(i && i.q, 10) || 1)) }));
  if (!items.length || items.some(i => !(i.name in PRICES) || !validSize(i.size))) return json({ error: "Unknown product or size" }, 400);
  const totalKsh = items.reduce((a, i) => a + PRICES[i.name] * i.q, 0);

  // A payment can only count for the order it was made for: the checkout uses the order number as the Paystack reference
  const online = b.payMethod === "online";
  const payment = online
    ? (String(b.payRef || "") === b.ref ? await verifyPaystack(b.ref, totalKsh) : "Online payment NOT verified (reference does not match this order) - do not dispatch")
    : "Pay on delivery";

  const now = new Date().toISOString();
  const order = {
    ref: b.ref, phoneHash: hashPhone(b.phone), firstName: str(b.firstName, 40), items,
    email: /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(b.email || "")) ? str(b.email, 120) : "",
    // Delivery details for the owner's dashboard only (never in publicView)
    phone: str(b.phone, 20), area: str(b.area, 40), address: str(b.address, 160), notes: str(b.notes, 200),
    pin: /^https:\/\/www\.google\.com\/maps\?q=-?\d+(\.\d+)?,-?\d+(\.\d+)?$/.test(String(b.pin || "")) ? b.pin : "",
    total: ksh(totalKsh), payment, status: "received", history: [{ status: "received", at: now }], createdAt: now,
  };
  // shortcut: anyone can still create a pay-on-delivery order record (no captcha); a Vercel Firewall rate limit on /api/ would stop floods
  try { await saveOrder(order, { create: true }); }
  catch (e) {
    const msg = String((e && e.message) || e);
    if (/UNIQUE|constraint/i.test(msg)) return json({ error: "Order already exists" }, 409);
    console.error("save order failed:", msg.slice(0, 200));
    return json({ error: "Couldn't save the order. Try again." }, 500);
  }
  return json({ ok: true });
}
