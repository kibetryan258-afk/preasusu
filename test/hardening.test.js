// The smaller problems from the December 2026 security check: promo limits, closed sales, orders left half-way, refunds,
// staff access and the staff log.
import { test, describe, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { reset, wait, beforeWrite, post, payment, payments, charges, signed, emails, codesIn, getDoc, putDoc, loginAs, MINUTE } from "./helpers.js";
import { addStaff, newSession, newToken, readToken, listLog, listDocs, countDocs, COOKIE, ALL_PERMS } from "../api/_db.js";
import { POST as webhook } from "../api/paystack-webhook.js";
import { POST as tickets, GET as ticketsGet } from "../api/tickets.js";
import { POST as account, GET as accountGet } from "../api/account.js";
import { POST as admin, GET as adminGet } from "../api/act1-admin.js";

const get = async (h, q = "", headers = {}) => { const r = await h(new Request("https://noctra.test/api" + q, { headers })); return { status: r.status, headers: r.headers, body: await r.json() }; };
const event = (event, data) => { const raw = JSON.stringify({ event, data }); return post(webhook, raw, signed(raw)); };
const paidNow = (o = {}, promo) => { const tx = payment(o); if (promo) tx.metadata.act1.promo = promo; tx.paid_at = new Date().toISOString(); return tx; };
const send = tx => event("charge.success", tx);
const order = tx => getDoc(`act1/refs/${tx.reference}.json`);
const buy = tx => { payments.set(tx.reference, tx); return post(tickets, { action: "buy", ref: tx.reference, ...tx.metadata.act1 }); };
async function person(name, perms, password = "") {
  const email = name.toLowerCase() + "@example.com", id = await addStaff({ name, email, password, perms });
  return { id, email, cookie: { cookie: `${COOKIE}=${await newSession(id)}` } };
}
let owner;
beforeEach(async () => { await reset(); owner = await person("Owner", ALL_PERMS, "correct horse"); });
const act = (body, who = owner) => post(admin, body, who.cookie);

describe("promo code limits", () => {
  test("orders paid at the same moment can't go far past the limit", async () => {
    await act({ action: "promo_add", code: "ONCE", kind: "percent", value: 50, max: 1 });
    const txs = Array.from({ length: 10 }, () => paidNow({ kes: 500 }, "ONCE"));
    await Promise.all(txs.map(send));
    const recs = await Promise.all(txs.map(order));
    assert.equal(recs.filter(r => r.status === "done").length, 2); // the limit, plus one who was already paying
    const no = recs.filter(r => r.status === "problem");
    assert.equal(no.length, 8);
    for (const r of no) assert.match(r.message, /ONCE was used up.*refund/);
    assert.equal((await codesIn("act1/tickets/")).length, 2);
    assert.equal((await codesIn("act1/promo-uses/ONCE/")).length, 2);
  });
  test("one payment can't be used to try out promo codes", async () => {
    const tx = paidNow({ kes: 500 }), tries = [];
    payments.set(tx.reference, tx);
    for (let i = 0; i < 12; i++) tries.push((await post(tickets, { action: "buy", ref: tx.reference, ...tx.metadata.act1, promo: "GUESS" + i })).status);
    assert.deepEqual(tries, [...Array(10).fill(402), 429, 429]);
  });
});

describe("closed ticket sales", () => {
  test("no new M-Pesa prompts, and a payment made well after closing gets a refund note", async () => {
    await act({ action: "site", ticketsClosed: true });
    const ask = { action: "mpesa", ref: "ACT1-CLOSED-0001", items: [{ tier: "early", qty: 1 }], name: "Amina", email: "a@example.com", phone: "0712345678" };
    assert.equal((await post(tickets, ask)).status, 409);
    assert.equal(charges.length, 0);
    wait(10 * MINUTE);
    const midway = paidNow(); await send(midway);
    assert.equal((await order(midway)).status, "done");
    wait(10 * MINUTE);
    const late = paidNow(), viaPage = paidNow();
    await send(late);
    assert.equal((await order(late)).status, "problem");
    assert.match((await order(late)).message, /closed when you paid/);
    assert.equal((await buy(viaPage)).status, 409);
    await act({ action: "site", headline: "Still closed" }); // saving something else doesn't restart the clock
    const later = paidNow(); await send(later);
    assert.equal((await order(later)).status, "problem");
    await act({ action: "site", ticketsClosed: false });
    const after = paidNow(); await send(after);
    assert.equal((await order(after)).status, "done");
  });
  test("a late webhook for a payment made before closing still makes tickets", async () => {
    const tx = paidNow();
    wait(MINUTE); await act({ action: "site", ticketsClosed: true });
    wait(300 * MINUTE); await send(tx);
    assert.equal((await order(tx)).status, "done");
  });
});

describe("an order left half-way", () => {
  const stuck = async tx => putDoc(`act1/refs/${tx.reference}.json`, { status: "issuing", tier: "early", qty: 2, items: [{ tier: "early", qty: 2, each: 1000 }], each: 1000, name: "Amina Otieno", email: "amina@example.com", phone: "0712345678", at: new Date().toISOString(), verified: true, test: false });
  test("is finished once when many ask at the same moment", async () => {
    const tx = paidNow({ kes: 2000, items: [{ tier: "early", qty: 2 }] });
    await stuck(tx); wait(2 * MINUTE);
    const rs = await Promise.all(Array.from({ length: 8 }, () => send(tx)));
    assert.equal(rs.filter(r => r.status === 200).length, 1);
    assert.equal((await codesIn("act1/tickets/")).length, 2);
    assert.equal((await order(tx)).tickets.length, 2);
    assert.equal((await order(tx)).claimedAt, undefined);
  });
  test("a slow first try can't add tickets after someone else took over", async () => {
    const tx = paidNow({ kes: 2000, items: [{ tier: "early", qty: 2 }] });
    await beforeWrite(p => p.startsWith("act1/tickets/"), async () => { wait(2 * MINUTE); assert.equal((await send(tx)).status, 200); });
    assert.equal((await send(tx)).status, 503);
    assert.equal((await codesIn("act1/tickets/")).length, 2);
    assert.equal((await order(tx)).status, "done");
  });
});

describe("Paystack events", () => {
  test("a refund and a dispute are noted on the order, and the tickets keep working", async () => {
    const tx = paidNow(); await send(tx);
    assert.equal((await event("refund.processed", { transaction_reference: tx.reference, amount: "100000" })).body.noted, true);
    assert.equal((await event("charge.dispute.create", { transaction: { reference: tx.reference } })).body.noted, true);
    const rec = await order(tx);
    assert.equal(rec.status, "done"); assert.equal(rec.refund.kes, 1000); assert.ok(rec.dispute.at);
    assert.deepEqual(await codesIn("act1/void/"), []);
    const shown = (await get(adminGet, "", owner.cookie)).body.orders[0];
    assert.equal(shown.refund.kes, 1000);
    await event("charge.dispute.resolve", { transaction: { reference: tx.reference } });
    assert.equal((await order(tx)).dispute.over, true);
    assert.equal((await event("refund.processed", { transaction_reference: "ACT1-NOBODY-0001" })).body.noted, false);
  });
  test("a signature with odd characters is refused, not a crash", async () => {
    const res = await post(webhook, "{}", { "x-paystack-signature": "é".repeat(128) });
    assert.equal(res.status, 401);
  });
  test("a signed event with nothing in it is ignored", async () => {
    assert.equal((await post(webhook, "null", signed("null"))).body.ignored, true);
  });
});

describe("orders and tickets", () => {
  test("a guest order without an email can't be opened with its reference", async () => {
    const { body } = await act({ action: "comp", tier: "early", qty: 1, name: "Guest" });
    assert.equal((await get(ticketsGet, "?ref=" + body.ref)).status, 404);
    assert.equal((await get(ticketsGet, "?ref=" + body.ref + "&email=")).status, 404);
  });
  test("pressing change type twice at once leaves one working ticket", async () => {
    const tx = paidNow(); await send(tx);
    const [code] = await codesIn("act1/tickets/early/");
    const rs = await Promise.all([1, 2, 3].map(() => act({ action: "retier", code, tier: "vip" })));
    assert.deepEqual(rs.map(r => r.status).sort(), [200, 409, 409]);
    const vip = await codesIn("act1/tickets/vip/");
    assert.equal(vip.length, 1);
    assert.deepEqual((await order(tx)).tickets, [code, vip[0]]);
    assert.deepEqual(await codesIn("act1/void/"), [code]);
  });
  test("the new code goes to the phone that had the old one, unless staff gave the ticket to someone else", async () => {
    const tx = paidNow({ kes: 2000, items: [{ tier: "early", qty: 2 }] }); await send(tx);
    const codes = await codesIn("act1/tickets/early/");
    const a = (await act({ action: "retier", code: codes[0], tier: "vip" })).body.code, b = (await act({ action: "retier", code: codes[1], tier: "vip" })).body.code;
    await act({ action: "ticket_edit", code: b, name: "Friend", email: "friend@example.com" });
    const { body } = await post(tickets, { action: "mine", codes });
    assert.equal(body.tickets[codes[0]].code, a);
    assert.deepEqual(body.tickets[codes[1]], { state: "passed" });
  });
  test("guessing ticket codes is limited; real ones aren't", async () => {
    const tx = paidNow(); await send(tx);
    const [code] = await codesIn("act1/tickets/early/"), n = i => "EB-AAAA-" + String(i).padStart(4, "2").replace(/[01]/g, "Z");
    for (let i = 0; i < 125; i++) assert.equal((await get(ticketsGet, "?code=" + code)).status, 200);
    let last; for (let i = 0; i < 121; i++) last = (await get(ticketsGet, "?code=" + n(i))).status;
    assert.equal(last, 429);
    assert.equal((await get(ticketsGet, "?code=" + code, owner.cookie)).status, 200);
  });
  test("prefixes match only the paths under them", async () => {
    for (const p of ["x/a/1", "x/a/2", "x/a_b/1", "x/ab/1", "x/A/1"]) await putDoc(p, {});
    assert.deepEqual((await listDocs("x/a/")).map(d => d.pathname), ["x/a/1", "x/a/2"]);
    assert.equal(await countDocs("x/a/"), 2); assert.equal(await countDocs("x/"), 5);
  });
});

describe("what each staff login sees and does", () => {
  test("money and buyers' details stay with those who need them", async () => {
    const tx = paidNow(); await send(tx);
    const [code] = await codesIn("act1/tickets/early/"), crew = await person("Crewlead", ["crew"]), door = await person("Doorman", ["door"]);
    assert.equal("revenue" in (await get(adminGet, "", crew.cookie)).body.summary, false);
    assert.equal((await get(adminGet, "", owner.cookie)).body.summary.revenue, 1000);
    assert.equal("revenue" in (await get(ticketsGet, "?admin=1", door.cookie)).body, false);
    assert.equal((await get(ticketsGet, "?code=" + code, crew.cookie)).body.email, undefined);
    assert.equal((await get(ticketsGet, "?code=" + code, door.cookie)).body.email, "amina@example.com");
  });
  test("Main website access alone can't draw free tickets", async () => {
    await putDoc("lineup/config.json", { on: true, slots: [{ id: "a1", label: "Act X", name: "Someone", revealed: true }] }, true);
    await putDoc("lineup/guess/a1/x.json", { name: "Win Ner", email: "w@example.com", guess: "someone", at: "2027-01-01" });
    const web = await person("Web", ["site"]);
    assert.equal((await act({ action: "lineup_draw", slot: "a1", tier: "vip" }, web)).status, 403);
    assert.equal((await act({ action: "lineup_clear", slot: "a1" }, web)).status, 403);
    assert.deepEqual(await codesIn("act1/tickets/"), []);
    assert.equal((await act({ action: "lineup_draw", slot: "a1", tier: "vip" })).status, 200);
  });
  test("nobody resets their own password from the admin page", async () => {
    for (const body of [{ action: "staff_password", password: "another password" }, { action: "staff_link" }]) assert.equal((await act({ ...body, id: owner.id })).status, 409);
  });
  test("5 test emails an hour", async () => {
    let last; for (let i = 0; i < 6; i++) last = await act({ action: "mail_test", to: "x@example.com" });
    assert.equal(last.status, 429); assert.equal(emails.length, 5);
  });
  test("the staff log says who did what, without passwords, and only to Staff logins access", async () => {
    const tx = paidNow(); await send(tx);
    const [code] = await codesIn("act1/tickets/early/");
    await act({ action: "void", code, reason: "Refunded" });
    await act({ action: "void", code }); // refused, so not logged
    const { body } = await act({ action: "staff_add", name: "Newbie", email: "new@example.com", password: "secret password", perms: ["door"] });
    await act({ action: "staff_delete", id: body.staff.find(u => u.name === "Newbie").id });
    const rows = (await act({ action: "staff_log" })).body.rows;
    assert.deepEqual(rows.map(r => r.action), ["staff_delete", "staff_add", "void"]);
    assert.equal(rows[0].target, "Newbie (new@example.com)");
    assert.equal(rows[2].target, code + ", Refunded");
    assert.equal(rows[2].who, "Owner (owner@example.com)");
    assert.doesNotMatch(JSON.stringify(await listLog()), /secret password/);
    const helper = await person("Helper", ["edit"]);
    assert.equal((await act({ action: "staff_log" }, helper)).status, 403);
  });
});

describe("staff logins", () => {
  test("the first admin needs the setup code from Vercel", async () => {
    await act({ action: "staff_add", name: "X", email: "x@example.com", perms: ["door"] });
    const { sql } = await import("../api/_db.js"); await (await sql()).execute("DELETE FROM users");
    const make = code => post(account, { action: "setup", name: "Kibet", email: "first@example.com", password: "long enough password", code });
    delete process.env.SETUP_CODE;
    assert.equal((await make("")).status, 403);
    process.env.SETUP_CODE = "made-up-code";
    try {
      assert.equal((await make("wrong")).status, 403);
      assert.equal((await make("made-up-code")).status, 200);
      assert.equal((await make("made-up-code")).status, 409);
    } finally { delete process.env.SETUP_CODE; }
  });
  test("a stranger pressing Forgot password doesn't cancel an invite or an admin's link", async () => {
    const door = await person("Doorman", ["door"]), made = await newToken(door.id, "reset", 864e5, owner.id);
    await post(account, { action: "forgot", email: door.email });
    assert.ok(await readToken(made));
  });
  test("asking for a reset takes as long for a stranger's email as for a real one", async () => {
    const t = async email => { const a = performance.now(); await post(account, { action: "forgot", email }); return performance.now() - a; };
    assert.ok(Math.min(await t("owner@example.com"), await t("nobody@example.com")) > 1400);
  });
  test("the health check doesn't say why the database failed", async () => {
    assert.deepEqual((await get(accountGet, "?check=1")).body, { db: "ok" });
  });
});
