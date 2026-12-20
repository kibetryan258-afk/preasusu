// Shared helpers for the shop's order API (files starting with "_" are not routes on Vercel).
// Orders live in the Turso database (kv table) as orders/<ref>.json, next to the tickets.
// Privacy: contact and delivery details (phone, email, address, notes, map pin) are only returned to staff
// logins with the "Shop orders" permission; the public tracking API returns publicView() only, and checks
// the phone against a salted hash.
import crypto from "node:crypto";
import { getDoc, putDoc, delDoc, listDocs, currentUser } from "./_db.js";
import { PRICES } from "./_prices.js";
export { PRICES };

export const STATUSES = ["received", "confirmed", "dispatched", "delivered"];

export const json = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

export const validRef = r => typeof r === "string" && /^NOC-[A-Z0-9]{4,14}$/.test(r);

const SZ = "(XS|S|M|L|XL|XXL)";
export const validSize = s => new RegExp("^" + SZ + "$|^Top " + SZ + ", Bottom " + SZ + "$").test(String(s || ""));
export const ksh = n => "KSh " + Math.round(n).toLocaleString("en-KE");
export const str = (v, max) => String(v == null ? "" : v).slice(0, max);

// Kenyan numbers come as 0712..., +254712..., 254712..., 712...: compare the last 9 digits
export const last9 = phone => String(phone || "").replace(/\D/g, "").slice(-9);
export const hashPhone = phone =>
  crypto.createHash("sha256").update((process.env.PHONE_SALT || "") + ":" + last9(phone)).digest("hex");

const pathOf = ref => "orders/" + ref + ".json";

export const readOrder = ref => getDoc(pathOf(ref));
// create: fails if the order number is already taken
export const saveOrder = (order, { create = false } = {}) => putDoc(pathOf(order.ref), order, !create);
export const deleteOrder = ref => delDoc(pathOf(ref));

// Newest 300 orders, one query.
export async function listOrders() {
  const rows = await listDocs("orders/", true);
  return rows.map(r => r.data).filter(Boolean)
    .sort((a, b) => (b.createdAt || "").localeCompare(a.createdAt || "")).slice(0, 300);
}

// The staff login asking, if it may handle shop orders. Logins only count on GETs and JSON requests,
// so a form on another site can't use them.
export async function shopStaff(request) {
  if (request.method === "POST" && !String(request.headers.get("content-type") || "").includes("application/json")) return null;
  try {
    const u = await currentUser(request);
    return u && u.perms.includes("shop") ? u : null;
  } catch (e) { console.error("shop login check failed:", String((e && e.message) || e).slice(0, 200)); return null; }
}
export const refuse = () => json({ error: "Log in with a staff login that has Shop orders ticked." }, 401);

// What a customer may see about their own order
export const publicView = o => ({ ref: o.ref, firstName: o.firstName, items: o.items, total: o.total, payment: o.payment, status: o.status, note: o.note || "", history: o.history, createdAt: o.createdAt });
