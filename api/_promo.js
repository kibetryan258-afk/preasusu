// Promo codes: staff make them on the admin page (Settings tab), buyers type one at checkout and pay less.
// Stored at act1/promos.json: { list: [{ code, kind: "percent"|"amount", value, max, until, off, offAt, at }] }.
//   percent: value % off each ticket; amount: KSh value off each ticket (a group ticket counts as one).
//   max: how many orders can use it (0 = no limit). until: when it ends (null = never).
// Each paid order that used a code is noted once at act1/promo-uses/<CODE>/<payment ref>.json.
import { getDoc, putDoc, listDocs, countDocs } from "./_db.js";

const PATH = "act1/promos.json", USES = "act1/promo-uses/";
export const MIN_PRICE = 10;    // KSh; the lowest price of a ticket on sale. Free tickets are made on the guest list.
export const MAX_PERCENT = 90;
// Someone who started paying while a code worked still gets its price if it stops working before they finish.
export const GRACE_MS = 15 * 60e3;

export const tidyPromo = c => String(c || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 20);
const load = async () => { const d = await getDoc(PATH); return d && Array.isArray(d.list) ? d.list : []; };
const store = list => putDoc(PATH, { list }, true);

export const promoLabel = p => p.kind === "percent" ? p.value + "% off" : "KSh " + p.value.toLocaleString("en-KE") + " off each ticket";

// A ticket's price with the code. A group ticket's price stays divisible by its people, so each share is whole shillings.
export function promoPrice(price, people, p) {
  if (!p) return price;
  const cut = Math.floor(p.kind === "percent" ? price * (100 - p.value) / 100 : price - p.value), n = people || 1;
  return Math.max(Math.min(price, MIN_PRICE), Math.floor(cut / n) * n);
}

// Why a code can't be used at this moment ("" when it can). "at" is in ms.
async function whyNot(p, at) {
  if (!p) return "That promo code isn't right. Check the spelling.";
  if (p.off && !(Date.parse(p.offAt) > at)) return "That promo code isn't working any more.";
  if (p.until && at > Date.parse(p.until)) return "That promo code has ended.";
  if (p.max) {
    const used = (await listDocs(USES + p.code + "/")).filter(u => Date.parse(u.uploadedAt) <= at).length;
    if (used >= p.max) return "That promo code has been used up.";
  }
  return "";
}
// A code typed at checkout: { promo } or { error }.
export async function checkPromo(code) {
  const c = tidyPromo(code), p = c && (await load()).find(x => x.code === c);
  const error = await whyNot(p, Date.now());
  return error ? { error } : { promo: p };
}
// The code on a payment made at paidAt (ms), or null when it didn't work then.
export async function promoForPayment(code, paidAt) {
  const c = tidyPromo(code), p = c && (await load()).find(x => x.code === c);
  return p && !(await whyNot(p, paidAt - GRACE_MS) && await whyNot(p, paidAt)) ? p : null;
}
// What to save together with an order's tickets to count its use of a code, and the most uses allowed.
// A limited code lets in a few extra (1 to 5): people who were already paying when the last use went.
const EXTRA = max => Math.min(5, Math.max(1, Math.ceil(max / 10)));
export async function promoUse(code, ref) {
  const p = (await load()).find(x => x.code === code), under = USES + code + "/";
  return { doc: { path: under + ref + ".json", data: { at: new Date().toISOString() } },
    limit: p && p.max ? { made: under, gone: "act1/none/", per: 1, add: 1, max: p.max + EXTRA(p.max) } : null };
}
// True when a code has no uses left, not even the few extra.
export async function promoFull(use) { return !!use.limit && await countDocs(use.limit.made) >= use.limit.max; }
// Notes that an order used a code. Saving it twice counts once.
export const usePromo = (code, ref) => putDoc(USES + code + "/" + ref + ".json", { at: new Date().toISOString() }, true);

// ---------- admin page ----------
export async function promoList() {
  const list = await load(), used = {};
  for (const u of await listDocs(USES)) { const c = u.pathname.slice(USES.length).split("/")[0]; used[c] = (used[c] || 0) + 1; }
  const now = Date.now();
  return list.map(p => {
    const n = used[p.code] || 0;
    return { ...p, label: promoLabel(p), used: n, state: p.off ? "off" : p.until && now > Date.parse(p.until) ? "ended" : p.max && n >= p.max ? "used up" : "on" };
  }).sort((a, b) => String(b.at).localeCompare(String(a.at)));
}
export async function promoAction(b) {
  const list = await load(), code = tidyPromo(b.code);
  if (b.action === "promo_add") {
    // Signs such as @ or - are dropped here and at checkout, so buyers can type the code with or without them.
    const typed = String(b.code || "").toUpperCase().replace(/[^\p{L}\p{N}]/gu, "");
    if (!/^[A-Z0-9]{3,20}$/.test(typed)) return { error: "A promo code needs 3 to 20 letters (A to Z) or numbers." };
    if (list.some(p => p.code === code)) return { error: `There's already a code called ${code}.` };
    if (list.length >= 200) return { error: "That's the most promo codes the list can hold." };
    const kind = b.kind === "amount" ? "amount" : "percent", value = Number(b.value);
    if (kind === "percent" && !(Number.isInteger(value) && value >= 1 && value <= MAX_PERCENT)) return { error: `The discount must be 1 to ${MAX_PERCENT}%. For free tickets, make a Guest ticket.` };
    if (kind === "amount" && !(Number.isInteger(value) && value >= 1 && value <= 1000000)) return { error: "Enter how many shillings to take off each ticket." };
    const max = b.max === undefined || b.max === "" || b.max === null ? 0 : Number(b.max);
    if (!(Number.isInteger(max) && max >= 0 && max <= 100000)) return { error: "The number of orders must be between 1 and 100,000, or empty for no limit." };
    let until = null;
    if (b.until) {
      if (!Number.isFinite(Date.parse(b.until))) return { error: "The end date isn't a valid date." };
      if (Date.parse(b.until) <= Date.now()) return { error: "The end date has already passed." };
      until = new Date(Date.parse(b.until)).toISOString();
    }
    await store([...list, { code, kind, value, max, until, off: false, offAt: null, at: new Date().toISOString() }]);
    return { ok: true, code };
  }
  const p = list.find(x => x.code === code);
  if (!p) return { error: "That promo code isn't on the list." };
  if (b.action === "promo_off" || b.action === "promo_on") {
    p.off = b.action === "promo_off"; p.offAt = p.off ? new Date().toISOString() : null;
    await store(list);
    return { ok: true };
  }
  if (b.action === "promo_delete") {
    // A used code stays, so its count and its orders still make sense.
    if (await countDocs(USES + code + "/")) return { error: `${code} has been used, so it can't be deleted. Switch it off instead.` };
    await store(list.filter(x => x !== p));
    return { ok: true };
  }
  return { error: "Unknown action." };
}
