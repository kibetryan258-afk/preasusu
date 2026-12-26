// Promo codes: made by staff (api/act1-admin.js), typed at checkout (api/tickets.js), checked again when the payment arrives.
import { test, describe, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { reset, wait, post, payment, payments, charges, signed, newRef, emails, codesIn, getDoc, putDoc, loginAs, MINUTE } from "./helpers.js";
import { POST as webhook } from "../api/paystack-webhook.js";
import { POST as tickets } from "../api/tickets.js";
import { POST as admin, GET as adminPage } from "../api/act1-admin.js";

let staff;
beforeEach(async () => { await reset(); staff = await loginAs("settings", "find"); });

const add = (code, extra = {}) => post(admin, { action: "promo_add", code, kind: "percent", value: 10, ...extra }, staff);
const act = (action, code) => post(admin, { action, code }, staff);
const ask = code => post(tickets, { action: "promo", code });
const list = async () => (await (await adminPage(new Request("https://noctra.test/api", { headers: staff }))).json());
// A payment with a promo code in its order, as the ticket page and the M-Pesa prompt send it.
const paid = (promo, kes, more = {}) => { const tx = payment({ kes, ...more }); tx.metadata.act1.promo = promo; tx.paid_at = new Date().toISOString(); return tx; };
const send = tx => { const raw = JSON.stringify({ event: "charge.success", data: tx }); return post(webhook, raw, signed(raw)); };
const order = tx => getDoc(`act1/refs/${tx.reference}.json`);

describe("making codes", () => {
  test("needs Ticket settings access", async () => {
    const door = await loginAs("find");
    assert.equal((await post(admin, { action: "promo_add", code: "NOCTRA10", kind: "percent", value: 10 }, door)).status, 403);
    assert.equal((await post(admin, { action: "promo_add", code: "NOCTRA10", kind: "percent", value: 10 })).status, 401);
    assert.equal((await ask("NOCTRA10")).status, 404);
  });
  test("refuses bad or repeated codes and discounts", async () => {
    assert.equal((await add("noctra 10")).body.code, "NOCTRA10");
    for (const [code, extra] of [["NOCTRA10"], ["AB"], ["A".repeat(21)], ["ZERO", { value: 0 }], ["ALL", { value: 100 }], ["HALF", { value: 1.5 }], ["WORD", { value: "x" }], ["MAX", { max: -1 }], ["PAST", { until: "2026-01-01T00:00:00+03:00" }]])
      assert.equal((await add(code, extra)).status, 400, code);
  });
  test("signs in a code are dropped, and buyers can type it either way", async () => {
    assert.equal((await add("NOCTRA@2026")).body.code, "NOCTRA2026");
    for (const typed of ["NOCTRA@2026", "noctra2026"]) assert.equal((await ask(typed)).body.code, "NOCTRA2026");
    for (const code of ["@@@", "A@B", "NOCTRÁ1"]) assert.equal((await add(code)).status, 400, code);
  });
  test("a used code can be switched off but not deleted", async () => {
    await add("NOCTRA10"); await add("SPARE");
    await send(paid("NOCTRA10", 900));
    assert.equal((await act("promo_delete", "NOCTRA10")).status, 400);
    assert.equal((await act("promo_delete", "SPARE")).status, 200);
    assert.equal((await act("promo_off", "NOCTRA10")).body.promos.list[0].state, "off");
    assert.equal((await ask("NOCTRA10")).status, 404);
    await act("promo_on", "NOCTRA10");
    assert.equal((await ask("NOCTRA10")).status, 200);
  });
});

describe("typing a code at checkout", () => {
  test("gives each type's price, however the code is typed", async () => {
    await add("NOCTRA10");
    const r = await ask(" noctra-10 ");
    assert.equal(r.body.code, "NOCTRA10");
    assert.deepEqual(r.body.prices, { early: 900, regular: 1350, vip: 2700 });
  });
  test("shillings off never go below KSh 10", async () => {
    await add("SAVE", { kind: "amount", value: 1200 });
    assert.deepEqual((await ask("SAVE")).body.prices, { early: 10, regular: 300, vip: 1800 });
  });
  test("a type that's still hidden isn't given away", async () => {
    await putDoc("act1/settings.json", { tiers: { secret: { custom: true, prefix: "SE", name: "Secret", price: 500, cap: 5, on: false } } });
    await add("NOCTRA10");
    assert.equal((await ask("NOCTRA10")).body.prices.secret, undefined);
  });
  test("guessing is stopped after many wrong codes", async () => {
    for (let i = 0; i < 60; i++) assert.equal((await ask("WRONG" + i)).status, 404);
    assert.equal((await ask("WRONG")).status, 429);
  });
  test("the M-Pesa prompt asks for the discounted price and carries the code", async () => {
    await add("NOCTRA10");
    const o = { action: "mpesa", ref: newRef(), ...payment({ items: [{ tier: "early", qty: 2 }] }).metadata.act1 };
    assert.equal((await post(tickets, { ...o, promo: "NOCTRA10" })).body.total, 1800);
    assert.equal(charges[0].amount, 180000);
    assert.equal(charges[0].metadata.act1.promo, "NOCTRA10");
    const bad = await post(tickets, { ...o, promo: "NOPE" });
    assert.equal(bad.status, 409);
    assert.equal(bad.body.promo, true);
    assert.equal(charges.length, 1);
  });
});

describe("paying with a code", () => {
  test("makes the tickets, and the order, email and sales show what was paid", async () => {
    await add("NOCTRA10");
    const tx = paid("NOCTRA10", 1800, { items: [{ tier: "early", qty: 2 }] });
    await send(tx); await send(tx);
    const rec = await order(tx);
    assert.equal(rec.status, "done"); assert.equal(rec.total, 1800); assert.equal(rec.each, 900); assert.equal(rec.promo, "NOCTRA10");
    assert.match(emails[0].text, /1,800/);
    const d = await list();
    assert.equal(d.summary.revenue, 1800);
    assert.equal(d.orders[0].promo, "NOCTRA10");
    assert.equal(d.promos.list[0].used, 1); // the same payment twice counts once
  });
  test("a group ticket's shares add up to what was paid", async () => {
    await putDoc("act1/settings.json", { tiers: { duo: { custom: true, prefix: "DU", name: "Duo", people: 2, price: 1500, cap: 5 } } });
    await add("OFF15", { value: 15 });
    const { duo } = (await ask("OFF15")).body.prices;
    assert.equal(duo, 1274);
    const tx = paid("OFF15", duo, { items: [{ tier: "duo", qty: 1 }] });
    payments.set(tx.reference, tx);
    const r = await post(tickets, { action: "buy", ref: tx.reference, ...tx.metadata.act1 });
    assert.equal(r.body.total, duo); assert.equal(r.body.tickets.length, 2);
  });
  test("a made-up code or too little money makes no tickets", async () => {
    await add("NOCTRA10");
    const fake = paid("FAKE90", 100), low = paid("NOCTRA10", 899);
    await send(fake); await send(low);
    assert.deepEqual(await codesIn("act1/tickets/"), []);
    assert.equal((await order(fake)).status, "problem");
    assert.match((await order(fake)).message, /FAKE90/);
    assert.equal((await order(low)).status, "problem");
  });
  test("a code switched off or ended while someone is paying still counts for them, but not later", async () => {
    await add("NOCTRA10"); await add("ENDS", { until: new Date(Date.now() + MINUTE).toISOString() });
    await act("promo_off", "NOCTRA10");
    wait(5 * MINUTE);
    const a = paid("NOCTRA10", 900), b = paid("ENDS", 900);
    await send(a); await send(b);
    assert.equal((await order(a)).status, "done"); assert.equal((await order(b)).status, "done");
    wait(20 * MINUTE);
    const c = paid("NOCTRA10", 900), e = paid("ENDS", 900);
    await send(c); await send(e);
    assert.equal((await order(c)).status, "problem"); assert.equal((await order(e)).status, "problem");
  });
  test("a late webhook is judged by when the buyer paid", async () => {
    await add("NOCTRA10");
    const tx = paid("NOCTRA10", 900);
    wait(MINUTE); await act("promo_off", "NOCTRA10");
    wait(300 * MINUTE); await send(tx);
    assert.equal((await order(tx)).status, "done");
  });
  test("a code with a limit stops being offered once it's used up", async () => {
    await add("FIRST1", { max: 1 });
    const first = paid("FIRST1", 900), midway = paid("FIRST1", 900);
    await send(first);
    assert.match((await ask("FIRST1")).body.error, /used up/);
    await send(midway);
    assert.equal((await order(midway)).status, "done"); // was already paying
    wait(20 * MINUTE);
    const late = paid("FIRST1", 900);
    await send(late);
    assert.equal((await order(late)).status, "problem");
  });
  test("test orders don't use up a code", async () => {
    await add("FIRST1", { max: 1 });
    process.env.PAYSTACK_SECRET_KEY = "sk_test_madeUpForTests";
    const tx = paid("FIRST1", 900);
    payments.set(tx.reference, tx);
    assert.equal((await post(tickets, { action: "buy", ref: tx.reference, ...tx.metadata.act1 })).body.test, true);
    assert.equal((await ask("FIRST1")).status, 200);
  });
});
