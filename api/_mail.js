// Emails tickets and crew passes from the server. Several email services can be set up in Vercel; each email
// tries them in this order and moves to the next if one fails, so a ticket still goes out when one service is down
// or over its daily limit:
//   1. Brevo   BREVO_API_KEY (brevo.com, free 300 emails a day). The sender (MAIL_FROM, default noctranbo@gmail.com)
//              must be added and confirmed under Brevo > Senders. No website domain needed.
//   2. Resend  RESEND_API_KEY + RESEND_FROM, e.g. "NOCTRA <tickets@noctra.co.ke>" (resend.com, free 100 a day).
//              Needs a domain you own, checked in Resend; without one it can only email your own address.
//   3. Gmail   GMAIL_APP_PASSWORD (+ GMAIL_USER, default noctranbo@gmail.com), about 500 a day. A 16-letter app
//              password from Google Account > Security > 2-Step Verification > App passwords.
// MAIL_ORDER can change the order, e.g. "gmail,brevo". With none set up, nothing is emailed: buyers see their tickets on the page.
import qrcode from "./_qrcode.js";

const env = k => String(process.env[k] || "").trim();
const GMAIL_USER = () => env("GMAIL_USER") || "noctranbo@gmail.com";
const FROM_ADDR = () => env("MAIL_FROM") || GMAIL_USER();
export const SITE = () => String(process.env.SITE_URL || "https://noctra-nbo.vercel.app").replace(/\/+$/, "");

const PROVIDERS = {
  brevo: { on: () => !!env("BREVO_API_KEY"), send: sendBrevo, label: "Brevo" },
  resend: { on: () => !!(env("RESEND_API_KEY") && env("RESEND_FROM")), send: sendResend, label: "Resend" },
  gmail: { on: () => !!env("GMAIL_APP_PASSWORD").replace(/\s/g, ""), send: sendGmail, label: "Gmail" },
};
const order = () => (env("MAIL_ORDER") || "brevo,resend,gmail").toLowerCase().split(/[\s,]+/).filter(k => PROVIDERS[k]);
// The services that are set up, in the order they are tried. Shown on the admin page.
export const mailProviders = () => order().filter(k => PROVIDERS[k].on()).map(k => PROVIDERS[k].label);
export const mailConfigured = () => mailProviders().length > 0;

const esc = v => String(v == null ? "" : v).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
// The QR code as a GIF file. Gmail shows it inside the email by its cid; the web services show the same picture
// from /api/qr on the site (they handle inline pictures badly) and attach the file as a back-up.
function qrAttachment(code) {
  const q = qrcode(0, "M"); q.addData(code); q.make();
  const url = q.createDataURL(10, 40);
  return { filename: code + ".gif", content: Buffer.from(url.slice(url.indexOf(",") + 1), "base64"), contentType: "image/gif", cid: "qr-" + code.toLowerCase() + "@noctra", code };
}
const CID = "\u0000QR:";   // placeholder in the html, swapped for cid: or a web address per service
const fillQr = (html, web) => html.replace(new RegExp(CID + "([^\u0000]+)\u0000", "g"), (m, code) => web ? `${SITE()}/api/qr?c=${encodeURIComponent(code)}` : "cid:qr-" + code.toLowerCase() + "@noctra");
const qrSrc = code => CID + code + "\u0000";

async function timed(url, opts, ms = 10000) {
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), ms);
  try { return await fetch(url, { ...opts, signal: ctl.signal }); } finally { clearTimeout(t); }
}
async function sendBrevo(m) {
  const r = await timed("https://api.brevo.com/v3/smtp/email", {
    method: "POST", headers: { "api-key": env("BREVO_API_KEY"), "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ sender: { name: "NOCTRA", email: FROM_ADDR() }, replyTo: { email: FROM_ADDR() }, to: [{ email: m.to }], subject: m.subject,
      htmlContent: fillQr(m.html, true), textContent: m.text, attachment: m.attachments.length ? m.attachments.map(a => ({ name: a.filename, content: a.content.toString("base64") })) : undefined }),
  });
  const body = await r.text().catch(() => "");
  if (!r.ok) throw new Error("Brevo " + r.status + " " + body.slice(0, 220));
  try { return JSON.parse(body).messageId || ""; } catch { return ""; }
}
async function sendResend(m) {
  const r = await timed("https://api.resend.com/emails", {
    method: "POST", headers: { authorization: "Bearer " + env("RESEND_API_KEY"), "content-type": "application/json" },
    body: JSON.stringify({ from: env("RESEND_FROM"), reply_to: FROM_ADDR(), to: [m.to], subject: m.subject, html: fillQr(m.html, true), text: m.text,
      attachments: m.attachments.map(a => ({ filename: a.filename, content: a.content.toString("base64") })) }),
  });
  const body = await r.text().catch(() => "");
  if (!r.ok) throw new Error("Resend " + r.status + " " + body.slice(0, 220));
  try { return JSON.parse(body).id || ""; } catch { return ""; }
}
let tx = null;
async function sendGmail(m) {
  if (!tx) {
    const nodemailer = (await import("nodemailer")).default;
    tx = nodemailer.createTransport({ service: "gmail", auth: { user: GMAIL_USER(), pass: env("GMAIL_APP_PASSWORD").replace(/\s/g, "") } });
  }
  const info = await tx.sendMail({ from: `NOCTRA <${GMAIL_USER()}>`, replyTo: GMAIL_USER(), to: m.to, subject: m.subject, text: m.text, html: fillQr(m.html, false),
    attachments: m.attachments.map(({ filename, content, contentType, cid }) => ({ filename, content, contentType, cid })) });
  return (info && info.messageId) || "";
}

// Tries each service in turn. Returns { sent, via, id } or { sent: false, errors: ["Brevo: why", ...] }.
// Every try is logged (address hidden), so a missing email can be traced in Vercel's logs.
const hide = a => String(a || "").replace(/^(.).*@/, "$1***@");
async function send(m) {
  const list = order().filter(k => PROVIDERS[k].on());
  if (!list.length) return { sent: false, why: "off", errors: ["No email service is set up in Vercel."] };
  const errors = [];
  for (const k of list) {
    try {
      const id = await PROVIDERS[k].send({ attachments: [], ...m });
      console.log("email sent via " + k + " to " + hide(m.to) + (id ? " id " + id : ""));
      return { sent: true, via: PROVIDERS[k].label, id: id || "" };
    } catch (e) {
      const why = String((e && e.message) || e).slice(0, 240);
      console.error("email via " + k + " failed:", e && e.code, why);
      errors.push(PROVIDERS[k].label + ": " + (e && e.name === "AbortError" ? "no answer in 10 seconds" : why.replace(/^(Brevo|Resend) /, "")));
    }
  }
  return { sent: false, why: "error", errors };
}

// A short test email, to check the set-up from the admin page.
export function sendTest(to) {
  const html = `<div style="font-family:Arial,sans-serif;color:#111111"><h2 style="letter-spacing:2px">NOCTRA</h2><p>This is a test email from the ticket site. If you can read this, ticket emails work.</p><p style="font-size:12px;color:#666666">Sent ${new Date().toUTCString()}</p></div>`;
  return send({ to, subject: "NOCTRA test email", text: "This is a test email from the NOCTRA ticket site. If you can read this, ticket emails work.", html });
}

// One order's tickets, one pass-style card per ticket. t = [{ code, tierName }]
// ev = { name, date, place, instagram } from the admin Site tab; the defaults are used when it can't be read.
const shortDate = d => {
  const t = new Date(String(d || "").replace(/^[A-Za-z]+,?\s+/, ""));
  return isNaN(t) ? "" : [t.getDate(), t.getMonth() + 1, t.getFullYear() % 100].map(n => String(n).padStart(2, "0")).join(" &middot; ");
};
// lucky = n when this is the free ticket for the nth paying customer.
export function sendTickets({ to, name, ref, tickets, test, total, ev = {}, lucky = 0, from = "", movesLeft = 0 }) {
  const E = { name: ev.name || "Act 1", date: ev.date || "Saturday 17 April 2027", place: ev.place || "Nairobi", instagram: ev.instagram || "https://www.instagram.com/noctra.nbo" };
  const link = `${SITE()}/act1/?ref=${encodeURIComponent(ref)}&email=${encodeURIComponent(to)}#mine`;
  const first = String(name || "").trim().split(/\s+/)[0] || "there";
  const n = tickets.length, kinds = [...new Set(tickets.map(t => t.tierName))].map(k => `${k} x${tickets.filter(t => t.tierName === k).length}`).join(", ");
  const red = "#E5484D", line = "#3a3f4b", ink = "#E7E2D9", dim = "#8C95A6", card = "#1D2028", page = "#14161C";
  const sd = shortDate(E.date);
  const V = ev.venue && ev.venue.name ? ev.venue : null, vMap = V && /^https:\/\//.test(V.map) ? V.map : "";
  const venueBox = V ? `<tr><td style="padding:0 0 16px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td style="padding:18px 20px;border:1px solid ${red};border-radius:14px;font-size:13px;line-height:1.7;color:#c9c4bb">
      <div style="font-size:10px;letter-spacing:3px;color:${red};margin-bottom:6px">THE VENUE</div>
      <div style="font-family:'Arial Black',Arial,Helvetica,sans-serif;font-weight:900;font-size:18px;color:${ink};text-transform:uppercase">${esc(V.name)}</div>
      ${V.address ? `<div>${esc(V.address)}</div>` : ""}${V.time ? `<div style="color:${ink};font-weight:700">${esc(V.time)}</div>` : ""}${V.note ? `<div style="color:${dim}">${esc(V.note)}</div>` : ""}
      ${vMap ? `<div style="margin-top:8px"><a href="${esc(vMap)}" style="color:${red};font-weight:700;text-decoration:none">Open in Maps &rarr;</a></div>` : ""}</td></tr></table></td></tr>` : "";
  const cell = (label, value, align = "left") => `<td align="${align}" valign="top" style="font-family:Arial,Helvetica,sans-serif;padding:0 4px"><div style="font-size:9px;letter-spacing:2px;color:${dim}">${label}</div><div style="font-size:13px;font-weight:700;color:${ink};margin-top:4px">${value}</div></td>`;
  const cards = tickets.map((t, i) => `
  <table role="presentation" cellpadding="0" cellspacing="0" width="340" align="center" bgcolor="${card}" style="width:340px;max-width:100%;margin:0 auto 22px;background:${card};border:1px solid #3a3f4b;border-radius:18px">
    <tr><td style="padding:20px 22px 0;font-family:Arial,Helvetica,sans-serif">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
        <td style="font-size:10px;letter-spacing:3px;color:#b9b4ab"><span style="color:#E5484D">&#10022;</span> NOCTRA&reg;</td>
        <td align="right" style="font-size:10px;letter-spacing:3px;color:#b9b4ab">${sd || esc(E.place).toUpperCase()}</td></tr></table>
      <div style="height:1px;line-height:1px;background:${line};margin:10px 0 16px">&nbsp;</div></td></tr>
    <tr><td align="center" style="padding:0 22px">
      <div style="font-family:'Arial Black',Arial,Helvetica,sans-serif;font-weight:900;text-transform:uppercase;letter-spacing:.5px;font-size:30px;line-height:1.1;color:${ink}">${esc(E.name)}</div>
      <div style="font-family:Arial,Helvetica,sans-serif;font-size:10px;letter-spacing:4px;color:${red};margin:10px 0 16px">ADMIT ONE &middot; ${esc(t.tierName).toUpperCase()}${test ? " &middot; TEST" : ""}</div>
      <table role="presentation" cellpadding="0" cellspacing="0" align="center" bgcolor="#ffffff" style="background:#ffffff;border-radius:12px"><tr><td style="padding:10px">
        <img src="${qrSrc(t.code)}" width="200" height="200" alt="QR code for ticket ${esc(t.code)}" style="display:block;width:200px;height:200px;border:0"></td></tr></table>
      <div style="font-family:'Courier New',Courier,monospace;font-size:20px;font-weight:700;letter-spacing:3px;color:${ink};margin:14px 0 2px">${esc(t.code)}</div>
      <div style="font-family:Arial,Helvetica,sans-serif;font-size:11px;color:${dim}">Ticket ${i + 1} of ${n}</div></td></tr>
    <tr><td style="padding:18px 0 0"><div style="border-top:2px dashed #2f3440;height:0;line-height:0;font-size:0">&nbsp;</div></td></tr>
    <tr><td style="padding:14px 18px 20px">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
        ${cell("DATE", esc(E.date.replace(/^[A-Za-z]+,?\s+/, "")))}${cell("PLACE", esc(E.place))}${cell("NAME", esc(String(name || "").slice(0, 24)) || "&mdash;", "right")}
      </tr></table></td></tr>
  </table>`).join("");
  const html = `<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="dark light"><meta name="supported-color-schemes" content="dark light"></head>
<body style="margin:0;padding:0;background:${page}">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:${page}">Your ${n > 1 ? n + " tickets" : "ticket"} for NOCTRA ${esc(E.name)}, ${esc(E.date)}. Show the QR code at the door.</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="${page}" style="background:${page}"><tr><td align="center" style="padding:28px 12px">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;font-family:Arial,Helvetica,sans-serif;color:${ink}">
    <tr><td align="center" style="padding:0 0 6px;font-size:12px;letter-spacing:6px;color:${red}">&#10022; NOCTRA</td></tr>
    <tr><td align="center" style="padding:0 0 22px;font-size:10px;letter-spacing:3px;color:${dim}">DISCIPLINE IN THE DARK</td></tr>
    ${lucky ? `<tr><td align="center" style="padding:0 8px 14px"><span style="display:inline-block;border:1px solid ${red};border-radius:999px;padding:6px 14px;font-size:10px;font-weight:700;letter-spacing:3px;color:${red}">&#10022; LUCKY CUSTOMER NO. ${Number(lucky).toLocaleString("en-KE")}</span></td></tr>` : ""}
    <tr><td align="center" style="padding:0 8px 6px;font-family:'Arial Black',Arial,Helvetica,sans-serif;font-weight:900;text-transform:uppercase;letter-spacing:.5px;font-size:26px;color:${ink}">${lucky ? `This one&rsquo;s on us, ${esc(first)}.` : `You&rsquo;re in, ${esc(first)}.`}</td></tr>
    ${lucky ? `<tr><td align="center" style="padding:0 8px 14px;font-size:14px;line-height:1.6;color:#c9c4bb">You&rsquo;re our customer no. ${Number(lucky).toLocaleString("en-KE")}, so you get a free ticket. Bring a friend.</td></tr>` : ""}
    ${from ? `<tr><td align="center" style="padding:0 8px 8px;font-size:14px;line-height:1.6;color:#c9c4bb">${esc(from)} transferred their ticket to you. It&rsquo;s yours now, and the old code no longer works. ${movesLeft ? `You can transfer it ${movesLeft === 1 ? "once" : movesLeft + " times"} more.` : "It can&rsquo;t be transferred again."}</td></tr>` : ""}
    <tr><td align="center" style="padding:0 8px 24px;font-size:14px;line-height:1.6;color:#c9c4bb">Here ${n > 1 ? `are your ${n} tickets` : "is your ticket"} for ${esc(E.name)}: ${esc(kinds)}${total ? " &middot; " + esc(total).replace(/ /g, "&nbsp;") : ""}.${test ? "<br><b style=\"color:#ff8f92\">Test order. These codes won&rsquo;t work at the door.</b>" : ""}</td></tr>
    <tr><td>${cards}</td></tr>
    <tr><td align="center" style="padding:4px 0 26px">
      <table role="presentation" cellpadding="0" cellspacing="0"><tr><td bgcolor="${red}" style="border-radius:12px;background:${red}">
        <a href="${esc(link)}" style="display:inline-block;padding:13px 26px;font-size:14px;font-weight:700;letter-spacing:2px;text-transform:uppercase;color:#ffffff;text-decoration:none;border-radius:12px">Open my tickets</a></td></tr></table>
      <div style="font-size:11px;color:${dim};margin-top:8px">If the QR codes don&rsquo;t show above, this link always has them.</div></td></tr>
    ${venueBox}
    <tr><td style="padding:18px 20px;border:1px solid #3a3f4b;border-radius:14px;font-size:13px;line-height:1.7;color:#c9c4bb">
      <div style="font-size:10px;letter-spacing:3px;color:${red};margin-bottom:6px">AT THE DOOR</div>
      &bull; Each QR code lets one person in, once. Bring one per guest.<br>
      &bull; Show it on your phone with the screen bright, or take a screenshot now in case there&rsquo;s no signal.<br>
      &bull; Don&rsquo;t post your QR codes. Whoever scans first gets in.${V ? "" : `<br>
      &bull; We&rsquo;ll email the venue and time to ticket holders first.`}</td></tr>
    <tr><td align="center" style="padding:24px 10px 0;font-size:11px;line-height:1.7;color:${dim}">
      Order ${esc(ref)} &middot; Questions? Just reply to this email.<br>
      <a href="${esc(E.instagram)}" style="color:${red};text-decoration:none">Instagram</a> &middot; <a href="${esc(SITE())}" style="color:${red};text-decoration:none">${esc(SITE().replace(/^https?:\/\//, ""))}</a></td></tr>
  </table></td></tr></table></body></html>`;
  const text = `${lucky ? `You're our customer no. ${lucky}, so this ticket is free. Bring a friend.\n\n` : ""}${from ? `${from} transferred their ticket to you. The old code no longer works. ${movesLeft ? `You can transfer it ${movesLeft === 1 ? "once" : movesLeft + " times"} more.` : "It can't be transferred again."}\n\n` : ""}You're in, ${first}.\n\nYour NOCTRA ${E.name} tickets (${kinds}${total ? ", " + total : ""}):\n\n${tickets.map((t, i) => `${i + 1}. ${t.code} (${t.tierName})${test ? " TEST" : ""}`).join("\n")}\n\nOpen them with their QR codes: ${link}\n\n${E.date}, ${E.place}.\n${V ? `Venue: ${[V.name, V.address, V.time, V.note].filter(Boolean).join(", ")}.${vMap ? " Map: " + vMap : ""}\n` : ""}Each QR code lets one person in, once. Don't post your codes.${V ? "" : " We'll email the venue and time to ticket holders first."}\n\nOrder reference: ${ref}. Questions? Reply to this email.`;
  return send({ to, subject: lucky ? `✦ You're customer no. ${lucky}: a free NOCTRA ${E.name} ticket` : `Your NOCTRA ${E.name} ${n > 1 ? "tickets" : "ticket"}`, text, html, attachments: tickets.map(t => qrAttachment(t.code)) });
}

// A crew pass. Admin passes (noQr) show the NOCTRA logo, the name and the Act One details: the door checks them by name.
export function sendCrew({ to, name, role, code, noQr }) {
  const a = noQr ? null : qrAttachment(code);
  const html = noQr ? `<table role="presentation" cellpadding="0" cellspacing="0" width="320" align="center" style="width:320px;margin:0 auto 18px;background:#1D2028;border:1px solid #3a3f4b;border-radius:18px;font-family:Arial,Helvetica,sans-serif">
    <tr><td align="center" style="padding:36px 24px 34px"><img src="${SITE()}/icon-256.png" width="170" height="170" alt="" style="display:block;margin:0 auto;width:170px;height:170px;border:2px solid #E5484D;border-radius:50%">
    <div style="font-size:20px;font-weight:800;letter-spacing:7px;color:#E7E2D9;margin:20px 0 34px;padding-left:7px">NOCTRA</div>
    <div style="font-family:'Arial Black',Arial,Helvetica,sans-serif;font-weight:900;text-transform:uppercase;letter-spacing:.5px;font-size:28px;line-height:1.1;color:#E7E2D9">${esc(name)}</div></td></tr>
    <tr><td style="padding:0 24px 22px"><div style="height:2px;background:#E5484D;margin:0 0 12px"></div>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td><div style="font-size:24px;font-weight:800;letter-spacing:1px;color:#ece6dc">ACT ONE</div>
    <div style="font-size:11px;letter-spacing:2px;color:#E5484D;font-weight:700;margin-top:4px">17 APRIL 2027</div></td>
    <td align="right" style="font-size:9px;letter-spacing:3px;color:#8C95A6;line-height:1.7">NAIROBI<br>KENYA</td></tr></table>
    <div style="text-align:center;font-size:12px;font-weight:700;letter-spacing:3px;color:#E7E2D9;margin-top:20px;padding-left:3px">NOCTRA MANAGEMENT</div></td></tr></table>
    <p style="text-align:center;font-family:Arial,sans-serif;font-size:12px;color:#666666">Your name is on the door list. Wear this tag on the night.</p>` : `<table role="presentation" cellpadding="0" cellspacing="0" width="320" align="center" style="width:320px;margin:0 auto 18px;background:#1D2028;border:1px solid #3a3f4b;border-radius:18px;font-family:Arial,Helvetica,sans-serif">
    <tr><td style="padding:22px 24px 0"><table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
    <td style="font-size:10px;letter-spacing:3px;color:#b9b4ab"><span style="color:#E5484D">&#10022;</span> NOCTRA&reg;</td><td align="right" style="font-size:10px;letter-spacing:3px;color:#b9b4ab">17 &middot; 04 &middot; 27</td></tr></table>
    <div style="height:2px;background:#E5484D;margin:10px 0 18px"></div></td></tr>
    <tr><td align="center" style="padding:0 24px"><div style="font-family:'Arial Black',Arial,Helvetica,sans-serif;font-weight:900;text-transform:uppercase;letter-spacing:.5px;font-size:26px;line-height:1.1;color:#E7E2D9">${esc(name)}</div>
    <div style="font-size:10px;letter-spacing:4px;color:#E5484D;margin:10px 0 18px">DISCIPLINE IN THE DARK</div>
    <img src="${qrSrc(code)}" width="200" height="200" alt="QR code for crew pass ${esc(code)}" style="display:block;margin:0 auto;width:200px;height:200px;border:8px solid #ffffff;border-radius:10px;background:#ffffff">
    <div style="font-size:11px;letter-spacing:3px;color:#8C95A6;margin:10px 0 0">${esc(code)}</div></td></tr>
    <tr><td style="padding:16px 24px 22px"><div style="height:1px;background:#3a3f4b;margin:0 0 12px"></div>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td><div style="font-size:24px;font-weight:800;letter-spacing:1px;color:#ece6dc">ACT ONE</div>
    <div style="font-size:9px;letter-spacing:3px;color:#8C95A6;margin-top:4px">CREW${role ? " &middot; " + esc(role).toUpperCase() : ""}</div></td>
    <td align="right" style="font-size:9px;letter-spacing:3px;color:#8C95A6;line-height:1.7">NAIROBI<br>KENYA</td></tr></table></td></tr></table>
    <p style="text-align:center;font-family:Arial,sans-serif;font-size:12px;color:#666666">Show the QR code at the door. It gets you in and out all night. Don&#39;t share it.</p>`;
  const text = noQr ? `NOCTRA Act One\n${name}\nNOCTRA Management\n\nSaturday 17 April 2027, Nairobi. Your name is on the door list. Wear your tag on the night.`
    : `Your NOCTRA Act 1 crew pass${role ? ` (${role})` : ""}: ${code}\n\nSaturday 17 April 2027, Nairobi. Show the QR code at the door; it gets you in and out all night. Don't share it.`;
  return send({ to, subject: "Your NOCTRA Act 1 crew pass", text, html, attachments: a ? [a] : [] });
}

// The 6-digit code that lets someone pass their ticket on. Goes to the person who holds it now.
export function sendTransferCode({ to, name, pin, toName, toEmail, code, tierName }) {
  const red = "#E5484D", ink = "#E7E2D9", dim = "#8C95A6", page = "#14161C", card = "#1D2028", first = String(name || "").trim().split(/\s+/)[0] || "there";
  const html = `<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="dark light"></head>
<body style="margin:0;padding:0;background:${page}">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="${page}" style="background:${page}"><tr><td align="center" style="padding:28px 12px">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="${card}" style="max-width:460px;background:${card};border:1px solid #3a3f4b;border-radius:18px;font-family:Arial,Helvetica,sans-serif;color:${ink}">
    <tr><td style="padding:26px 26px 0;font-size:11px;letter-spacing:5px;color:${red}">&#10022; NOCTRA</td></tr>
    <tr><td style="padding:14px 26px 0;font-family:'Arial Black',Arial,Helvetica,sans-serif;font-weight:900;text-transform:uppercase;letter-spacing:.5px;font-size:24px;line-height:1.2">Transfer your ticket</td></tr>
    <tr><td style="padding:12px 26px 0;font-size:14px;line-height:1.6;color:#c9c4bb">Hi ${esc(first)}, type this code on the ticket page to give your ${esc(tierName)} ticket (${esc(code)}) to <b style="color:${ink}">${esc(toName)}</b>, ${esc(toEmail)}.</td></tr>
    <tr><td align="center" style="padding:22px 26px 0;font-family:'Courier New',Courier,monospace;font-size:36px;font-weight:700;letter-spacing:10px;color:${ink}">${esc(pin)}</td></tr>
    <tr><td style="padding:20px 26px 26px;font-size:12px;line-height:1.6;color:${dim}">It works for 15 minutes. Once you use it, your own QR code stops working.<br><b style="color:#ff8f92">Didn&rsquo;t ask for this? Don&rsquo;t share the code with anyone.</b> Ignore this email and your ticket stays yours.</td></tr>
  </table></td></tr></table></body></html>`;
  const text = `Hi ${first},\n\nYour code to give your ${tierName} ticket (${code}) to ${toName}, ${toEmail}: ${pin}\n\nType it on the ticket page. It works for 15 minutes. Once you use it, your own QR code stops working.\n\nDidn't ask for this? Don't share the code with anyone. Ignore this email and your ticket stays yours.`;
  return send({ to, subject: `${pin} is your NOCTRA ticket transfer code`, text, html });
}

// A staff link: "invite" (a new login picks its password) or "reset" (forgot password).
export function sendStaffLink({ to, name, link, kind, by, org }) {
  const invite = kind === "invite", first = String(name || "").trim().split(/\s+/)[0] || "there";
  const red = "#E5484D", ink = "#E7E2D9", dim = "#8C95A6", page = "#14161C", card = "#1D2028";
  const title = invite ? "You&rsquo;re on the NOCTRA crew" : "Reset your password";
  const lead = invite
    ? `${by ? esc(by) + " added you" : "You&rsquo;ve been added"} as NOCTRA staff. Pick a password to finish setting up your login.`
    : "Someone asked to reset the password for your NOCTRA " + (org ? "organizer" : "staff") + " login. Pick a new one below.";
  const button = invite ? "Set my password" : "Pick a new password";
  const life = invite ? "This link works for 7 days, once." : "This link works for 1 hour, once. If you didn&rsquo;t ask for it, ignore this email: your password stays the same.";
  const html = `<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="dark light"></head>
<body style="margin:0;padding:0;background:${page}">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="${page}" style="background:${page}"><tr><td align="center" style="padding:28px 12px">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="${card}" style="max-width:460px;background:${card};border:1px solid #3a3f4b;border-radius:18px;font-family:Arial,Helvetica,sans-serif;color:${ink}">
    <tr><td style="padding:26px 26px 0;font-size:11px;letter-spacing:5px;color:${red}">&#10022; NOCTRA &middot; ${org ? "ORGANIZER" : "STAFF"}</td></tr>
    <tr><td style="padding:14px 26px 0;font-family:'Arial Black',Arial,Helvetica,sans-serif;font-weight:900;text-transform:uppercase;letter-spacing:.5px;font-size:26px;line-height:1.2">${title}</td></tr>
    <tr><td style="padding:12px 26px 0;font-size:14px;line-height:1.6;color:#c9c4bb">Hi ${esc(first)}, ${lead}</td></tr>
    <tr><td style="padding:22px 26px 0"><table role="presentation" cellpadding="0" cellspacing="0"><tr><td bgcolor="${red}" style="border-radius:12px;background:${red}">
      <a href="${esc(link)}" style="display:inline-block;padding:13px 26px;font-size:14px;font-weight:700;letter-spacing:2px;text-transform:uppercase;color:#ffffff;text-decoration:none;border-radius:12px">${button}</a></td></tr></table></td></tr>
    <tr><td style="padding:16px 26px 0;font-size:12px;line-height:1.6;color:${dim}">${life}</td></tr>
    <tr><td style="padding:14px 26px 0;font-size:12px;line-height:1.6;color:${dim}">You log in with this email address: <b style="color:${ink}">${esc(to)}</b></td></tr>
    <tr><td style="padding:14px 26px 26px;font-size:11px;line-height:1.6;color:${dim};word-break:break-all">Button not working? Copy this into your browser:<br>${esc(link)}</td></tr>
  </table></td></tr></table></body></html>`;
  const text = `Hi ${first},\n\n${invite ? (by ? by + " added you" : "You've been added") + " as NOCTRA staff. Pick a password to finish setting up your login" : `Someone asked to reset the password for your NOCTRA ${org ? "organizer" : "staff"} login. Pick a new one`} here:\n\n${link}\n\n${invite ? "This link works for 7 days, once." : "This link works for 1 hour, once. If you didn't ask for it, ignore this email."}\nYou log in with: ${to}`;
  return send({ to, subject: invite ? "Set up your NOCTRA staff login" : `Reset your NOCTRA ${org ? "organizer" : "staff"} password`, text, html });
}

// The organizer's welcome email: the admin's message, how to log in, their ticket link and the event's details.
// fresh = they haven't picked a password yet, so "link" is a one-time link. ev = { name, date, place, prices: [{ name, price }] }.
export function sendOrganizerWelcome({ to, name, message, link, fresh, sale, ev = {} }) {
  const red = "#E5484D", ink = "#E7E2D9", dim = "#8C95A6", body = "#c9c4bb", page = "#14161C", card = "#1D2028", line = "#3a3f4b";
  const event = ev.name || "Act 1", where = [ev.date, ev.place].filter(Boolean).join(" · "), home = `${SITE()}/organizer/`;
  const prices = (ev.prices || []).map(p => [p.name, "KSh " + Number(p.price).toLocaleString("en-KE")]);
  const label = t => `<div style="font-size:11px;letter-spacing:3px;color:${red};margin-bottom:8px">${t}</div>`;
  const html = `<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="dark"><meta name="supported-color-schemes" content="dark"></head><body style="margin:0;padding:0;background:${page}">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="${page}" style="background:${page}"><tr><td align="center" style="padding:28px 12px">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="${card}" style="max-width:480px;background:${card};border:1px solid ${line};border-radius:18px;font-family:Arial,Helvetica,sans-serif;color:${ink}">
    <tr><td style="padding:26px 26px 0;font-size:11px;letter-spacing:4px;color:${red}">&#10022; NOCTRA &middot; ORGANIZER</td></tr>
    <tr><td style="padding:14px 26px 0;font-family:'Arial Black',Arial,Helvetica,sans-serif;font-weight:900;text-transform:uppercase;letter-spacing:.5px;font-size:26px;line-height:1.2">Welcome, ${esc(name)}</td></tr>
    <tr><td style="padding:12px 26px 0;font-size:15px;line-height:1.6;color:${body}">${esc(message).replace(/\n/g, "<br>")}</td></tr>
    <tr><td style="padding:22px 26px 0"><table role="presentation" cellpadding="0" cellspacing="0"><tr><td bgcolor="${red}" style="border-radius:12px;background:${red}">
      <a href="${esc(link)}" style="display:inline-block;padding:13px 26px;font-size:14px;font-weight:700;letter-spacing:2px;text-transform:uppercase;color:#ffffff;text-decoration:none;border-radius:12px">${fresh ? "Set my password" : "Log in"}</a></td></tr></table></td></tr>
    <tr><td style="padding:14px 26px 0;font-size:12px;line-height:1.6;color:${dim}">${fresh ? "This button works for 7 days, once. After that, log" : "Log"} in at <a href="${esc(home)}" style="color:${ink}">${esc(home.replace(/^https?:\/\//, ""))}</a> with <b style="color:${ink}">${esc(to)}</b>.</td></tr>
    <tr><td style="padding:24px 26px 0">${label("YOUR TICKET LINK")}<a href="${esc(sale)}" style="font-size:15px;color:${ink};word-break:break-all">${esc(sale)}</a>
      <div style="font-size:13px;line-height:1.6;color:${dim};margin-top:8px">Share this one with buyers. Tickets bought through it count as yours. Buyers pay NOCTRA and get their tickets by email.</div></td></tr>
    <tr><td style="padding:24px 26px 0">${label("THE EVENT")}<div style="font-size:15px;line-height:1.6;color:${ink}"><b>NOCTRA ${esc(event)}</b>${where ? `<br><span style="color:${body}">${esc(where)}</span>` : ""}</div>
      ${prices.length ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-top:10px">${prices.map(([n, p]) => `<tr><td style="padding:8px 0;border-top:1px solid ${line};font-size:14px;color:${body}">${esc(n)}</td><td align="right" style="padding:8px 0;border-top:1px solid ${line};font-size:14px;font-weight:700;color:${ink}">${p}</td></tr>`).join("")}</table><div style="font-size:12px;color:${dim};margin-top:6px">On sale when this email was sent. The ticket page always has the latest prices.</div>` : ""}</td></tr>
    <tr><td style="padding:20px 26px 26px;font-size:11px;line-height:1.6;color:${dim};word-break:break-all">Button not working? Copy this into your browser:<br>${esc(link)}</td></tr>
  </table></td></tr></table></body></html>`;
  const text = `Welcome, ${name}\n\n${message}\n\n${fresh ? "Set your password (works for 7 days, once)" : "Log in"}: ${link}\nYou log in at ${home} with: ${to}\n\nYour ticket link: ${sale}\nShare this one with buyers. Tickets bought through it count as yours. Buyers pay NOCTRA and get their tickets by email.\n\nNOCTRA ${event}${where ? "\n" + where : ""}${prices.length ? "\n" + prices.map(p => p.join(": ")).join("\n") : ""}`;
  return send({ to, subject: `Welcome to NOCTRA ${event}: your organizer login`, text, html });
}

// Tells the people who can approve that someone asked to join.
export function sendJoinRequest({ to, name, email, note }) {
  const red = "#E5484D", ink = "#E7E2D9", dim = "#8C95A6", page = "#14161C", card = "#1D2028", link = `${SITE()}/act1/admin/#staff`;
  const html = `<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="margin:0;padding:0;background:${page}">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="${page}" style="background:${page}"><tr><td align="center" style="padding:28px 12px">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="${card}" style="max-width:460px;background:${card};border:1px solid #3a3f4b;border-radius:18px;font-family:Arial,Helvetica,sans-serif;color:${ink}">
    <tr><td style="padding:26px 26px 0;font-size:11px;letter-spacing:5px;color:${red}">&#10022; NOCTRA &middot; STAFF</td></tr>
    <tr><td style="padding:14px 26px 0;font-family:'Arial Black',Arial,Helvetica,sans-serif;font-weight:900;text-transform:uppercase;letter-spacing:.5px;font-size:24px;line-height:1.2">${esc(name)} asked to join the crew</td></tr>
    <tr><td style="padding:12px 26px 0;font-size:14px;line-height:1.6;color:#c9c4bb">Email: <b style="color:${ink}">${esc(email)}</b>${note ? `<br>What they said: &ldquo;${esc(note)}&rdquo;` : ""}</td></tr>
    <tr><td style="padding:12px 26px 0;font-size:13px;line-height:1.6;color:${dim}">They can&rsquo;t log in until someone approves them. Only approve people you know. We email about this once an hour at most, so others may be waiting too.</td></tr>
    <tr><td style="padding:20px 26px 26px"><table role="presentation" cellpadding="0" cellspacing="0"><tr><td bgcolor="${red}" style="border-radius:12px;background:${red}">
      <a href="${esc(link)}" style="display:inline-block;padding:13px 26px;font-size:14px;font-weight:700;letter-spacing:2px;text-transform:uppercase;color:#ffffff;text-decoration:none;border-radius:12px">Approve or decline</a></td></tr></table></td></tr>
  </table></td></tr></table></body></html>`;
  const text = `${name} (${email}) asked to join the NOCTRA crew.${note ? `\nWhat they said: "${note}"` : ""}\n\nThey can't log in until someone approves them. We email about this once an hour at most, so others may be waiting too. Approve or decline in Admin, Staff tab: ${link}`;
  return send({ to, subject: `${name} asked to join the NOCTRA crew`, text, html });
}

// "We got your guess" for the lineup game. Same look as the guess box on the ticket page. The name and the guess are
// left out on purpose: anyone can type any email there, so nothing they wrote may go to that person in our name.
export function sendGuessReceipt({ to, label, changed }) {
  const red = "#E5484D", ink = "#E7E2D9", dim = "#8C95A6", body = "#c9c4bb", page = "#14161C", card = "#1D2028", line = "#3a3f4b", edge = "#5b3338";
  const link = `${SITE()}/act1/#lineup`, buy = `${SITE()}/act1/#buy`;
  const heavy = "font-family:'Arial Black',Arial,Helvetica,sans-serif;font-weight:900;text-transform:uppercase";
  const L = esc(label);
  const step = (n, t) => `<tr><td valign="top" width="44" style="padding:12px 0;border-top:1px solid ${line};${heavy};font-size:20px;color:${red}">${n}</td><td style="padding:13px 0 12px;border-top:1px solid ${line};font-size:14px;line-height:1.5;color:${body}">${t}</td></tr>`;
  const html = `<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="dark"><meta name="supported-color-schemes" content="dark"></head><body style="margin:0;padding:0;background:${page}">
<div style="display:none;max-height:0;overflow:hidden">Your guess for ${L} is in. If you're right, you could walk into Act 1 free.</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="${page}" style="background:${page}"><tr><td align="center" style="padding:28px 12px">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="${card}" style="max-width:480px;background:${card};border:1px solid ${edge};border-radius:18px;font-family:Arial,Helvetica,sans-serif;color:${ink};overflow:hidden">
    <tr><td bgcolor="#20232d" style="background:#20232d;background-image:radial-gradient(70% 90% at 90% 0%, rgba(229,72,77,.32), transparent 70%);padding:24px 26px 20px;border-bottom:1px solid ${line};border-radius:18px 18px 0 0">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
        <td style="font-size:11px;letter-spacing:3px;color:${red}">&#10022; NOCTRA &middot; WHO&rsquo;S IN THE DARK</td>
        <td align="right" style="font-size:14px;color:${red}">&#10022;</td></tr></table>
      <table role="presentation" cellpadding="0" cellspacing="0" style="margin-top:18px"><tr><td style="border:1px solid ${red};border-radius:99px;background:${page};padding:4px 11px;font-size:10px;font-weight:700;letter-spacing:3px;color:${ink}"><span style="color:${red}">&#10022;</span> ${changed ? "NEW GUESS IN" : "YOUR GUESS IS IN"}</td></tr></table>
      <div style="${heavy};font-size:26px;line-height:1.1;letter-spacing:.5px;margin-top:14px;color:${ink}">${changed ? "Changed it" : "Locked in"}</div>
      <table role="presentation" cellpadding="0" cellspacing="0" style="margin-top:14px"><tr><td width="34" height="2" bgcolor="${red}" style="background:${red};font-size:0;line-height:0">&nbsp;</td></tr></table>
    </td></tr>
    <tr><td style="padding:22px 26px 0">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="${page}" style="background:${page};background-image:radial-gradient(80% 70% at 50% 0%, rgba(229,72,77,.22), transparent 70%);border:1px solid ${red};border-radius:16px"><tr><td align="center" style="padding:22px 18px">
        <div style="font-size:10px;letter-spacing:3px;color:${dim}">${esc(String(label).toUpperCase())} &middot; STILL IN THE DARK</div>
        <div style="${heavy};font-size:44px;line-height:1;color:${red};margin-top:12px">?</div>
      </td></tr></table>
    </td></tr>
    <tr><td style="padding:24px 26px 0">
      <div style="font-size:11px;letter-spacing:4px;color:${red};margin-bottom:10px">&#10022; WHAT HAPPENS NEXT</div>
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
        ${step("01", `When ${L} steps out of the dark, we draw from the right guesses.`)}
        ${step("02", `One winner walks into Act 1 free. The ticket comes to this email.`)}
        ${step("03", `Changed your mind? Guess again before the reveal. Your latest guess is the one that counts.`)}
      </table>
    </td></tr>
    <tr><td style="padding:22px 26px 0"><table role="presentation" cellpadding="0" cellspacing="0"><tr><td bgcolor="${red}" style="border-radius:12px;background:${red}">
      <a href="${esc(link)}" style="display:inline-block;padding:13px 24px;font-size:14px;font-weight:700;letter-spacing:2px;text-transform:uppercase;color:#ffffff;text-decoration:none;border-radius:12px">&#10022; See the shadows</a></td></tr></table>
      <div style="font-size:13px;color:${dim};margin-top:12px">Don&rsquo;t want to wait for luck? <a href="${esc(buy)}" style="color:${ink}">Get your ticket</a></div></td></tr>
    <tr><td align="center" style="padding:26px 26px 24px">
      <div style="font-size:14px;color:${red}">&#10022;</div>
      <div style="font-size:11px;letter-spacing:3px;color:${ink};margin-top:8px"><b>NOCTRA&reg;</b> &middot; ACT 1 &middot; SAT 17 APRIL 2027 &middot; NAIROBI</div>
      <div style="font-size:11px;color:${dim};margin-top:8px">Discipline in the dark. Winners are also announced on our Instagram.</div>
      <div style="font-size:11px;color:${dim};margin-top:8px">Didn&rsquo;t guess? Someone typed your email by mistake. You can ignore this.</div></td></tr>
  </table></td></tr></table></body></html>`;
  const text = `${changed ? "Changed it" : "Locked in"}. Your guess for ${label} is in.\n\nWhat happens next\n01 When ${label} steps out of the dark, we draw from the right guesses.\n02 One winner walks into Act 1 free. The ticket comes to this email.\n03 Changed your mind? Guess again before the reveal. Your latest guess is the one that counts.\n\nSee the shadows: ${link}\nGet your ticket: ${buy}\n\nNOCTRA. Act 1, Sat 17 April 2027, Nairobi. Discipline in the dark.\n\nDidn't guess? Someone typed your email by mistake. You can ignore this.`;
  return send({ to, subject: `Locked in: your NOCTRA guess for ${label}`, text, html });
}

// "Tickets are open": to the people who asked on the ticket page while sales were closed.
export function sendOpenNotice({ to, ev = {}, news = false }) {
  const red = "#E5484D", ink = "#E7E2D9", dim = "#8C95A6", body = "#c9c4bb", page = "#14161C", card = "#1D2028", line = "#3a3f4b";
  const name = ev.name || "Act 1", when = ev.date || "", buy = `${SITE()}/act1/#buy`;
  const heavy = "font-family:'Arial Black',Arial,Helvetica,sans-serif;font-weight:900;text-transform:uppercase";
  const html = `<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="dark"><meta name="supported-color-schemes" content="dark"></head><body style="margin:0;padding:0;background:${page}">
<div style="display:none;max-height:0;overflow:hidden">Tickets for ${esc(name)} are on sale now.</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="${page}" style="background:${page}"><tr><td align="center" style="padding:28px 12px">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="${card}" style="max-width:480px;background:${card};border:1px solid ${line};border-radius:18px;font-family:Arial,Helvetica,sans-serif;color:${ink}">
    <tr><td bgcolor="#20232d" style="background:#20232d;background-image:radial-gradient(70% 90% at 90% 0%, rgba(229,72,77,.32), transparent 70%);padding:26px 26px 22px;border-bottom:1px solid ${line};border-radius:18px 18px 0 0">
      <div style="font-size:11px;letter-spacing:4px;color:${red}">&#10022; NOCTRA &middot; ${esc(name.toUpperCase())}</div>
      <div style="${heavy};font-size:30px;line-height:1.05;letter-spacing:.5px;margin-top:16px;color:${ink}">Tickets are open</div>
      <table role="presentation" cellpadding="0" cellspacing="0" style="margin-top:14px"><tr><td width="34" height="2" bgcolor="${red}" style="background:${red};font-size:0;line-height:0">&nbsp;</td></tr></table>
    </td></tr>
    <tr><td style="padding:20px 26px 0;font-size:15px;line-height:1.6;color:${body}">${news ? `You&rsquo;re on the NOCTRA list, so you hear first: tickets for <b style="color:${ink}">${esc(name)}</b>${when ? ` (${esc(when)})` : ""} are on sale now.` : `You asked us to tell you when tickets for <b style="color:${ink}">${esc(name)}</b>${when ? ` (${esc(when)})` : ""} go on sale. They&rsquo;re on sale now.`} Early Bird goes first, so don&rsquo;t wait too long.</td></tr>
    <tr><td style="padding:22px 26px 6px"><table role="presentation" cellpadding="0" cellspacing="0"><tr><td bgcolor="${red}" style="border-radius:12px;background:${red}">
      <a href="${esc(buy)}" style="display:inline-block;padding:14px 28px;font-size:14px;font-weight:700;letter-spacing:2px;text-transform:uppercase;color:#ffffff;text-decoration:none;border-radius:12px">Get tickets</a></td></tr></table></td></tr>
    <tr><td style="padding:14px 26px 26px;font-size:12px;line-height:1.6;color:${dim}">${news ? "You got this because you joined the NOCTRA list on our home page. One email when tickets open, nothing more." : "You got this once because you asked on the NOCTRA ticket page. We won&rsquo;t email you again about it."}</td></tr>
  </table></td></tr></table></body></html>`;
  const text = `Tickets are open.\n\n${news ? `You're on the NOCTRA list, so you hear first: tickets for ${name}${when ? ` (${when})` : ""} are on sale now.` : `You asked us to tell you when tickets for ${name}${when ? ` (${when})` : ""} go on sale. They're on sale now.`} Early Bird goes first.\n\nGet tickets: ${buy}\n\n${news ? "You got this because you joined the NOCTRA list on our home page." : "You got this once because you asked on the NOCTRA ticket page."}`;
  return send({ to, subject: `Tickets for ${name} are open`, text, html });
}
