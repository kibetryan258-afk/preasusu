// Paystack calls this after a successful payment, even if the buyer closed the page,
// so Act 1 tickets are still made. Paste https://noctra-nbo.vercel.app/api/paystack-webhook
// into Paystack: Settings > API Keys & Webhooks > Live Webhook URL.
// Paystack signs the body with HMAC-SHA512 using the secret key; anything unsigned is refused.
import crypto from "node:crypto";
import { json, checkOrder, issue } from "./_act1.js";

export async function POST(req) {
  const secret = process.env.PAYSTACK_SECRET_KEY;
  if (!secret) return json({ error: "Not set up." }, 503);
  const raw = Buffer.from(await req.arrayBuffer());
  const sig = String(req.headers.get("x-paystack-signature") || "");
  const want = crypto.createHmac("sha512", secret).update(raw).digest("hex");
  if (sig.length !== want.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(want))) return json({ error: "Bad signature." }, 401);

  let ev;
  try { ev = JSON.parse(raw.toString("utf8")); } catch { return json({ ok: true }); }
  const tx = ev && ev.data;
  // Only Act 1 ticket payments; shop orders and other events are acknowledged and ignored.
  if (ev.event !== "charge.success" || !tx || !String(tx.reference || "").startsWith("ACT1-")) return json({ ok: true, ignored: true });

  let meta = tx.metadata;
  if (typeof meta === "string") { try { meta = JSON.parse(meta); } catch { meta = {}; } }
  const m = (meta && meta.act1) || {};
  const { error, order } = checkOrder({ ...m, email: (tx.customer && tx.customer.email) || m.email, ref: tx.reference });
  if (error) return json({ ok: true, ignored: error });
  try {
    const r = await issue(order, { paid: tx });
    // 503 means the page is issuing the same tickets right now: ask Paystack to retry later.
    return json({ ok: r.status === 200, status: r.status }, r.status === 503 ? 503 : 200);
  } catch {
    return json({ error: "Try again." }, 500);
  }
}
