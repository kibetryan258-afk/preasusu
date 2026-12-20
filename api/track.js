// POST /api/track {ref, phone} - a customer checks their order; both must match.
// The phone travels in the request body (not the address) so it never lands in logs or browser history.
import { json, validRef, hashPhone, readOrder, publicView } from "./_store.js";

export async function POST(request) {
  let b;
  try { b = await request.json(); } catch { b = {}; }
  const ref = String(b.ref || "").trim().toUpperCase(), phone = String(b.phone || "");
  const notFound = () => json({ error: "We couldn't find an order with that number and phone. Check both and try again." }, 404);
  if (!validRef(ref)) return notFound();
  const order = await readOrder(ref).catch(e => { console.error("track read failed:", String((e && e.message) || e).slice(0, 200)); return null; });
  if (!order || order.phoneHash !== hashPhone(phone)) return notFound();   // same answer either way, so order numbers can't be probed
  return json(publicView(order));
}
