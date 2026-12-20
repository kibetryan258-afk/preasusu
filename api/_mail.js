// Emails tickets and crew passes from the server, through Gmail (the noctranbo@gmail.com account).
// Needs GMAIL_APP_PASSWORD in Vercel: a 16-letter app password from Google Account > Security >
// 2-Step Verification > App passwords. GMAIL_USER (default noctranbo@gmail.com) and SITE_URL are optional.
// Without the password nothing is sent from here and the pages fall back to EmailJS in the browser.
import qrcode from "./_qrcode.js";

export const mailConfigured = () => !!String(process.env.GMAIL_APP_PASSWORD || "").replace(/\s/g, "");
const USER = () => String(process.env.GMAIL_USER || "noctranbo@gmail.com").trim();
export const SITE = () => String(process.env.SITE_URL || "https://noctra-nbo.vercel.app").replace(/\/+$/, "");

let tx = null;
async function transport() {
  if (tx) return tx;
  const nodemailer = (await import("nodemailer")).default;
  tx = nodemailer.createTransport({ service: "gmail", auth: { user: USER(), pass: String(process.env.GMAIL_APP_PASSWORD).replace(/\s/g, "") } });
  return tx;
}

const esc = v => String(v == null ? "" : v).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
// The QR code as a GIF attachment, shown in the email by its cid.
function qrAttachment(code) {
  const q = qrcode(0, "M"); q.addData(code); q.make();
  const url = q.createDataURL(10, 40);
  return { filename: code + ".gif", content: Buffer.from(url.slice(url.indexOf(",") + 1), "base64"), contentType: "image/gif", cid: "qr-" + code.toLowerCase() + "@noctra" };
}

async function send({ to, subject, text, html, attachments }) {
  if (!mailConfigured()) return { sent: false, why: "off" };
  try {
    await (await transport()).sendMail({ from: `NOCTRA <${USER()}>`, replyTo: USER(), to, subject, text, html, attachments });
    return { sent: true };
  } catch (e) {
    console.error("email failed:", e && e.code, String((e && e.message) || e).slice(0, 200));
    return { sent: false, why: "error" };
  }
}

// One order's tickets. t = [{ code, tierName }]
export function sendTickets({ to, name, ref, tickets, test, total }) {
  const link = `${SITE()}/act1/?ref=${encodeURIComponent(ref)}&email=${encodeURIComponent(to)}#mine`;
  const kinds = [...new Set(tickets.map(t => t.tierName))].map(n => `${n} x${tickets.filter(t => t.tierName === n).length}`).join(", ");
  const blocks = tickets.map(t => {
    const a = qrAttachment(t.code);
    return `<div style="margin:0 0 18px;padding:18px;border:1px solid #dddddd;border-radius:12px;text-align:center;font-family:Arial,sans-serif">
      <img src="cid:${a.cid}" width="220" height="220" alt="QR code for ticket ${esc(t.code)}" style="display:block;margin:0 auto 10px;width:220px;height:220px;border:0">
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
    ${a ? `<img src="cid:${a.cid}" width="200" height="200" alt="QR code for crew pass ${esc(code)}" style="display:block;margin:0 auto;width:200px;height:200px;border:8px solid #ffffff;border-radius:10px;background:#ffffff">` : `<div style="font-size:26px;font-weight:800;letter-spacing:6px;color:#b8955a;padding:18px 0">${esc(String(role || "Admin").toUpperCase())}</div>`}
    <div style="font-size:11px;letter-spacing:3px;color:#8f97a6;margin:10px 0 0">${esc(code)}</div></td></tr>
    <tr><td style="padding:16px 24px 22px"><div style="height:1px;background:#8a7350;margin:0 0 12px"></div>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td><div style="font-size:24px;font-weight:800;letter-spacing:1px;color:#ece6dc">ACT ONE</div>
    <div style="font-size:9px;letter-spacing:3px;color:#8f97a6;margin-top:4px">CREW${role ? " &middot; " + esc(role).toUpperCase() : ""}</div></td>
    <td align="right" style="font-size:9px;letter-spacing:3px;color:#8f97a6;line-height:1.7">NAIROBI<br>KENYA</td></tr></table></td></tr></table>
    <p style="text-align:center;font-family:Arial,sans-serif;font-size:12px;color:#666666">${noQr ? "Your name is on the door list. Wear this tag on the night." : "Show the QR code at the door. It gets you in and out all night. Don&#39;t share it."}</p>`;
  const text = `Your NOCTRA Act 1 crew pass${role ? ` (${role})` : ""}: ${code}\n\nSaturday 17 April 2027, Nairobi. ${noQr ? "Your name is on the door list." : "Show the QR code at the door; it gets you in and out all night. Don't share it."}`;
  return send({ to, subject: "Your NOCTRA Act 1 crew pass", text, html, attachments: a ? [a] : [] });
}
