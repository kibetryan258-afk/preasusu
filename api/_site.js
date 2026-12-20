// Main site settings that staff change on the admin page (Site tab): the countdown on the home page,
// whether Act 1 ticket sales are open, and whether the shop is showing. Stored at site/settings.json.
import { getDoc, putDoc } from "./_db.js";

const PATH = "site/settings.json";
export const SITE_DEFAULTS = {
  countdownTo: "2027-04-01T00:00:00+03:00", // home page countdown end (Nairobi time)
  countdownLabel: "Counting down to April",  // small red line above the headline
  headline: "Discipline in the dark.",
  doneLabel: "April is here",                // replaces the label when the countdown ends
  ticketsButton: true,                       // "Act 1 · Get tickets" button under the countdown
  ticketsClosed: false,                      // closes Act 1 ticket sales on the ticket page
  closedMessage: "Ticket sales are closed right now. Check back soon.",
  shopOpen: false,                           // shows the drop, showcase, shop and bag on the home page
};

const plain = (s, n) => String(s == null ? "" : s).replace(/[\u0000-\u001f<>]/g, "").replace(/\s+/g, " ").trim().slice(0, n);

export async function loadSite() {
  let s = null;
  try { s = await getDoc(PATH); } catch (e) { console.error("site settings read failed:", e && e.code, String((e && e.message) || e).slice(0, 200)); }
  return { ...SITE_DEFAULTS, ...(s || {}) };
}

// Checks what staff sent and saves it. Returns { error } or { site }.
export async function saveSite(b, by) {
  const cur = await loadSite(), next = { ...cur };
  if (b.countdownTo !== undefined) {
    const t = Date.parse(b.countdownTo);
    if (!Number.isFinite(t)) return { error: "The countdown date isn't a valid date." };
    next.countdownTo = new Date(t).toISOString();
  }
  for (const [k, n, min] of [["countdownLabel", 60, 0], ["headline", 60, 2], ["doneLabel", 60, 0], ["closedMessage", 200, 0]]) {
    if (b[k] === undefined) continue;
    const v = plain(b[k], n);
    if (v.length < min) return { error: "The headline needs at least 2 letters." };
    next[k] = v;
  }
  for (const k of ["ticketsButton", "ticketsClosed", "shopOpen"]) if (b[k] !== undefined) next[k] = !!b[k];
  next.updatedAt = new Date().toISOString();
  next.updatedBy = by || "";
  await putDoc(PATH, next, true);
  return { site: next };
}

// What the public pages may see.
export const publicSite = s => ({
  countdownTo: s.countdownTo, countdownLabel: s.countdownLabel, headline: s.headline, doneLabel: s.doneLabel,
  ticketsButton: s.ticketsButton, ticketsClosed: s.ticketsClosed, closedMessage: s.closedMessage, shopOpen: s.shopOpen,
});
