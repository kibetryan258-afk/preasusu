// Scanning tickets and crew passes at the door (the "checkin" action in api/tickets.js).
import { test, describe, beforeEach, mock } from "node:test";
import assert from "node:assert/strict";
import { reset, wait, beforeWrite, post, loginAs, codesIn, getDoc, putDoc, emails, MINUTE, START } from "./helpers.js";
import { POST as tickets } from "../api/tickets.js";
import { sql } from "../api/_db.js";
import { POST as admin } from "../api/act1-admin.js";

const CODE = "EB-ABCD-2345", PATH = `act1/tickets/early/${CODE}.json`, USED = `act1/used/${CODE}.json`, VOID = `act1/void/early/${CODE}.json`;
const at = new Date(START).toISOString();
let door;
const scan = (code = CODE, headers = door) => post(tickets, { action: "checkin", code }, headers);

beforeEach(async () => {
  await reset();
  door = await loginAs("door");
  await putDoc(PATH, { code: CODE, tier: "early", each: 1000, name: "Amina Otieno", email: "amina@example.com", phone: "0712345678", ref: "ACT1-DOOR-0001", at, verified: true, test: false });
  await putDoc("act1/refs/ACT1-DOOR-0001.json", { status: "done", tier: "early", qty: 1, each: 1000, name: "Amina Otieno", email: "amina@example.com", at, verified: true, test: false, tickets: [CODE] });
});

describe("a good ticket", () => {
  test("lets its holder in and is marked used", async () => {
    const r = await scan();
    assert.equal(r.status, 200);
    assert.equal(r.body.ok, true);
    assert.equal(r.body.name, "Amina Otieno");
    assert.deepEqual(await getDoc(USED), { at, by: "Door Staff" });
  });
  test("works typed in small letters with spaces around it", async () => {
    assert.equal((await scan("  eb-abcd-2345 ")).body.ok, true);
    assert.equal((await scan()).body.already, true);
  });
  test("bought in test mode is flagged, so the door can refuse it", async () => {
    await putDoc(PATH, { ...(await getDoc(PATH)), test: true }, true);
    assert.equal((await scan()).body.test, true);
  });
});

describe("a ticket scanned twice", () => {
  test("is refused the second time, with the time of the first scan", async () => {
    await scan();
    wait(10 * MINUTE);
    const r = await scan();
    assert.equal(r.status, 409);
    assert.equal(r.body.ok, false);
    assert.equal(r.body.already, true);
    assert.equal(r.body.usedAt, at);
    assert.deepEqual(await getDoc(USED), { at, by: "Door Staff" });
  });
  test("by several scanners at the same moment lets one person in", async () => {
    const all = await Promise.all([scan(), scan(), scan(), scan()]);
    assert.equal(all.filter(r => r.body.ok).length, 1);
    assert.equal(all.filter(r => r.status === 409 && r.body.already).length, 3);
  });
  test("is refused when another scanner saves first, after both saw it unused", async () => {
    await beforeWrite(p => p === USED, async () => { assert.equal((await scan()).body.ok, true); });
    const r = await scan();
    assert.equal(r.status, 409);
    assert.equal(r.body.already, true);
  });
  test("works again once staff undo the check-in", async () => {
    await scan();
    await post(admin, { action: "uncheckin", code: CODE }, await loginAs("edit"));
    assert.equal((await scan()).body.ok, true);
  });
});

describe("tickets the door refuses", () => {
  const refused = async (r, status) => { assert.equal(r.status, status); assert.ok(!r.body.ok); assert.deepEqual(await codesIn("act1/used/"), []); };
  test("cancelled", async () => { await putDoc(VOID, { at, reason: "Refunded" }); await refused(await scan(), 409); });
  test("unknown", async () => refused(await scan("EB-ZZZZ-ZZZZ"), 404));
  test("not a ticket code", async () => refused(await scan("hello"), 400));
  test("a transferred ticket's old code, while the new one works", async () => {
    await post(tickets, { action: "transfer", code: CODE, name: "Brian Kamau", email: "brian@example.com" });
    const pin = /(?<!\d)\d{6}(?!\d)/.exec(emails[0].subject + " " + emails[0].text)[0];
    await post(tickets, { action: "transfer_confirm", code: CODE, pin });
    await refused(await scan(), 409);
    const next = (await codesIn("act1/tickets/")).find(c => c !== CODE);
    const r = await scan(next);
    assert.equal(r.body.ok, true);
    assert.equal(r.body.name, "Brian Kamau");
  });
});

describe("who can scan", () => {
  test("nobody without a staff login", async () => {
    assert.equal((await scan(CODE, {})).status, 401);
    assert.equal(await getDoc(USED), null);
  });
  test("not staff without door access", async () => {
    assert.equal((await scan(CODE, await loginAs("site"))).status, 403);
    assert.equal(await getDoc(USED), null);
  });
  test("not a form on another website using a staff member's login", async () => {
    assert.equal((await scan(CODE, { ...door, "content-type": "text/plain" })).status, 401);
    assert.equal(await getDoc(USED), null);
  });
});

describe("crew passes", () => {
  const crew = extra => putDoc("act1/crew/CR-ABCD-2345.json", { code: "CR-ABCD-2345", name: "Sound Team", role: "Sound", at, ...extra });
  test("let their holder in as often as needed", async () => {
    await crew();
    assert.equal((await scan("CR-ABCD-2345")).body.ok, true);
    const again = await scan("CR-ABCD-2345");
    assert.equal(again.body.ok, true);
    assert.equal(again.body.scans, 2);
  });
  test("are refused once revoked", async () => {
    await crew({ revokedAt: at });
    const r = await scan("CR-ABCD-2345");
    assert.equal(r.status, 409);
    assert.equal(r.body.ok, false);
  });
});

describe("something else happening during a scan", () => {
  const transfer = async () => {
    await post(tickets, { action: "transfer", code: CODE, name: "Brian Kamau", email: "brian@example.com" });
    const pin = /(?<!\d)\d{6}(?!\d)/.exec(emails[0].subject + " " + emails[0].text)[0];
    return () => post(tickets, { action: "transfer_confirm", code: CODE, pin });
  };
  const newCode = async () => (await codesIn("act1/tickets/")).find(c => c !== CODE);

  test("a transfer finishing first: only the new code gets in", async () => {
    await beforeWrite(p => p === USED, await transfer());
    const old = await scan();
    assert.equal(old.status, 409);
    assert.equal(old.body.void, true);
    assert.equal((await scan(await newCode())).body.ok, true);
  });
  test("the scan finishing first: only the old code gets in", async () => {
    const confirm = await transfer();
    // The scan lands between the transfer's checks and its save.
    const c = await sql(), batch = c.batch.bind(c);
    let first;
    mock.method(c, "batch", async (...a) => { if (!first) { first = true; first = await scan(); } return batch(...a); });
    assert.equal((await confirm()).status, 409);
    assert.equal(first.body.ok, true);
    assert.equal((await scan(await newCode())).body.ok, false);
  });
  test("a database fault asks for another scan, which then works", async () => {
    await beforeWrite(p => p === USED, () => { throw new Error("database down"); });
    const r = await scan();
    assert.equal(r.status, 503);
    assert.equal(r.body.retry, true);
    assert.notEqual(r.body.already, true);
    assert.equal((await scan()).body.ok, true);
  });
});
