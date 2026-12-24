// GET /api/site -> the main site's settings for the public pages (all home page text, countdown, tickets open).
// ?poster=… gives the uploaded poster picture. Staff change them on the admin page (Site tab), through /api/act1-admin.
import { loadSite, publicSite, readPoster, fromPrice, SITE_DEFAULTS } from "./_site.js";
import { stats } from "./_act1.js";
import { dbConfigured } from "./_db.js";

export async function GET(req) {
  // ?poster=<version>: the poster picture staff uploaded on the Site tab
  if (req && new URL(req.url).searchParams.has("poster")) {
    const img = dbConfigured() ? await readPoster().catch(() => null) : null;
    if (!img) return new Response("Not found", { status: 404 });
    return new Response(Buffer.from(img.data, "base64"), { headers: { "content-type": img.type, "cache-control": "public, max-age=31536000, immutable" } });
  }
  const s = dbConfigured() ? await loadSite() : SITE_DEFAULTS;
  const price = dbConfigured() ? await stats().then(x => fromPrice(x.tiers)).catch(() => null) : null;
  return new Response(JSON.stringify(publicSite(s, price)), {
    headers: { "content-type": "application/json", "cache-control": "public, max-age=0, s-maxage=30, stale-while-revalidate=300" },
  });
}
