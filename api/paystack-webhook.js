// Paystack calls this after a successful payment, even if the buyer closed the page,
// so Act 1 tickets are still made. Paste https://noctra-nbo.vercel.app/api/paystack-webhook
// into Paystack: Settings > API Keys & Webhooks > Live Webhook URL.
// Paystack signs the body with HMAC-SHA512 using the secret key; anything unsigned is refused.
import crypto from "node:crypto";
import { json, checkOrder, issue, secretKey } from "./_act1.js";
import { setInDoc } from "./_db.js";

// A refund, or a buyer disputing the payment with their bank, is noted on the order for the admin page. The tickets keep
// working until staff cancel them, because a refund can be for part of an order.
const MONEY_BACK = ["refund.processed", "charge.dispute.create", "charge.dispute.resolve"];
async function moneyBack(event, d) {
  const ref = String(d.transaction_reference || (d.transaction && d.transaction.reference) || "");
  if (!/^ACT1-[A-Za-z0-9-]{6,40}$/.test(ref)) return false;
  const at = new Date().toISOString(), kes = Math.round(Number(d.amount || d.refund_amount || 0) / 100) || null;
  return setInDoc(`act1/refs/${ref}.json`, event === "refund.processed" ? "refund" : "dispute", { at, kes, ...(event === "charge.dispute.resolve" ? { over: true } : {}) });
}

export async function POST(req) {
  const secret = secretKey();
  if (!secret) return json({ error: "Not set up." }, 503);
  const raw = Buffer.from(await req.arrayBuffer());
  const sig = String(req.headers.get("x-paystack-signature") || "");
  const want = crypto.createHmac("sha512", secret).update(raw).digest("hex");
  if (!/^[0-9a-f]{128}$/.test(sig) || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(want))) return json({ error: "Bad signature." }, 401);

  let ev;
  try { ev = JSON.parse(raw.toString("utf8")); } catch { return json({ ok: true }); }
  const tx = ev && ev.data;
  if (ev && tx && MONEY_BACK.includes(ev.event)) {
    try { return json({ ok: true, noted: await moneyBack(ev.event, tx) }); } catch { return json({ error: "Try again." }, 500); }
  }
  // Only Act 1 ticket payments; other events are acknowledged and ignored.
  if (!ev || ev.event !== "charge.success" || !tx || !String(tx.reference || "").startsWith("ACT1-")) return json({ ok: true, ignored: true });

  let meta = tx.metadata;
  if (typeof meta === "string") { try { meta = JSON.parse(meta); } catch { meta = {}; } }
  const m = (meta && meta.act1) || {};
  const { error, order } = await checkOrder({ ...m, email: (tx.customer && tx.customer.email) || m.email, ref: tx.reference });
  if (error) return json({ ok: true, ignored: error });
  try {
    const r = await issue(order, { paid: tx });
    // 503 means the page is issuing the same tickets right now: ask Paystack to retry later.
    return json({ ok: r.status === 200, status: r.status }, r.status === 503 ? 503 : 200);
  } catch {
    return json({ error: "Try again." }, 500);
  }
}
