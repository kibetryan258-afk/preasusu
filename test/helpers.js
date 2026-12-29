// Shared set-up for the tests. Everything runs on this machine:
//   - the database is a throwaway SQLite file in the temp folder (the same libSQL client the site uses)
//   - fetch is replaced, so Paystack and the email service are fakes and any other address fails the test
//   - the clock is fixed, so sale dates and the event date don't change the results
// Import this file before anything from ../api.
import { mock } from "node:test";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "noctra-test-"));
process.on("exit", () => fs.rmSync(dir, { recursive: true, force: true }));

// Real settings from the shell are never used, whatever is set there.
for (const k of ["NOCTRA_TURSO_DATABASE_URL", "NOCTRA_TURSO_AUTH_TOKEN", "TURSO_AUTH_TOKEN", "RESEND_API_KEY", "RESEND_FROM", "GMAIL_APP_PASSWORD", "GMAIL_USER", "MAIL_FROM", "MAIL_ORDER", "SITE_URL"]) delete process.env[k];
process.env.TURSO_DATABASE_URL = "file:" + path.join(dir, "test.db");
export const LIVE_KEY = "sk_live_madeUpForTests";

const { sql, addStaff, newSession, COOKIE, getDoc, putDoc, listDocs } = await import("../api/_db.js");
export { getDoc, putDoc };
export const codesIn = async prefix => (await listDocs(prefix)).map(d => d.pathname.split("/").pop().replace(".json", ""));

export const START = Date.parse("2027-01-15T12:00:00+03:00"); // Early Bird is on sale
export const MINUTE = 60e3;
// Emails "sent" ({ to, subject, text }) and what the fake Paystack says about each reference.
export const emails = [], payments = new Map(), charges = []; // charges: M-Pesa prompts the site asked Paystack to send

const reply = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
globalThis.fetch = async (url, opts = {}) => {
  url = String(url);
  if (url === "https://api.brevo.com/v3/smtp/email") {
    const m = JSON.parse(opts.body);
    emails.push({ to: m.to[0].email, subject: m.subject, text: m.textContent, html: m.htmlContent });
    return reply({ messageId: "test-" + emails.length }, 201);
  }
  const verify = /^https:\/\/api\.paystack\.co\/transaction\/verify\/(.+)$/.exec(url);
  if (verify) {
    const data = payments.get(decodeURIComponent(verify[1]));
    return data ? reply({ status: true, message: "Verification successful", data }) : reply({ status: false, message: "Transaction reference not found." }, 404);
  }
  if (url === "https://api.paystack.co/charge") {
    charges.push(JSON.parse(opts.body));
    return reply({ status: true, message: "Charge attempted", data: { status: "pay_offline" } });
  }
  throw new Error("Tests must not call " + url);
};

// Before each test: empty database, no emails, the clock back at START, a live-style payment key.
export async function reset() {
  mock.restoreAll();
  mock.timers.reset();
  mock.timers.enable({ apis: ["Date"], now: START });
  mock.method(console, "log", () => {});
  mock.method(console, "error", () => {});
  process.env.PAYSTACK_SECRET_KEY = LIVE_KEY;
  process.env.BREVO_API_KEY = "made-up-for-tests";
  emails.length = 0;
  payments.clear();
  charges.length = 0;
  const c = await sql();
  for (const t of ["kv", "users", "sessions", "attempts", "requests", "tokens", "staff_log"]) await c.execute("DELETE FROM " + t);
}
export const wait = ms => mock.timers.tick(ms);

// Runs `act` just before the database write whose arguments match, to line up two people acting at once.
// If `act` throws, that write fails, as in a database fault.
export async function beforeWrite(matches, act) {
  const c = await sql(), real = c.execute.bind(c);
  let done = false;
  mock.method(c, "execute", async q => {
    if (!done && /^INSERT/.test(q.sql || "") && matches(String(q.args[0]))) { done = true; await act(); }
    return real(q);
  });
}

export const post = async (handler, body, headers = {}) => {
  const res = await handler(new Request("https://noctra.test/api", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) }));
  return { status: res.status, body: await res.json() };
};

// ---------- payments ----------
let refs = 0;
export const newRef = () => "ACT1-TEST-" + String(++refs).padStart(6, "0");
// A successful payment the way Paystack describes it (amount in cents).
export const payment = ({ ref = newRef(), kes = 1000, items = [{ tier: "early", qty: 1 }], email = "amina@example.com", name = "Amina Otieno", currency = "KES" } = {}) => ({
  id: 1, domain: "live", status: "success", reference: ref, amount: kes * 100, currency, channel: "card", gateway_response: "Successful",
  customer: { email }, metadata: { act1: { items, name, phone: "0712345678", email } },
});
export const signed = (raw, key = LIVE_KEY) => ({ "x-paystack-signature": crypto.createHmac("sha512", key).update(raw).digest("hex") });

// ---------- staff ----------
export async function loginAs(...perms) {
  const id = await addStaff({ name: "Door Staff", email: crypto.randomUUID() + "@example.com", password: "", perms });
  return { cookie: `${COOKIE}=${await newSession(id)}` };
}
