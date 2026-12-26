// Abuse the site must withstand: many tries at the same moment, strangers setting off emails, and staff
// giving themselves access they weren't given.
import { test, describe, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { reset, wait, post, payment, signed, emails, charges, codesIn, getDoc, putDoc, MINUTE } from "./helpers.js";
import { addStaff, newSession, getStaff, setPassword, COOKIE, ALL_PERMS, take, giveBack } from "../api/_db.js";
import { POST as webhook } from "../api/paystack-webhook.js";
import { POST as tickets } from "../api/tickets.js";
import { POST as account } from "../api/account.js";
import { POST as admin } from "../api/act1-admin.js";
import { POST as lineup } from "../api/lineup.js";

const HOUR = 60 * MINUTE;
const from = n => ({ "x-forwarded-for": "10.0.0." + n });
const many = (n, f) => Promise.all(Array.from({ length: n }, (_, i) => f(i)));
const count = (rs, status) => rs.filter(r => r.status === status).length;
async function staff(name, perms, password = "") {
  const email = name.toLowerCase() + "@example.com", id = await addStaff({ name, email, password, perms });
  return { id, email, name, cookie: { cookie: `${COOKIE}=${await newSession(id)}` } };
}
const login = (email, password, ip = 1) => post(account, { action: "login", email, password }, from(ip));
const useLink = (link, password = "a new password") => post(account, { action: "link_use", token: new URL(link).searchParams.get("link"), password });

beforeEach(reset);

describe("try limits hold when tries arrive at the same moment", () => {
  test("take allows exactly the limit, then opens again after the window", async () => {
    assert.equal((await many(40, () => take("k", 5, HOUR))).filter(Boolean).length, 5);
    wait(HOUR + 1);
    assert.equal(await take("k", 5, HOUR), true);
    await giveBack("k"); await giveBack("k");
    assert.equal((await many(9, () => take("k", 5, HOUR))).filter(Boolean).length, 5);
  });
  test("staff passwords: 8 guesses from one connection, without locking the owner out", async () => {
    await staff("Owner", ALL_PERMS, "correct horse");
    const rs = await many(28, i => login("owner@example.com", "wrong" + i, 1));
    assert.equal(count(rs, 401), 8);
    assert.equal(count(rs, 429), 20);
    assert.equal((await login("owner@example.com", "correct horse", 2)).status, 200);
    wait(16 * MINUTE);
    assert.equal((await login("owner@example.com", "correct horse", 1)).status, 200);
  });
  test("staff passwords: 100 guesses from everywhere together", async () => {
    await staff("Owner", ALL_PERMS, "correct horse");
    const rs = await many(120, i => login("owner@example.com", "wrong" + i, i));
    assert.equal(count(rs, 401), 100);
    assert.equal(count(rs, 429), 20);
  });
  test("right passwords don't use up a shared connection's tries", async () => {
    await staff("Owner", ALL_PERMS, "correct horse");
    for (let i = 0; i < 35; i++) assert.equal((await login("owner@example.com", "correct horse")).status, 200);
  });
  test("transfer codes: 6 guesses", async () => {
    const raw = JSON.stringify({ event: "charge.success", data: payment() });
    await post(webhook, raw, signed(raw));
    const [code] = await codesIn("act1/tickets/early/");
    emails.length = 0;
    await post(tickets, { action: "transfer", code, name: "Mallory", email: "mallory@example.com" });
    const pin = /(?<!\d)\d{6}(?!\d)/.exec(emails[0].subject + " " + emails[0].text)[0];
    const wrong = Array.from({ length: 61 }, (_, i) => String(i).padStart(6, "0")).filter(p => p !== pin).slice(0, 60);
    const rs = await many(60, i => post(tickets, { action: "transfer_confirm", code, pin: wrong[i] }));
    assert.equal(count(rs, 400), 6);
    assert.equal((await post(tickets, { action: "transfer_confirm", code, pin })).status, 429);
    assert.deepEqual(await codesIn("act1/void/"), []);
  });
  test("M-Pesa prompts: 4 to one phone", async () => {
    await many(30, i => post(tickets, { action: "mpesa", items: [{ tier: "early", qty: 1 }], name: "Amina", email: "a@example.com", phone: "0712345678", ref: "ACT1-BURST-" + String(i).padStart(6, "0") }, from(i)));
    assert.equal(charges.length, 4);
  });
  test("lost tickets: 3 emails; forgotten passwords: 3 from one connection, 10 from all", async () => {
    const raw = JSON.stringify({ event: "charge.success", data: payment() });
    await post(webhook, raw, signed(raw));
    await staff("Owner", ALL_PERMS, "correct horse");
    emails.length = 0;
    await many(30, i => post(tickets, { action: "recover", email: "amina@example.com" }, from(i)));
    assert.equal(emails.length, 3);
    emails.length = 0;
    await many(9, () => post(account, { action: "forgot", email: "owner@example.com" }, from(1)));
    assert.equal(emails.length, 3);
    await many(30, i => post(account, { action: "forgot", email: "owner@example.com" }, from(i + 2)));
    assert.equal(emails.length, 10);
  });
  test("right promo codes don't count as wrong ones", async () => {
    await putDoc("act1/promos.json", { list: [] }, true);
    for (let i = 0; i < 60; i++) assert.equal((await post(tickets, { action: "promo", code: "NOPE" + i }, from(1))).status, 404);
    assert.equal((await post(tickets, { action: "promo", code: "NOPE" }, from(1))).status, 429);
  });
});

describe("strangers can't use up or misuse the site's email", () => {
  test("join requests: approvers hear once an hour, 6 times a day", async () => {
    await staff("Owner", ALL_PERMS, "correct horse"); await staff("Second", ["staff"], "second password");
    const ask = i => post(account, { action: "join", name: "Person " + i, email: `p${i}@example.com` }, from(i));
    const rs = await many(50, ask);
    assert.equal(count(rs, 200), 50); // every request is still saved
    assert.equal(emails.length, 2);
    for (let i = 50; i < 60; i++) { wait(HOUR + 1); await ask(i); }
    assert.equal(emails.length, 12);
  });
  test("lineup receipts: nothing the guesser typed, 3 per address", async () => {
    await putDoc("lineup/config.json", { on: true, slots: [{ id: "a1", label: "Act X", name: "Someone", revealed: false }] }, true);
    const rs = await many(20, i => post(lineup, { action: "guess", slot: "a1", name: "evil.test/claim", email: "Victim@example.com", guess: "Refund: https://evil.test" }, from(i)));
    assert.equal(count(rs, 200), 20);
    assert.equal(emails.length, 3);
    for (const m of emails) { assert.equal(m.to, "victim@example.com"); assert.doesNotMatch(m.subject + m.text, /evil|Refund/); }
  });
});

describe("Staff logins access isn't full access", () => {
  let owner, manager, door;
  beforeEach(async () => {
    owner = await staff("Owner", ALL_PERMS, "correct horse");
    manager = await staff("Manager", ["staff", "door"]);
    door = await staff("Door", ["door"], "door password");
  });
  const as = (who, body) => post(admin, body, who.cookie);

  test("someone with more access can't be touched", async () => {
    for (const body of [{ action: "staff_link" }, { action: "staff_password", password: "taken over" }, { action: "staff_perms", perms: ["door"] },
      { action: "staff_role", role: "door" }, { action: "staff_off" }, { action: "staff_on" }, { action: "staff_delete" }]) {
      const r = await as(manager, { ...body, id: owner.id });
      assert.equal(r.status, 403, body.action);
      assert.equal(r.body.link, undefined);
    }
    assert.equal((await login("owner@example.com", "correct horse")).status, 200);
  });
  test("access they don't have can't be given", async () => {
    assert.equal((await as(manager, { action: "staff_add", name: "Friend", email: "f@example.com", perms: ["door", "guests"] })).status, 403);
    assert.equal((await as(manager, { action: "staff_perms", id: door.id, perms: ALL_PERMS })).status, 403);
    assert.equal((await as(manager, { action: "staff_role", id: door.id, role: "admin" })).status, 403);
    assert.equal(String((await getStaff(door.id)).role), "door");
  });
  test("what they do have still works, and an admin can do everything", async () => {
    assert.equal((await as(manager, { action: "staff_add", name: "Friend", email: "f@example.com", perms: ["door"] })).status, 200);
    assert.equal((await as(manager, { action: "staff_link", id: door.id })).status, 200);
    assert.equal((await as(owner, { action: "staff_perms", id: door.id, perms: ALL_PERMS })).status, 200);
    assert.equal((await as(owner, { action: "staff_link", id: manager.id })).status, 200);
  });
});

describe("old links stop working", () => {
  let owner, second, door;
  beforeEach(async () => {
    owner = await staff("Owner", ALL_PERMS, "correct horse");
    second = await staff("Second", ALL_PERMS, "second password");
    door = await staff("Door", ["door"], "door password");
  });
  const linkFor = async (who, id) => (await post(admin, { action: "staff_link", id }, who.cookie)).body.link;

  test("after the password changes", async () => {
    const link = await linkFor(second, owner.id);
    assert.equal((await post(account, { action: "password", old: "correct horse", password: "battery staple" }, owner.cookie)).status, 200);
    assert.equal((await useLink(link)).status, 410);
    assert.equal((await login("owner@example.com", "battery staple")).status, 200);
  });
  test("after the login is switched off and on again", async () => {
    const link = await linkFor(owner, door.id);
    for (const action of ["staff_off", "staff_on"]) assert.equal((await post(admin, { action, id: door.id }, owner.cookie)).status, 200);
    assert.equal((await useLink(link)).status, 410);
  });
  test("after the person who made them is removed, switched off or loses Staff logins", async () => {
    for (const body of [{ action: "staff_perms", perms: ["door"] }, { action: "staff_off" }, { action: "staff_delete" }]) {
      const x = await staff("X" + body.action, ALL_PERMS), link = await linkFor(x, door.id);
      assert.equal((await post(admin, { ...body, id: x.id }, owner.cookie)).status, 200);
      assert.equal((await useLink(link)).status, 410, body.action);
    }
  });
  test("reset links made from a login stop when its password changes; invites don't", async () => {
    const reset = await linkFor(second, door.id);
    const invite = (await post(admin, { action: "staff_add", name: "New", email: "new@example.com", perms: ["door"] }, second.cookie)).body.link;
    await setPassword(second.id, "changed password");
    assert.equal((await useLink(reset)).status, 410);
    assert.equal((await useLink(invite)).status, 200);
  });
  test("a good link still works, once", async () => {
    const link = await linkFor(owner, door.id);
    assert.equal((await useLink(link)).status, 200);
    assert.equal((await useLink(link)).status, 410);
  });
});
