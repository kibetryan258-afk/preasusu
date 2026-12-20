// The ticket part of the back-up email (EmailJS, sent from the browser when the server can't email).
// Same pass-style cards as the server email in api/_mail.js. EmailJS wraps this in its own template,
// so it is one self-contained dark block. Event name, date and place come from /api/site.
(function () {
  const esc = v => String(v == null ? "" : v).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const noDay = d => String(d || "").replace(/^[A-Za-z]+,?\s+/, "");
  const shortDate = d => {
    const t = new Date(noDay(d));
    return isNaN(t) ? "" : [t.getDate(), t.getMonth() + 1, t.getFullYear() % 100].map(n => String(n).padStart(2, "0")).join(" &middot; ");
  };
  let site = null;
  async function event() {
    if (!site) {
      try { const r = await fetch("/api/site", { cache: "no-store" }); site = r.ok ? await r.json() : {}; } catch { site = {}; }
      site = site.site || site;
    }
    return { name: site.eventName || "Act 1", date: site.eventDate || "Saturday 17 April 2027", place: site.eventPlace || "Nairobi", instagram: site.instagramUrl || "https://www.instagram.com/noctra.nbo" };
  }

  // tickets = [{ code, tierName }]. Returns { html, text, subject, event }.
  window.ticketMail = async function ({ tickets, name, ref, email, test, total }) {
    const E = await event(), O = location.origin, n = tickets.length;
    const link = O + "/act1/?ref=" + encodeURIComponent(ref) + "&email=" + encodeURIComponent(email) + "#mine";
    const first = String(name || "").trim().split(/\s+/)[0] || "there";
    const kinds = [...new Set(tickets.map(t => t.tierName))].map(k => k + " x" + tickets.filter(t => t.tierName === k).length).join(", ");
    const red = "#E5484D", line = "#3a3f4b", ink = "#E7E2D9", dim = "#8C95A6", card = "#1D2028", page = "#14161C";
    const sd = shortDate(E.date);
    const cell = (label, value, align) => '<td align="' + (align || "left") + '" valign="top" style="font-family:Arial,Helvetica,sans-serif;padding:0 4px"><div style="font-size:9px;letter-spacing:2px;color:' + dim + '">' + label + '</div><div style="font-size:13px;font-weight:700;color:' + ink + ';margin-top:4px">' + value + '</div></td>';
    const cards = tickets.map((t, i) =>
      '<table role="presentation" cellpadding="0" cellspacing="0" width="340" align="center" bgcolor="' + card + '" style="width:340px;max-width:100%;margin:0 auto 22px;background:' + card + ';border:1px solid #3a3f4b;border-radius:18px">' +
      '<tr><td style="padding:20px 22px 0;font-family:Arial,Helvetica,sans-serif"><table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>' +
      '<td style="font-size:10px;letter-spacing:3px;color:#b9b4ab">NOCTRA&reg;</td><td align="right" style="font-size:10px;letter-spacing:3px;color:#b9b4ab">' + (sd || esc(E.place).toUpperCase()) + '</td></tr></table>' +
      '<div style="height:1px;line-height:1px;background:' + line + ';margin:10px 0 16px">&nbsp;</div></td></tr>' +
      '<tr><td align="center" style="padding:0 22px">' +
      '<div style="font-family:\'Arial Black\',Arial,Helvetica,sans-serif;font-weight:900;text-transform:uppercase;letter-spacing:.5px;font-size:30px;line-height:1.1;color:' + ink + '">' + esc(E.name) + '</div>' +
      '<div style="font-family:Arial,Helvetica,sans-serif;font-size:10px;letter-spacing:4px;color:' + red + ';margin:10px 0 16px">ADMIT ONE &middot; ' + esc(t.tierName).toUpperCase() + (test ? " &middot; TEST" : "") + '</div>' +
      '<table role="presentation" cellpadding="0" cellspacing="0" align="center" bgcolor="#ffffff" style="background:#ffffff;border-radius:12px"><tr><td style="padding:10px">' +
      '<img src="' + O + '/api/qr?c=' + encodeURIComponent(t.code) + '" width="200" height="200" alt="QR code for ticket ' + esc(t.code) + '" style="display:block;width:200px;height:200px;border:0"></td></tr></table>' +
      '<div style="font-family:\'Courier New\',Courier,monospace;font-size:20px;font-weight:700;letter-spacing:3px;color:' + ink + ';margin:14px 0 2px">' + esc(t.code) + '</div>' +
      '<div style="font-family:Arial,Helvetica,sans-serif;font-size:11px;color:' + dim + '">Ticket ' + (i + 1) + ' of ' + n + '</div></td></tr>' +
      '<tr><td style="padding:18px 0 0"><div style="border-top:2px dashed #2f3440;height:0;line-height:0;font-size:0">&nbsp;</div></td></tr>' +
      '<tr><td style="padding:14px 18px 20px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>' +
      cell("DATE", esc(noDay(E.date))) + cell("PLACE", esc(E.place)) + cell("NAME", esc(String(name || "").slice(0, 24)) || "&mdash;", "right") +
      '</tr></table></td></tr></table>').join("");
    const html =
      '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="' + page + '" style="background:' + page + ';border-radius:16px"><tr><td align="center" style="padding:28px 12px">' +
      '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;font-family:Arial,Helvetica,sans-serif;color:' + ink + '">' +
      '<tr><td align="center" style="padding:0 0 6px;font-size:12px;letter-spacing:6px;color:' + red + '">&#10022; NOCTRA</td></tr>' +
      '<tr><td align="center" style="padding:0 0 22px;font-size:10px;letter-spacing:3px;color:' + dim + '">DISCIPLINE IN THE DARK</td></tr>' +
      '<tr><td align="center" style="padding:0 8px 6px;font-family:\'Arial Black\',Arial,Helvetica,sans-serif;font-weight:900;text-transform:uppercase;letter-spacing:.5px;font-size:26px;color:' + ink + '">You&rsquo;re in, ' + esc(first) + '.</td></tr>' +
      '<tr><td align="center" style="padding:0 8px 24px;font-size:14px;line-height:1.6;color:#c9c4bb">Here ' + (n > 1 ? "are your " + n + " tickets" : "is your ticket") + ' for ' + esc(E.name) + ': ' + esc(kinds) + (total ? " &middot; " + esc(total).replace(/ /g, "&nbsp;") : "") + '.' +
      (test ? '<br><b style="color:#ff8f92">Test order. These codes won&rsquo;t work at the door.</b>' : "") + '</td></tr>' +
      '<tr><td>' + cards + '</td></tr>' +
      '<tr><td align="center" style="padding:4px 0 26px"><table role="presentation" cellpadding="0" cellspacing="0"><tr><td bgcolor="' + red + '" style="border-radius:12px;background:' + red + '">' +
      '<a href="' + esc(link) + '" style="display:inline-block;padding:13px 26px;font-size:14px;font-weight:700;letter-spacing:2px;text-transform:uppercase;color:#ffffff;text-decoration:none;border-radius:12px">Open my tickets</a></td></tr></table>' +
      '<div style="font-size:11px;color:' + dim + ';margin-top:8px">If the QR codes don&rsquo;t show above, this link always has them.</div></td></tr>' +
      '<tr><td style="padding:18px 20px;border:1px solid #3a3f4b;border-radius:14px;font-size:13px;line-height:1.7;color:#c9c4bb">' +
      '<div style="font-size:10px;letter-spacing:3px;color:' + red + ';margin-bottom:6px">AT THE DOOR</div>' +
      '&bull; Each QR code lets one person in, once. Bring one per guest.<br>' +
      '&bull; Show it on your phone with the screen bright, or take a screenshot now in case there&rsquo;s no signal.<br>' +
      '&bull; Don&rsquo;t post your QR codes. Whoever scans first gets in.<br>' +
      '&bull; We&rsquo;ll email the venue and time to ticket holders first.</td></tr>' +
      '<tr><td align="center" style="padding:24px 10px 0;font-size:11px;line-height:1.7;color:' + dim + '">Order ' + esc(ref) + ' &middot; Questions? Just reply to this email.<br>' +
      '<a href="' + esc(E.instagram) + '" style="color:' + red + ';text-decoration:none">Instagram</a> &middot; <a href="' + esc(O) + '" style="color:' + red + ';text-decoration:none">' + esc(O.replace(/^https?:\/\//, "")) + '</a></td></tr>' +
      '</table></td></tr></table>';
    const text = "You're in, " + first + ".\n\nYour NOCTRA " + E.name + " tickets (" + kinds + (total ? ", " + total : "") + "):\n\n" +
      tickets.map((t, i) => (i + 1) + ". " + t.code + " (" + t.tierName + ")" + (test ? " TEST" : "")).join("\n") +
      "\n\nOpen them with their QR codes: " + link + "\n\n" + E.date + ", " + E.place + ".\nEach QR code lets one person in, once. Don't post your codes. We'll email the venue and time to ticket holders first.\n\nOrder reference: " + ref + ".";
    return { html, text, subject: "Your NOCTRA " + E.name + " " + (n > 1 ? "tickets" : "ticket"), event: E };
  };
})();
