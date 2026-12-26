// "Guess the lineup" on the ticket page. Logic lives in _lineup.js.
// GET            -> { on, title, text, slots } (hidden acts: no name, no photo)
// GET ?img=<id>  -> the photo of a revealed act
// POST { action: "guess", slot, name, email, guess } -> saves the guess and emails a receipt
import { json } from "./_act1.js";
import { loadLineup, publicLineup, readImage, addGuess } from "./_lineup.js";
import { take, dbConfigured } from "./_db.js";
import { mailConfigured, sendGuessReceipt } from "./_mail.js";

export async function GET(req) {
  const u = new URL(req.url);
  try {
    if (u.searchParams.has("img")) {
      const img = await readImage(String(u.searchParams.get("img")).slice(0, 20));
      if (!img) return new Response("Not found", { status: 404 });
      return new Response(Buffer.from(img.data, "base64"), { headers: { "content-type": img.type, "cache-control": "public, max-age=86400" } });
    }
    return new Response(JSON.stringify(publicLineup(await loadLineup())), { headers: { "content-type": "application/json", "cache-control": "no-store" } });
  } catch (e) {
    console.error("lineup GET failed:", e && e.code, String((e && e.message) || e).slice(0, 200));
    return json({ error: "The lineup isn't available right now." }, 503);
  }
}

export async function POST(req) {
  if (!String(req.headers.get("content-type") || "").includes("application/json")) return json({ error: "Bad request." }, 415);
  let b;
  try { b = await req.json(); } catch { return json({ error: "Bad request." }, 400); }
  try {
    if (b.action !== "guess") return json({ error: "Unknown action." }, 400);
    if (String(b.website || "")) return json({ ok: true, label: "" }); // a hidden box only bots fill in
    const ip = String(req.headers.get("x-forwarded-for") || "local").split(",")[0].trim().slice(0, 64);
    if (dbConfigured() && !(await take("guessip:" + ip, 30, 3600e3))) return json({ error: "Too many guesses from here. Try again in an hour." }, 429);
    const r = await addGuess(b);
    if (r.error) return json(r, 400);
    let emailed = false;
    // Anyone can type anyone's email here, so receipts are few: 3 a day per address and 60 a day in all, which
    // leaves the daily emails for tickets. The guess counts either way.
    if (mailConfigured() && await take("guessmail:" + r.email, 3, 864e5) && await take("guessmailday", 60, 864e5)) {
      const m = await sendGuessReceipt({ to: r.email, label: r.label, changed: r.changed }).catch(() => ({}));
      emailed = !!m.sent;
    }
    return json({ ok: true, label: r.label, changed: r.changed, emailed });
  } catch (e) {
    console.error("lineup guess failed:", e && e.code, String((e && e.message) || e).slice(0, 200));
    return json({ error: "Something went wrong. Try again in a minute." }, 500);
  }
}
