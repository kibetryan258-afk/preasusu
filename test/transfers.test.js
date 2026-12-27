// Passing a ticket on (api/_transfer.js), through the ticket page's API.
import { test, describe, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { reset, wait, post, payment, signed, emails, codesIn, getDoc, putDoc, loginAs, MINUTE } from "./helpers.js";
import { POST as webhook } from "../api/paystack-webhook.js";
import { POST as tickets } from "../api/tickets.js";
import { POST as admin } from "../api/act1-admin.js";

async function buyOne() {
  const raw = JSON.stringify({ event: "charge.success", data: payment() });
  await post(webhook, raw, signed(raw));
  const [code] = await codesIn("act1/tickets/early/");
  emails.length = 0;
  return code;
}
const start = (code, email, name = "Brian Kamau") => post(tickets, { action: "transfer", code, name, email });
const confirm = (code, pin) => post(tickets, { action: "transfer_confirm", code, pin });
// The 6-digit code from the newest email that has one.
const pinSentTo = to => { const m = emails.filter(e => e.to === to).at(-1); return /(?<!\d)\d{6}(?!\d)/.exec(m.subject + " " + m.text)[0]; };
const wrong = pin => (pin === "111111" ? "222222" : "111111");
const live = async () => { const gone = new Set(await codesIn("act1/void/")); return (await codesIn("act1/tickets/")).filter(c => !gone.has(c)); };
// Passes the ticket on and returns its new code.
async function pass(code, from, to) {
  assert.equal((await start(code, to)).status, 200);
  assert.equal((await confirm(code, pinSentTo(from))).status, 200);
  const now = await live();
  assert.equal(now.length, 1);
  assert.notEqual(now[0], code);
  return now[0];
}

beforeEach(reset);

describe("transferring a ticket", () => {
  test("cancels the old code and emails a new one to the new holder only", async () => {
    const code = await buyOne();
    await start(code, "brian@example.com");
    assert.deepEqual(emails.map(e => e.to), ["amina@example.com"]); // the 6-digit code goes to the current holder
    const r = await confirm(code, pinSentTo("amina@example.com"));
    assert.equal(r.status, 200);
    const [next] = await live();
    assert.notEqual(next, code);
    assert.equal((await getDoc(`act1/tickets/early/${next}.json`)).email, "brian@example.com");
    assert.equal(emails.at(-1).to, "brian@example.com");
    assert.ok(emails.at(-1).text.includes(next));
    assert.ok(!JSON.stringify(r.body).includes(next), "the old holder must not see the new code");
  });

  test("pressing confirm twice at once makes one new ticket", async () => {
    const code = await buyOne();
    await start(code, "brian@example.com");
    const pin = pinSentTo("amina@example.com");
    const all = await Promise.all([confirm(code, pin), confirm(code, pin)]);
    assert.deepEqual(all.map(r => r.status).sort(), [200, 409]);
    assert.equal((await codesIn("act1/tickets/")).length, 2); // the old one and one new one
    assert.equal((await live()).length, 1);
  });
});

describe("the limit of 2 transfers per ticket", () => {
  test("two transfers work and a third is refused", async () => {
    const first = await buyOne();
    const second = await pass(first, "amina@example.com", "brian@example.com");
    const third = await pass(second, "brian@example.com", "carol@example.com");
    emails.length = 0;
    const r = await start(third, "dan@example.com");
    assert.equal(r.status, 409);
    assert.equal(emails.length, 0);
    assert.deepEqual(await live(), [third]);
  });

  test("old codes can't be used to get round it", async () => {
    const first = await buyOne();
    await pass(first, "amina@example.com", "brian@example.com");
    assert.equal((await start(first, "dan@example.com")).status, 409);
  });

  test("the limit is checked again when confirming", async () => {
    const code = await buyOne();
    await start(code, "brian@example.com");
    const path = `act1/tickets/early/${code}.json`;
    await putDoc(path, { ...(await getDoc(path)), transfers: 2 }, true);
    assert.equal((await confirm(code, pinSentTo("amina@example.com"))).status, 409);
    assert.deepEqual(await live(), [code]);
  });

  test("changing the ticket type doesn't reset the count", async () => {
    const second = await pass(await buyOne(), "amina@example.com", "brian@example.com");
    const third = await pass(second, "brian@example.com", "carol@example.com");
    const up = await post(admin, { action: "retier", code: third, tier: "vip" }, await loginAs("edit"));
    assert.equal(up.status, 200);
    assert.equal((await start(up.body.code, "dan@example.com")).status, 409);
  });
});

describe("the 6-digit code", () => {
  test("a wrong one moves nothing", async () => {
    const code = await buyOne();
    await start(code, "brian@example.com");
    assert.equal((await confirm(code, wrong(pinSentTo("amina@example.com")))).status, 400);
    assert.deepEqual(await live(), [code]);
  });

  test("after 6 wrong ones even the right one is refused", async () => {
    const code = await buyOne();
    await start(code, "brian@example.com");
    const pin = pinSentTo("amina@example.com");
    for (let i = 0; i < 6; i++) assert.equal((await confirm(code, wrong(pin))).status, 400);
    assert.equal((await confirm(code, pin)).status, 429);
    assert.deepEqual(await live(), [code]);
  });

  test("stops working after 15 minutes", async () => {
    const code = await buyOne();
    await start(code, "brian@example.com");
    wait(16 * MINUTE);
    assert.equal((await confirm(code, pinSentTo("amina@example.com"))).status, 410);
    assert.deepEqual(await live(), [code]);
  });
});

describe("tickets that can't be transferred", () => {
  test("a used one", async () => {
    const code = await buyOne();
    await putDoc(`act1/used/${code}.json`, { at: new Date().toISOString() });
    assert.equal((await start(code, "brian@example.com")).status, 409);
  });
  test("a cancelled one", async () => {
    const code = await buyOne();
    await putDoc(`act1/void/early/${code}.json`, { at: new Date().toISOString(), reason: "Refunded" });
    assert.equal((await start(code, "brian@example.com")).status, 409);
  });
  test("one that doesn't exist", async () => {
    assert.equal((await start("EB-ZZZZ-ZZZZ", "brian@example.com")).status, 404);
  });
});
