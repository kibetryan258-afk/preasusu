// Runs the whole site on this computer: npm run dev, then open http://localhost:3000
// Nothing here touches the live site: the database is the file local.db, no email is sent, and payments are pretend.
import { exec } from "node:child_process";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(fileURLToPath(import.meta.url)), PORT = Number(process.env.PORT) || 3000, HOME = `http://localhost:${PORT}`;
const EMAIL = "admin@local.test", PASSWORD = "local-admin";

// Real keys set on this computer are never used.
for (const k of Object.keys(process.env)) if (/TURSO|PAYSTACK|BREVO|RESEND|GMAIL|MAIL_|SETUP_CODE/.test(k)) delete process.env[k];
process.chdir(ROOT); // so local.db is always next to this file, whatever the folder is called
process.env.TURSO_DATABASE_URL = "file:local.db";
process.env.SITE_URL = HOME;

const { addFirstAdmin } = await import("./api/_db.js");
await addFirstAdmin({ name: "Local Admin", email: EMAIL, password: PASSWORD });
const routes = {};
for (const f of fs.readdirSync(path.join(ROOT, "api"))) if (f.endsWith(".js") && !f.startsWith("_")) routes["/api/" + f.slice(0, -3)] = await import("./api/" + f);

// Stands in for Paystack: OK is "paid", Cancel is "closed the window".
const PAY = `window.PaystackPop = class { newTransaction(o) { setTimeout(() => confirm("Pretend payment of KSh " + o.amount / 100 + ". No real money. Pay?") ? o.onSuccess({ reference: o.reference, status: "success" }) : o.onCancel && o.onCancel()); } };`;
const TYPES = { html: "text/html; charset=utf-8", js: "text/javascript", mjs: "text/javascript", css: "text/css", json: "application/json", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", svg: "image/svg+xml", woff2: "font/woff2", wasm: "application/wasm", ico: "image/x-icon", mp4: "video/mp4" };
const OPEN = /^\/(index\.html$|(act1|staff|organizer|img)\/|[\w-]+\.(png|jpg|ico|svg)$)/; // the site's own files, not the code or local.db

async function answer(req, res) {
  const url = new URL(req.url, HOME), at = decodeURIComponent(url.pathname);
  if (at === "/dev-paystack.js") { res.setHeader("content-type", TYPES.js); return res.end(PAY); }
  if (at.startsWith("/api/")) {
    const run = (routes[at] || {})[req.method];
    if (!run) { res.statusCode = routes[at] ? 405 : 404; return res.end(); }
    const parts = []; for await (const c of req) parts.push(c);
    const out = await run(new Request(url, { method: req.method, headers: req.headers, body: req.method === "POST" ? Buffer.concat(parts) : undefined }));
    res.statusCode = out.status;
    // Safari doesn't keep "Secure" cookies on localhost.
    out.headers.forEach((v, k) => res.setHeader(k, k === "set-cookie" ? v.replace(/; Secure/i, "") : v));
    return res.end(Buffer.from(await out.arrayBuffer()));
  }
  let file = path.join(ROOT, at);
  if (fs.existsSync(file) && fs.statSync(file).isDirectory()) {
    if (!at.endsWith("/")) { res.writeHead(302, { location: at + "/" + url.search }); return res.end(); }
    file = path.join(file, "index.html");
  }
  if (!OPEN.test("/" + path.relative(ROOT, file).split(path.sep).join("/")) || !fs.existsSync(file)) { res.statusCode = 404; return res.end("Not found"); }
  const ext = path.extname(file).slice(1).toLowerCase();
  let body = fs.readFileSync(file);
  // The pages have the live Paystack key in them. Here it is swapped out, and Paystack itself is never loaded.
  if (ext === "html") body = body.toString().replace(/pk_live_\w+/g, "pk_test_local").replaceAll("https://js.paystack.co/v2/inline.js", "/dev-paystack.js");
  res.setHeader("content-type", TYPES[ext] || "application/octet-stream"); res.setHeader("cache-control", "no-store");
  if (ext === "html") res.setHeader("content-security-policy", "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' blob: https://cdnjs.cloudflare.com; connect-src 'self'; form-action 'self'");
  res.end(body);
}

const server = http.createServer((req, res) => answer(req, res).catch(e => { console.error(e); if (!res.headersSent) res.statusCode = 500; res.end("Error: see the terminal"); }));
server.on("error", e => { console.error(e.code === "EADDRINUSE" ? `Port ${PORT} is busy. Close the other window running the site, or change the port.` : e); process.exit(1); });
server.listen(PORT, "127.0.0.1", () => {
  if (process.env.NOCTRA_OPEN && process.platform === "win32") exec(`start "" ${HOME}`); // start-windows.bat: open the browser
  console.log(`
NOCTRA is running on this computer. Press Ctrl+C to stop.

  Home page   ${HOME}
  Tickets     ${HOME}/act1/
  Admin       ${HOME}/act1/admin/
  Organizers  ${HOME}/organizer/

  Admin login: ${EMAIL} / ${PASSWORD}

Separate from the live site: own database (local.db), pretend payments, no emails sent.
`);
});
