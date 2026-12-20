// GET  /api/admin                     - list orders
// POST /api/admin {ref, status, note}  - change an order's status and/or the note the customer sees
// DELETE /api/admin?ref=NOC-...      - delete an order (test or cancelled)
// All three need a staff login with the "Shop orders" permission (log in at /staff/).
import { json, shopStaff, refuse, listOrders, readOrder, saveOrder, deleteOrder, validRef, str, STATUSES } from "./_store.js";

export async function DELETE(request) {
  if (!await shopStaff(request)) return refuse();
  const ref = new URL(request.url).searchParams.get("ref") || "";
  if (!validRef(ref)) return json({ error: "Invalid order number" }, 400);
  await deleteOrder(ref);
  return json({ ok: true });
}

export async function GET(request) {
  const me = await shopStaff(request);
  if (!me) return refuse();
  try { return json({ me: { name: me.name, email: me.email }, orders: await listOrders() }); }
  catch (e) { console.error("list orders failed:", String((e && e.message) || e).slice(0, 200)); return json({ error: "Couldn't load orders. Try again." }, 500); }
}

export async function POST(request) {
  if (!await shopStaff(request)) return refuse();
  let b;
  try { b = await request.json(); } catch { return json({ error: "Invalid request" }, 400); }
  if (!validRef(b.ref) || !STATUSES.includes(b.status)) return json({ error: "Invalid order or status" }, 400);
  const order = await readOrder(b.ref);
  if (!order) return json({ error: "Order not found" }, 404);
  const note = str(b.note, 200).trim(), changed = order.status !== b.status || note !== (order.note || "");
  if (changed) {
    order.status = b.status; order.note = note;
    order.history = [...(order.history || []), { status: b.status, at: new Date().toISOString(), ...(note ? { note } : {}) }];
    await saveOrder(order);
  }
  return json({ ok: true, changed, order });
}
