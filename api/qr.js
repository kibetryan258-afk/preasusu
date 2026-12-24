// QR image for a ticket code, for the ticket email: GET /api/qr?c=EB-ABCD-2345 -> GIF.
// Email apps block images built inside the email, so the QR has to be a real image on the site.
// The image holds only the code; the door still decides whether it gets in (once).
import qrcode from "./_qrcode.js";

const CODE = /^[A-Z]{2}-[A-Z2-9]{4}-[A-Z2-9]{4}$/; // two letters = ticket type (EB, RG, VP, CR, or one staff added)

export function GET(req) {
  const c = String(new URL(req.url).searchParams.get("c") || "").toUpperCase().trim();
  if (!CODE.test(c)) return new Response("Not a ticket code.", { status: 400, headers: { "content-type": "text/plain" } });
  const q = qrcode(0, "M");
  q.addData(c);
  q.make();
  const url = q.createDataURL(10, 40); // 10px per square, white border
  const gif = Buffer.from(url.slice(url.indexOf(",") + 1), "base64");
  return new Response(gif, {
    headers: {
      "content-type": "image/gif",
      "content-length": String(gif.length),
      // A code's QR never changes.
      "cache-control": "public, max-age=31536000, immutable",
      "x-robots-tag": "noindex",
    },
  });
}
