// Organizers: added by an admin, each with a ticket link and a private page (api/_market.js).
import { test, describe, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { reset, post, payment, signed, loginAs, emails, getDoc, putDoc } from "./helpers.js";
import { ALL_PERMS, addStaff, listStaff, getStaff, newSession, noStaffYet, sql, COOKIE } from "../api/_db.js";
import { POST as account, GET as accountGet } from "../api/account.js";
import { POST as webhook } from "../api/paystack-webhook.js";
import { GET as page } from "../api/tickets.js";
import { POST as admin, GET as adminPage } from "../api/act1-admin.js";

let boss;
beforeEach(async () => { await reset(); boss = await loginAs(...ALL_PERMS); });
const act = (body, who = boss) => post(admin, body, who);
const view = async (who = boss) => (await adminPage(new Request("https://noctra.test/api", { headers: who }))).json();
const byKey = async key => { const r = await page(new Request("https://noctra.test/api/tickets?mk=" + key)); return { status: r.status, body: await r.json() }; };
const sell = async (by, qty = 1) => { const tx = payment({ kes: 1000 * qty, items: [{ tier: "early", qty }] }); tx.metadata.act1.by = by; const raw = JSON.stringify({ event: "charge.success", data: tx }); return post(webhook, raw, signed(raw)); };
const mailOf = name => name.split(" ")[0].toLowerCase() + "@example.com";
const add = async (name, email = mailOf(name)) => { const d = (await act({ action: "org_add", name, email })).body; return { ...d.organizers.list.find(x => x.code === d.code), sent: d.sent }; };
const tokenIn = link => new URL(link).searchParams.get("link");
const setPw = (link, password = "a new password") => post(account, { action: "link_use", token: tokenIn(link), password });
const login = (email, password = "a new password") => post(account, { action: "login", email, password });
// The organizer's page, as their login sees it.
const cookieFor = async uid => ({ cookie: `${COOKIE}=${await newSession(uid)}` });
const own = async o => { const r = await page(new Request("https://noctra.test/api/tickets?organizer=1", { headers: await cookieFor(o.uid) })); return { status: r.status, body: await r.json() }; };

describe("organizers", () => {
  test("only a full admin sees or manages them", async () => {
    const o = await add("Zawadi Events");
    const most = await loginAs(...ALL_PERMS.filter(p => p !== "door"));
    for (const action of ["org_add", "org_edit", "org_newkey", "org_remove"]) assert.equal((await act({ action, name: "X Y", code: o.code }, most)).status, 403, action);
    const d = await view(most);
    assert.equal(d.organizers, null);
    assert.ok(!JSON.stringify(d.marketers).includes(o.key));
    assert.ok(!JSON.stringify((await act({ action: "mk_add", name: "Akinyi" }, most)).body).includes(o.key));
    assert.equal((await act({ action: "mk_remove", code: o.code }, most)).status, 400);
    assert.equal((await act({ action: "org_reward", reward: "x" })).status, 400);
  });
  test("sales through their link show on their page and in the tab", async () => {
    const o = await add("Zawadi Events"), other = await add("Kevo Sounds");
    await sell(o.code, 2); await sell(o.code); await sell("");
    const { body } = await own(o);
    assert.deepEqual([body.org, body.name, body.tickets, body.orders, body.money], [true, "Zawadi Events", 3, 2, 3000]);
    assert.ok(!("board" in body) && !("reward" in body));
    assert.equal((await own(other)).body.tickets, 0);
    assert.equal((await view()).organizers.list.find(x => x.code === o.code).money, 3000);
  });
  test("they stay out of the marketers' tab, ranks and board", async () => {
    const o = await add("Zawadi Events");
    const mk = (await act({ action: "mk_add", name: "Akinyi" })).body, m = mk.marketers.list[0];
    await sell(o.code, 3); await sell(m.code);
    const d = await view();
    assert.deepEqual(d.marketers.list.map(x => [x.name, x.rank]), [["Akinyi", 1]]);
    const { body } = await byKey(m.key);
    assert.deepEqual([body.rank, body.of, body.board.length], [1, 1, 1]);
  });
  test("one with sales can be paused but not removed", async () => {
    const o = await add("Zawadi Events"), empty = await add("Kevo Sounds");
    await sell(o.code);
    assert.equal((await act({ action: "org_remove", code: o.code })).status, 400);
    assert.equal((await act({ action: "org_remove", code: empty.code })).status, 200);
    await act({ action: "org_edit", code: o.code, off: true });
    assert.equal((await sell(o.code)).status, 200); // still sells, just isn't counted
    assert.equal((await own(o)).body.tickets, 1);
  });
});

describe("organizer logins", () => {
  test("the welcome email has the message, a password link, the ticket link and the event", async () => {
    await act({ action: "org_welcome", text: "Karibu!\nCall Brian <b>any time</b>." });
    const o = await add("Zawadi Events");
    assert.equal(emails.length, 1);
    assert.equal(emails[0].to, "zawadi@example.com");
    for (const x of ["Karibu!\n", o.sent.link, "/act1/?m=" + o.code, "Early Bird: KSh 1,000", "2027"]) assert.ok(emails[0].text.includes(x), x);
    const used = await setPw(o.sent.link);
    assert.deepEqual([used.status, used.body.organizer.name, used.body.user], [200, "Zawadi Events", undefined]);
    assert.equal((await setPw(o.sent.link)).status, 410);
    assert.equal((await login("zawadi@example.com")).body.organizer.email, "zawadi@example.com");
    // Sent again after they have a password: no password link in it
    const again = (await act({ action: "org_invite", code: o.code })).body.sent;
    assert.equal(tokenIn(again.link), null);
    assert.equal((await login("zawadi@example.com")).status, 200);
  });
  test("an organizer login opens nothing that is for staff", async () => {
    const o = await add("Zawadi Events"), me = await cookieFor(o.uid);
    assert.equal((await adminPage(new Request("https://noctra.test/api", { headers: me }))).status, 401);
    for (const body of [{ action: "comp" }, { action: "settings" }, { action: "org_add", name: "X Y", email: "x@example.com" }, { action: "staff_add" }]) assert.equal((await post(admin, body, me)).status, 401, body.action);
    assert.equal((await page(new Request("https://noctra.test/api/tickets?admin=1", { headers: me }))).status, 401);
    const who = await (await accountGet(new Request("https://noctra.test/api/account", { headers: me }))).json();
    assert.deepEqual([who.user, who.organizer.name], [null, "Zawadi Events"]);
    assert.ok(!(await listStaff()).some(u => u.id === o.uid));
    assert.equal(await getStaff(o.uid), null);
    for (const action of ["staff_perms", "staff_password", "staff_link"]) assert.equal((await act({ action, id: o.uid, perms: ALL_PERMS, password: "taken over" })).status, 404, action);
    await (await sql()).execute("DELETE FROM users WHERE role != 'organizer'");
    assert.equal(await noStaffYet(), true); // an organizer doesn't count as the first admin
  });
  test("staff logins and strangers can't open an organizer's page", async () => {
    const o = await add("Zawadi Events");
    for (const headers of [{}, boss]) assert.equal((await page(new Request("https://noctra.test/api/tickets?organizer=1", { headers }))).status, 401);
    assert.deepEqual((await byKey(o.key)).body, { login: true });
  });
  test("emails: needed, valid, and one login each", async () => {
    for (const email of ["", "nope"]) assert.equal((await act({ action: "org_add", name: "Zawadi", email })).status, 400);
    await addStaff({ name: "Door", email: "door@example.com", password: "", perms: ["door"] });
    assert.equal((await act({ action: "org_add", name: "Zawadi", email: "Door@example.com" })).status, 409);
    assert.equal((await view()).organizers.list.length, 0);
    assert.equal(emails.length, 0);
  });
  test("a new email ends the old password, logins and links", async () => {
    const o = await add("Zawadi Events"); await setPw(o.sent.link);
    const me = await cookieFor(o.uid);
    const d = (await act({ action: "org_login", code: o.code, email: "new@example.com" })).body;
    assert.equal(emails.at(-1).to, "new@example.com");
    assert.equal((await login("zawadi@example.com")).status, 401);
    assert.equal((await login("new@example.com")).status, 401);
    assert.equal((await page(new Request("https://noctra.test/api/tickets?organizer=1", { headers: me }))).status, 401);
    assert.equal((await setPw(d.sent.link)).status, 200);
  });
  test("switched off or removed means logged out", async () => {
    const o = await add("Zawadi Events"); await setPw(o.sent.link);
    await act({ action: "org_login_off", code: o.code });
    assert.equal((await login("zawadi@example.com")).status, 401);
    assert.equal((await act({ action: "org_invite", code: o.code })).status, 409);
    await act({ action: "org_login_on", code: o.code });
    assert.equal((await login("zawadi@example.com")).status, 200);
    await act({ action: "org_remove", code: o.code });
    assert.equal((await login("zawadi@example.com")).status, 401);
    assert.ok((await add("Zawadi Events")).uid); // the email is free again
  });
  test("one added before logins existed can get one, and forgot password works", async () => {
    await putDoc("act1/marketers.json", { reward: "", list: [{ code: "ABCDEF", rnd: true, name: "Old One", key: "k".repeat(16), at: "2027-01-01", org: true }] }, true);
    assert.equal((await byKey("k".repeat(16))).body.name, "Old One"); // their private link works until then
    const d = (await act({ action: "org_login", code: "ABCDEF", email: "old@example.com" })).body;
    await setPw(d.sent.link);
    assert.equal((await getDoc("act1/marketers.json")).list[0].email, "old@example.com");
    emails.length = 0;
    const p = post(account, { action: "forgot", email: "old@example.com" });
    await new Promise(r => setImmediate(r));
    assert.equal((await p).status, 200);
    assert.match(emails[0].text, /organizer login[^]*\/organizer\/\?link=/);
  });
});
