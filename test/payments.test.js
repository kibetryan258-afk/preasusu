// Payment confirmation: Paystack's webhook (api/paystack-webhook.js) and the ticket page's "buy" (api/tickets.js).
import { test, describe, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { reset, wait, beforeWrite, post, payment, payments, signed, newRef, emails, codesIn, getDoc, putDoc, MINUTE } from "./helpers.js";
import { POST as webhook } from "../api/paystack-webhook.js";
import { POST as tickets } from "../api/tickets.js";

const send = (tx, event = "charge.success") => { const raw = JSON.stringify({ event, data: tx }); return post(webhook, raw, signed(raw)); };
const buy = (tx, extra = {}) => { payments.set(tx.reference, tx); return post(tickets, { action: "buy", ref: tx.reference, ...tx.metadata.act1, ...extra }); };
const order = ref => getDoc(`act1/refs/${ref}.json`);
const allTickets = () => codesIn("act1/tickets/");

beforeEach(reset);

describe("a genuine webhook", () => {
  test("makes the paid tickets and emails them to the buyer", async () => {
    const tx = payment({ kes: 2000, items: [{ tier: "early", qty: 2 }] });
    const r = await send(tx);
    assert.equal(r.status, 200);
    assert.equal(r.body.ok, true);
    const made = await allTickets(), rec = await order(tx.reference);
    assert.equal(made.length, 2);
    assert.equal(rec.status, "done");
    assert.equal(rec.verified, true);
    assert.equal(rec.test, false);
    assert.deepEqual([...rec.tickets].sort(), made);
    assert.equal(emails.length, 1);
    assert.equal(emails[0].to, "amina@example.com");
    for (const code of made) assert.ok(emails[0].text.includes(code));
  });

  test("handles several ticket types in one order", async () => {
    await send(payment({ kes: 4000, items: [{ tier: "early", qty: 1 }, { tier: "vip", qty: 1 }] }));
    assert.equal((await codesIn("act1/tickets/early/")).length, 1);
    assert.equal((await codesIn("act1/tickets/vip/")).length, 1);
  });

  test("accepts metadata sent as text", async () => {
    const tx = payment();
    await send({ ...tx, metadata: JSON.stringify(tx.metadata) });
    assert.equal((await allTickets()).length, 1);
  });

  test("ignores other events and payments that aren't for Act 1", async () => {
    await send(payment(), "charge.failed");
    await send(payment(), "refund.processed");
    await send(payment({ ref: "SHOP-000001" }));
    assert.deepEqual(await allTickets(), []);
  });
});

describe("the same payment reported more than once", () => {
  test("a repeated webhook makes no extra tickets and sends no second email", async () => {
    const tx = payment();
    await send(tx);
    const first = await allTickets();
    for (let i = 0; i < 3; i++) assert.equal((await send(tx)).status, 200);
    assert.deepEqual(await allTickets(), first);
    assert.equal(emails.length, 1);
  });

  test("webhooks arriving together make one set of tickets", async () => {
    const tx = payment();
    const all = await Promise.all([send(tx), send(tx), send(tx)]);
    assert.equal((await allTickets()).length, 1);
    assert.equal(emails.length, 1);
    for (const r of all) assert.ok([200, 503].includes(r.status)); // 503 asks Paystack to try again later
  });

  test("the ticket page after the webhook shows the same tickets", async () => {
    const tx = payment();
    await send(tx);
    const r = await buy(tx);
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.tickets, await allTickets());
    assert.equal(r.body.tickets.length, 1);
  });

  test("someone else can't use a finished payment's reference", async () => {
    const tx = payment();
    await send(tx);
    const r = await buy(tx, { email: "stranger@example.com" });
    assert.equal(r.status, 409);
    assert.equal(r.body.tickets, undefined);
    assert.equal((await allTickets()).length, 1);
  });

  test("a ticket that fails to save once is saved again, so the order is complete", async () => {
    const tx = payment({ kes: 3000, items: [{ tier: "early", qty: 3 }] });
    let writes = 0;
    await beforeWrite(p => p.startsWith("act1/tickets/") && ++writes === 2, () => { throw new Error("database down"); });
    assert.equal((await send(tx)).status, 200);
    assert.equal((await allTickets()).length, 3);
  });

  test("an order left unfinished is picked up again after 90 seconds", async () => {
    const tx = payment({ kes: 2000, items: [{ tier: "early", qty: 2 }] }), at = new Date().toISOString();
    const base = { tier: "early", qty: 2, items: [{ tier: "early", qty: 2, each: 1000 }], each: 1000, name: "Amina Otieno", email: "amina@example.com", phone: "0712345678", at, verified: true, test: false };
    await putDoc(`act1/refs/${tx.reference}.json`, { status: "issuing", ...base });
    await putDoc("act1/tickets/early/EB-AAAA-AAAA.json", { code: "EB-AAAA-AAAA", tier: "early", ref: tx.reference, name: base.name, email: base.email, at });
    assert.equal((await send(tx)).status, 503);
    assert.equal((await allTickets()).length, 1);
    wait(2 * MINUTE);
    assert.equal((await send(tx)).status, 200);
    const made = await allTickets();
    assert.equal(made.length, 2);
    assert.ok(made.includes("EB-AAAA-AAAA"));
    assert.equal((await order(tx.reference)).status, "done");
  });
});

describe("a forged webhook", () => {
  const raw = () => JSON.stringify({ event: "charge.success", data: payment() });
  const refused = async (body, headers) => {
    assert.equal((await post(webhook, body, headers)).status, 401);
    assert.deepEqual(await codesIn("act1/"), []);
  };
  test("is refused without a signature", () => refused(raw(), {}));
  test("is refused when signed with another key", () => { const b = raw(); return refused(b, signed(b, "sk_live_someoneElse")); });
  test("is refused with a made-up signature of the right length", () => refused(raw(), { "x-paystack-signature": "a".repeat(128) }));
  test("is refused when the body was changed after signing", () => {
    const b = raw();
    return refused(b.replace('"qty":1', '"qty":5'), signed(b));
  });
  test("is refused when no payment key is set, even if signed with an empty key", async () => {
    process.env.PAYSTACK_SECRET_KEY = "";
    const b = raw();
    assert.equal((await post(webhook, b, signed(b, ""))).status, 503);
    assert.deepEqual(await codesIn("act1/"), []);
  });
});

describe("the amount paid", () => {
  test("too little makes no tickets", async () => {
    await send(payment({ kes: 999 }));
    await send(payment({ kes: 1000, items: [{ tier: "vip", qty: 1 }] }));
    assert.deepEqual(await allTickets(), []);
  });
  test("in another currency makes no tickets", async () => {
    await send(payment({ currency: "NGN" }));
    assert.deepEqual(await allTickets(), []);
  });
});

describe("buying on the ticket page", () => {
  test("a payment Paystack doesn't know makes no tickets", async () => {
    const r = await post(tickets, { action: "buy", ref: newRef(), ...payment().metadata.act1 });
    assert.equal(r.status, 402);
    assert.deepEqual(await allTickets(), []);
  });
  test("a payment that failed makes no tickets", async () => {
    assert.equal((await buy({ ...payment(), status: "failed" })).status, 402);
    assert.deepEqual(await allTickets(), []);
  });
  test("asking for more than was paid for makes no tickets", async () => {
    assert.equal((await buy(payment({ kes: 1000 }), { items: [{ tier: "early", qty: 2 }] })).status, 402);
    assert.deepEqual(await allTickets(), []);
  });
  test("with a test key the tickets are marked as test", async () => {
    process.env.PAYSTACK_SECRET_KEY = "sk_test_madeUpForTests";
    const r = await buy(payment());
    assert.equal(r.body.test, true);
  });
});

test("paying after the last ticket went is kept on record for a refund, with no ticket made", async () => {
  await putDoc("act1/settings.json", { tiers: { early: { cap: 1 } } });
  await send(payment());
  const late = payment({ email: "late@example.com" });
  await send(late);
  assert.equal((await allTickets()).length, 1);
  const rec = await order(late.reference);
  assert.equal(rec.status, "problem");
  assert.equal(rec.email, "late@example.com");
});

test("paying for 2 when only 1 is left makes no tickets and is kept on record", async () => {
  await putDoc("act1/settings.json", { tiers: { early: { cap: 1 } } });
  const tx = payment({ kes: 2000, items: [{ tier: "early", qty: 2 }] });
  await send(tx);
  assert.deepEqual(await allTickets(), []);
  assert.equal((await order(tx.reference)).status, "problem");
});

// Known problems. Each test says what should happen and fails today; "todo" keeps the run green until it's fixed.
describe("known problems", () => {
  test("two people paying for the last ticket together: only one gets it", { todo: "both get one, so the type is oversold" }, async () => {
    await putDoc("act1/settings.json", { tiers: { early: { cap: 1 } } });
    await Promise.all([send(payment()), send(payment({ email: "second@example.com" }))]);
    assert.equal((await allTickets()).length, 1);
  });

  test("a payment that no longer matches the price is kept on record", { todo: "nothing is saved, so staff can't see that the buyer paid" }, async () => {
    const tx = payment({ kes: 1000 });
    await putDoc("act1/settings.json", { tiers: { early: { price: 1200 } } }); // staff raise the price before the webhook arrives
    await send(tx);
    assert.ok(await order(tx.reference));
  });

  test("a wrong payment key never gives out real tickets", { todo: "anyone gets real tickets without paying" }, async () => {
    process.env.PAYSTACK_SECRET_KEY = "pk_live_pastedByMistake";
    const r = await post(tickets, { action: "buy", ref: newRef(), ...payment().metadata.act1 });
    assert.ok(r.status !== 200 || r.body.test === true, "a real ticket was given for free");
  });

  test("with no payment key, the browser can't ask for real tickets", { todo: "testMode: false gives real tickets without paying" }, async () => {
    process.env.PAYSTACK_SECRET_KEY = "";
    const r = await post(tickets, { action: "buy", testMode: false, ref: newRef(), ...payment().metadata.act1 });
    assert.ok(r.status !== 200 || r.body.test === true, "a real ticket was given for free");
  });
});
