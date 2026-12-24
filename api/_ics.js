// The event as a calendar file (/api/tickets?ics=1), from the settings on the admin Site tab.
// Anyone can open it, so the address goes in only once the venue is shown to everyone.
import { venueOf } from "./_site.js";

const stamp = ms => new Date(ms).toISOString().replace(/[-:]|\.\d{3}/g, "");
const esc = s => String(s || "").replace(/[\\;,]/g, "\\$&").replace(/\r?\n/g, "\\n");
// calendar lines may be at most 75 bytes: the rest goes on lines that start with a space
function fold(line) {
  const out = []; let cur = "";
  for (const ch of line) { if (Buffer.byteLength(cur + ch) > 73) { out.push(cur); cur = " "; } cur += ch; }
  return out.concat(cur).join("\r\n");
}
export function eventIcs(s, site, now = Date.now()) {
  const start = Date.parse(s.countdownTo); if (!Number.isFinite(start)) return null;
  const end = Date.parse(s.eventEndsAt), v = venueOf(s, "everyone"), name = "NOCTRA " + (s.eventName || "");
  return ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//NOCTRA//Tickets//EN", "METHOD:PUBLISH", "BEGIN:VEVENT",
    "UID:event-" + stamp(start).slice(0, 8) + "@noctra", "DTSTAMP:" + stamp(now), "DTSTART:" + stamp(start), ...(end > start ? ["DTEND:" + stamp(end)] : []),
    "SUMMARY:" + esc(name.trim()), "LOCATION:" + esc(v ? [v.name, v.address].filter(Boolean).join(", ") : s.eventPlace || "Nairobi"),
    "DESCRIPTION:" + esc("Bring your ticket QR code. Your tickets: " + site + "/act1/#mine"), "URL:" + site + "/act1/#mine",
    "BEGIN:VALARM", "ACTION:DISPLAY", "TRIGGER:-P1D", "DESCRIPTION:" + esc(name.trim() + " is tomorrow. Have your QR code ready."), "END:VALARM",
    "END:VEVENT", "END:VCALENDAR"].map(fold).join("\r\n") + "\r\n";
}
