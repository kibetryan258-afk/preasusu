// GET /api/site -> the main site's settings for the public pages (all home page text, countdown, tickets open).
// Staff change them on the admin page (Site tab), through /api/act1-admin.
import { loadSite, publicSite, SITE_DEFAULTS } from "./_site.js";
import { dbConfigured } from "./_db.js";

export async function GET() {
  const s = dbConfigured() ? await loadSite() : SITE_DEFAULTS;
  return new Response(JSON.stringify(publicSite(s)), {
    headers: { "content-type": "application/json", "cache-control": "public, max-age=0, s-maxage=30, stale-while-revalidate=300" },
  });
}
