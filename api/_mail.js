// Emails tickets and crew passes from the server. Several email services can be set up in Vercel; each email
// tries them in this order and moves to the next if one fails, so a ticket still goes out when one service is down
// or over its daily limit:
//   1. Brevo   BREVO_API_KEY (brevo.com, free 300 emails a day). The sender (MAIL_FROM, default noctranbo@gmail.com)
//              must be added and confirmed under Brevo > Senders. No website domain needed.
//   2. Resend  RESEND_API_KEY + RESEND_FROM, e.g. "NOCTRA <tickets@noctra.co.ke>" (resend.com, free 100 a day).
//              Needs a domain you own, checked in Resend; without one it can only email your own address.
//   3. Gmail   GMAIL_APP_PASSWORD (+ GMAIL_USER, default noctranbo@gmail.com), about 500 a day. A 16-letter app
//              password from Google Account > Security > 2-Step Verification > App passwords.
// MAIL_ORDER can change the order, e.g. "gmail,brevo". With none set up, the pages fall back to EmailJS in the browser.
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

// One order's tickets. t = [{ code, tierName }]
export function sendTickets({ to, name, ref, tickets, test, total }) {
  const link = `${SITE()}/act1/?ref=${encodeURIComponent(ref)}&email=${encodeURIComponent(to)}#mine`;
  const kinds = [...new Set(tickets.map(t => t.tierName))].map(n => `${n} x${tickets.filter(t => t.tierName === n).length}`).join(", ");
  const blocks = tickets.map(t => {
    const a = qrAttachment(t.code);
    return `<div style="margin:0 0 18px;padding:18px;border:1px solid #dddddd;border-radius:12px;text-align:center;font-family:Arial,sans-serif">
      <img src="${qrSrc(t.code)}" width="220" height="220" alt="QR code for ticket ${esc(t.code)}" style="display:block;margin:0 auto 10px;width:220px;height:220px;border:0">
      <div style="font:700 20px monospace;letter-spacing:2px;color:#111111">${esc(t.code)}${test ? " (TEST)" : ""}</div>
      <div style="font-size:13px;color:#444444;margin-top:4px">${esc(t.tierName)}</div>
      <div style="font-size:12px;color:#666666;margin-top:6px">Show this QR code at the door. It lets one person in, once.</div></div>`;
  }).join("");
  const html = `<div style="max-width:520px;margin:0 auto;font-family:Arial,sans-serif;color:#111111">
    <h2 style="font-size:20px;letter-spacing:2px">NOCTRA · ACT 1</h2>
    <p>Hi ${esc(String(name || "").split(" ")[0])}, here ${tickets.length > 1 ? "are your tickets" : "is your ticket"} (${esc(kinds)}${total ? ", " + esc(total) : ""}).</p>
    ${blocks}
    <p><a href="${esc(link)}">Open your tickets with QR codes</a></p>
    <p style="font-size:13px;color:#555555">Saturday 17 April 2027, Nairobi. We'll email the venue and time to ticket holders first.<br>Order reference: ${esc(ref)}</p></div>`;
  const text = `Your NOCTRA Act 1 tickets (${kinds}):\n\n${tickets.map(t => `${t.code} (${t.tierName})${test ? " TEST" : ""}`).join("\n")}\n\nOpen them with their QR codes: ${link}\n\nSaturday 17 April 2027, Nairobi. Show each QR code at the door. One code lets one person in once.\nOrder reference: ${ref}`;
  return send({ to, subject: "Your NOCTRA Act 1 tickets", text, html, attachments: tickets.map(t => qrAttachment(t.code)) });
}

// A crew pass. Admin passes have no QR code: the door checks them by name.
export function sendCrew({ to, name, role, code, noQr }) {
  const a = noQr ? null : qrAttachment(code);
  const html = `<table role="presentation" cellpadding="0" cellspacing="0" width="320" align="center" style="width:320px;margin:0 auto 18px;background:#181b22;border:1px solid #2b2f39;border-radius:18px;font-family:Arial,Helvetica,sans-serif">
    <tr><td style="padding:22px 24px 0"><table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
    <td style="font-size:10px;letter-spacing:3px;color:#b9b4ab">NOCTRA&reg;</td><td align="right" style="font-size:10px;letter-spacing:3px;color:#b9b4ab">17 &middot; 04 &middot; 27</td></tr></table>
    <div style="height:1px;background:#8a7350;margin:10px 0 18px"></div></td></tr>
    <tr><td align="center" style="padding:0 24px"><div style="font-family:Georgia,'Times New Roman',serif;font-style:italic;font-size:40px;line-height:1.1;color:#efe9df">${esc(name)}</div>
    <div style="font-size:10px;letter-spacing:4px;color:#b8955a;margin:10px 0 18px">DISCIPLINE IN THE DARK</div>
    ${a ? `<img src="${qrSrc(code)}" width="200" height="200" alt="QR code for crew pass ${esc(code)}" style="display:block;margin:0 auto;width:200px;height:200px;border:8px solid #ffffff;border-radius:10px;background:#ffffff">` : `<div style="font-size:26px;font-weight:800;letter-spacing:6px;color:#b8955a;padding:18px 0">${esc(String(role || "Admin").toUpperCase())}</div>`}
    <div style="font-size:11px;letter-spacing:3px;color:#8f97a6;margin:10px 0 0">${esc(code)}</div></td></tr>
    <tr><td style="padding:16px 24px 22px"><div style="height:1px;background:#8a7350;margin:0 0 12px"></div>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td><div style="font-size:24px;font-weight:800;letter-spacing:1px;color:#ece6dc">ACT ONE</div>
    <div style="font-size:9px;letter-spacing:3px;color:#8f97a6;margin-top:4px">CREW${role ? " &middot; " + esc(role).toUpperCase() : ""}</div></td>
    <td align="right" style="font-size:9px;letter-spacing:3px;color:#8f97a6;line-height:1.7">NAIROBI<br>KENYA</td></tr></table></td></tr></table>
    <p style="text-align:center;font-family:Arial,sans-serif;font-size:12px;color:#666666">${noQr ? "Your name is on the door list. Wear this tag on the night." : "Show the QR code at the door. It gets you in and out all night. Don&#39;t share it."}</p>`;
  const text = `Your NOCTRA Act 1 crew pass${role ? ` (${role})` : ""}: ${code}\n\nSaturday 17 April 2027, Nairobi. ${noQr ? "Your name is on the door list." : "Show the QR code at the door; it gets you in and out all night. Don't share it."}`;
  return send({ to, subject: "Your NOCTRA Act 1 crew pass", text, html, attachments: a ? [a] : [] });
}
