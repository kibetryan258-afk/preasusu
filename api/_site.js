// Main site settings that staff change on the admin page (Site tab): every piece of text on the home page,
// the countdown, which sections show, and whether Act 1 ticket sales are open. Stored at site/settings.json.
// The home page has the same words built in, so it reads right even before these load.
import { getDoc, putDoc, delDoc } from "./_db.js";

const PATH = "site/settings.json";

// Text fields: [key, starting text, longest allowed, kind]. kind "multi" keeps line breaks (one paragraph per line),
// "link" must be a path on this site (/act1/) or an https:// address.
export const TEXT_FIELDS = [
  // browser tab and search results
  ["pageTitle", "NOCTRA — Discipline in the Dark", 80],
  ["pageDescription", "NOCTRA from Nairobi. Act 1 is on Saturday 17 April 2027. Tickets from KSh {price}.", 220],
  // top of the page
  ["countdownLabel", "Counting down to Act 1", 60],
  ["headline", "Discipline in the dark.", 60],
  ["doneLabel", "Act 1 is here", 60],
  ["doneText", "Doors are open. Bring your QR code and come through.", 160],
  ["afterLabel", "That was Act 1", 60],
  ["afterText", "Thank you for coming out of the dark with us. Be first to hear about the next one.", 200],
  ["skyLine", "Nairobi", 60],
  ["heroButton", "", 80],
  ["heroButtonBold", "Get tickets", 30],
  // the next event
  ["eventKicker", "", 40],
  ["eventName", "Act 1", 40],
  ["eventDate", "Saturday 17 April 2027", 60],
  ["eventPlace", "Nairobi", 60],
  ["eventText", "One night in Nairobi. Tickets from KSh {price}.", 700, "multi"],
  ["eventNote", "Venue and time are announced to ticket holders first.", 200],
  ["eventButton", "Get tickets", 30],
  ["eventLink", "/act1/", 200, "link"],
  ["posterImage", "", 300, "link"]   /* no poster until staff upload one */,
  // the venue (who sees it is venueShow below)
  ["venueName", "", 80],
  ["venueAddress", "", 160],
  ["venueTime", "", 60],
  ["venueMap", "", 300, "link"],
  ["venueNote", "", 200],
  ["posterAlt", "Act 1 poster: one night in Nairobi, Saturday 17 April 2027.", 200],
  // the story
  ["storyKicker", "", 40],
  ["storyTitle", "Why we do this", 80],
  ["storyLead", "NOCTRA was started by teenagers in Nairobi. Our events raise awareness of sickle cell anemia and support children who can’t afford proper care.", 400],
  ["storyText", "Sickle cell anemia is an inherited blood condition. It causes pain, tiredness and serious infections, and many children in Kenya live with it.", 1400, "multi"],
  ["pillar1Title", "", 30], ["pillar1Text", "", 60],
  ["pillar2Title", "", 30], ["pillar2Text", "", 60],
  ["pillar3Title", "", 30], ["pillar3Text", "", 60],
  // newsletter
  ["joinKicker", "", 40],
  ["joinTitle", "Join the list", 80],
  ["joinText", "We’ll email you about our events and give you early access to tickets. You also get your own star at the top of this page.", 300],
  ["joinButton", "Join", 30],
  // common questions on the ticket page, one per line: "Question? Answer"
  ["faq", [
    "When do I get my ticket? Straight after you pay. It shows on this page and comes to your email, with a QR code for the door. Can't see the email? Check Spam.",
    "Can I buy for my friends? Yes, up to 5 tickets in one order. Each ticket has its own QR code, so send each friend theirs.",
    "How can I pay? With M-Pesa or by card, through Paystack.",
    "What if I lose my ticket? Open “Paid but lost your tickets?” further down this page and type the email you paid with. We'll send them again.",
    "Is there an age limit? No.",
    "Can I give my ticket to someone else? Yes. Open “Transfer a ticket to someone else” further down this page. They get a new QR code by email, and yours stops working. A ticket can be transferred 2 times.",
  ].join("\n"), 2500, "multi"],
  // footer
  ["footerTagline", "Discipline in the dark.", 120],
  ["footerNote", "Nairobi, Kenya", 60],
  ["instagramUrl", "https://www.instagram.com/noctra.nbo", 200, "link"],
];
// On/off switches: [key, starting value]
export const SWITCHES = [
  ["ticketsButton", true],   // the button under the countdown
  ["showEvent", true],       // the next event section
  ["showStory", true],       // the story section
  ["showJoin", true],        // the newsletter section
  ["ticketsClosed", false],  // closes Act 1 ticket sales on the ticket page
];

// Who can see the venue: "hidden" (nobody yet), "holders" (people with tickets: their ticket page and ticket emails),
// "everyone" (also the home page and the ticket page).
export const VENUE_SHOW = ["hidden", "holders", "everyone"];
const VENUE_KEYS = ["venueName", "venueAddress", "venueTime", "venueMap", "venueNote"];

export const SITE_DEFAULTS = {
  venueShow: "hidden",
  countdownTo: "2027-04-17T11:00:00+03:00", // when the doors open: the countdown ends here (Nairobi time)
  eventEndsAt: "",                           // optional: when the event is over (the site then says thank you)
  closedMessage: "Leave your email and we'll tell you the moment they open.",
  ...Object.fromEntries(TEXT_FIELDS.map(([k, v]) => [k, v])),
  ...Object.fromEntries(SWITCHES),
};

// Plain text only: no tags, no control characters. Multi-line fields keep single line breaks.
const plain = (s, n, multi) => {
  let v = String(s == null ? "" : s).replace(/[<>]/g, "");
  v = multi
    ? v.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0009\u000b-\u001f]/g, "").split("\n").map(l => l.replace(/\s+/g, " ").trim()).filter(Boolean).join("\n")
    : v.replace(/[\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim();
  return v.slice(0, n);
};
const okLink = v => v === "" || /^\/(?!\/)[\w\-\/.#?=&%]*$/.test(v) || /^https:\/\/[^\s"'<>]+$/.test(v);

// Built-in home page lines that were replaced with plainer ones. Saved settings hold a copy of every line, so these are
// swapped when they load; anything staff wrote themselves is kept.
const OLD_LINES = [
  ["heroButton", "Act 1 · 17 April 2027 ·"],
  ["skyLine", "Live sky over Nairobi"],
  ["eventKicker", "The next event"],
  ["storyKicker", "The reason"],
  ["joinKicker", "The list"],
  ["storyTitle", "Every night carries a reason."],
  ["storyLead", "NOCTRA is teen-founded in Nairobi, built on purpose and vision. Everything we do raises awareness for sickle cell anemia and supports children who can’t afford proper care."],
  ["joinTitle", "Be first to the next event."],
  ["joinText", "Quiet emails. Early access to tickets. No noise. Join, and a star in the sky above the countdown becomes yours."],
  ["joinButton", "Claim your star"],
  ["footerTagline", "Discipline in the dark. Timeless · Elevated."],
  ["footerNote", "Made for the night."],
  ["storyText", "Sickle cell anemia is an inherited blood condition. It causes pain, tiredness and serious infections, and many children in Kenya live with it.\nNOCTRA is about impact. We bring people together through our events, using creativity, community and style to make a real difference."],
  ["pillar1Title", "Teen-founded"],
  ["pillar1Text", "Built on purpose and vision"],
  ["pillar2Title", "Sickle cell"],
  ["pillar2Text", "Awareness at every event"],
  ["pillar3Title", "Nairobi"],
  ["pillar3Text", "Made for the night"],
];
const OLD_PRICE_LINES = [
  ["pageDescription", "NOCTRA from Nairobi. Act 1 is on Saturday 17 April 2027: Early Bird tickets from KSh 1,000."],
  ["eventText", "One night in Nairobi. Early Bird tickets are KSh 1,000 while they last."],
  ["posterAlt", "Act 1 poster: one night in Nairobi, Saturday 17 April 2027. Early Bird tickets KSh 1,000."],
];

// {price} in any text becomes the cheapest ticket on sale. With no price to show (sold out, or it couldn't be
// read) the sentence it sits in is left out, so the page never shows a wrong price or a bare {price}.
export function fillPrice(text, price) {
  if (typeof text !== "string" || !text.includes("{price}")) return text;
  if (price > 0) return text.replaceAll("{price}", Number(price).toLocaleString("en-US"));
  return text.split("\n").map(l => l.split(/(?<=[.!?])\s+/).filter(x => !x.includes("{price}")).join(" ")).filter(Boolean).join("\n");
}
// The cheapest single ticket on sale now, else the cheapest still to come; null when everything is sold out.
export function fromPrice(tiers) {
  const left = tiers.filter(t => (!t.custom || t.on) && t.left !== 0 && !(t.people > 1));
  const pick = left.filter(t => t.open).length ? left.filter(t => t.open) : left.filter(t => t.waiting);
  return pick.length ? Math.min(...pick.map(t => t.price)) : null;
}

export async function loadSite() {
  let s = null;
  try { s = await getDoc(PATH); } catch (e) { console.error("site settings read failed:", e && e.code, String((e && e.message) || e).slice(0, 200)); }
  const out = { ...SITE_DEFAULTS, ...(s || {}) };
  delete out.shopOpen;   // the shop was removed
  if (out.posterImage === "/api/site?poster=mxx7tlu7") out.posterImage = "";   // this poster was taken off the home page (30 Dec 2026); a new upload shows again
  // Old wording from before the home page was about Act 1: move it to the Act 1 lines unless staff changed it
  if (out.countdownLabel === "Counting down to April") out.countdownLabel = SITE_DEFAULTS.countdownLabel;
  if (out.doneLabel === "April is here") out.doneLabel = SITE_DEFAULTS.doneLabel;
  // Doors open at 11 AM: the countdown used to end at midnight starting 17 April
  if (out.countdownTo === "2027-04-16T21:00:00.000Z" || out.countdownTo === "2027-04-17T00:00:00+03:00") out.countdownTo = SITE_DEFAULTS.countdownTo;
  // The old built-in closed message said "check back soon"; the ticket page now asks for an email instead.
  if (out.closedMessage === "Ticket sales are closed right now. Check back soon.") out.closedMessage = SITE_DEFAULTS.closedMessage;
  // The refund question was taken off the ticket page
  if (typeof out.faq === "string") out.faq = out.faq.split("\n").filter(l => l !== "Can I get a refund? No, but you can give your ticket to a friend. They just need the QR code.").join("\n");
  // The built-in lines used to have the Early Bird price typed in, which went wrong when the price changed: they use {price} now.
  for (const [k, old] of [...OLD_LINES, ...OLD_PRICE_LINES]) if (out[k] === old) out[k] = SITE_DEFAULTS[k];
  return out;
}

// Checks what staff sent and saves it. Returns { error } or { site }.
export async function saveSite(b, by) {
  const cur = await loadSite(), next = { ...cur };
  if (b.countdownTo !== undefined) {
    const t = Date.parse(b.countdownTo);
    if (!Number.isFinite(t)) return { error: "The countdown date isn't a valid date." };
    next.countdownTo = new Date(t).toISOString();
  }
  if (b.eventEndsAt !== undefined) {
    if (!b.eventEndsAt) next.eventEndsAt = "";
    else {
      const e = Date.parse(b.eventEndsAt);
      if (!Number.isFinite(e)) return { error: "The “event ends at” time isn't a valid date." };
      if (e <= Date.parse(next.countdownTo)) return { error: "The event has to end after the doors open (after the countdown ends)." };
      next.eventEndsAt = new Date(e).toISOString();
    }
  }
  if (b.closedMessage !== undefined) next.closedMessage = plain(b.closedMessage, 200);
  for (const [k, , n, kind] of TEXT_FIELDS) {
    if (b[k] === undefined) continue;
    const v = plain(b[k], n, kind === "multi");
    if (kind === "link" && !okLink(v)) return { error: "Links must start with / (a page on this site) or https://." };
    next[k] = v;
  }
  if (!next.headline || next.headline.length < 2) return { error: "The headline needs at least 2 letters." };
  if (!next.eventName) return { error: "The event needs a name." };
  for (const [k] of SWITCHES) if (b[k] !== undefined) next[k] = !!b[k];
  // When sales closed, so people who were already paying still get their tickets (see salesClosed).
  next.ticketsClosedAt = !next.ticketsClosed ? "" : cur.ticketsClosed ? closedSince(cur) : new Date().toISOString();
  if (b.venueShow !== undefined) {
    if (!VENUE_SHOW.includes(b.venueShow)) return { error: "Choose who can see the venue." };
    next.venueShow = b.venueShow;
  }
  if (next.venueShow !== "hidden" && !next.venueName) return { error: "Type the venue name first, or choose “Nobody yet” for who can see it." };
  next.updatedAt = new Date().toISOString();
  next.updatedBy = by || "";
  await putDoc(PATH, next, true);
  return { site: next };
}

const closedSince = s => s.ticketsClosedAt || s.updatedAt || "";
// Whether ticket sales were closed at a moment (ms). Until slack ms after closing it still counts as open.
export const salesClosed = (s, at, slack) => !!s.ticketsClosed && !(at < Date.parse(closedSince(s)) + slack);

// The venue for someone who may see it ("holders": people with tickets, "everyone": anyone), or null.
export function venueOf(s, who) {
  const show = s.venueShow || "hidden";
  if (show === "hidden" || !s.venueName || (who === "everyone" && show !== "everyone")) return null;
  return Object.fromEntries(VENUE_KEYS.map(k => [k.slice(5).toLowerCase(), s[k] || ""]));   // { name, address, time, map, note }
}

// What the public pages may see: everything except who saved it and when, and the venue only once it is for everyone.
export const publicSite = (s, price = null) => {
  const out = { countdownTo: s.countdownTo, eventEndsAt: s.eventEndsAt || "", closedMessage: s.closedMessage, venue: venueOf(s, "everyone") };
  for (const [k] of TEXT_FIELDS) if (!VENUE_KEYS.includes(k)) out[k] = fillPrice(s[k], price);
  for (const [k] of SWITCHES) out[k] = s[k];
  return out;
};

// The poster picture staff upload on the Site tab. Kept in the database (site/poster.json) and served by
// /api/site?poster=<version>, so a new upload gets a new address and nobody sees the old one from a cache.
const POSTER = "site/poster.json";
export const DEFAULT_POSTER = "/act1-poster.jpg";
export async function savePoster(dataUrl, by) {
  if (dataUrl === "") {   // back to the poster that ships with the site
    await delDoc(POSTER).catch(() => {});
    return saveSite({ posterImage: DEFAULT_POSTER }, by);
  }
  const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl || ""));
  if (!m) return { error: "That isn't a JPEG, PNG or WebP picture." };
  if (m[2].length > 2500000) return { error: "That picture is too big. Try a smaller one." };
  await putDoc(POSTER, { type: m[1], data: m[2] }, true);
  return saveSite({ posterImage: "/api/site?poster=" + Date.now().toString(36) }, by);
}
export const readPoster = () => getDoc(POSTER);
