// Organizers: added by an admin, each with a ticket link and a private page (api/_market.js).
import { test, describe, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { reset, post, payment, signed, loginAs } from "./helpers.js";
import { ALL_PERMS } from "../api/_db.js";
import { POST as webhook } from "../api/paystack-webhook.js";
import { GET as page } from "../api/tickets.js";
import { POST as admin, GET as adminPage } from "../api/act1-admin.js";

let boss;
beforeEach(async () => { await reset(); boss = await loginAs(...ALL_PERMS); });
const act = (body, who = boss) => post(admin, body, who);
const view = async (who = boss) => (await adminPage(new Request("https://noctra.test/api", { headers: who }))).json();
const own = async key => { const r = await page(new Request("https://noctra.test/api/tickets?mk=" + key)); return { status: r.status, body: await r.json() }; };
const sell = async (by, qty = 1) => { const tx = payment({ kes: 1000 * qty, items: [{ tier: "early", qty }] }); tx.metadata.act1.by = by; const raw = JSON.stringify({ event: "charge.success", data: tx }); return post(webhook, raw, signed(raw)); };
const add = async name => { const d = (await act({ action: "org_add", name })).body; return d.organizers.list.find(x => x.code === d.code); };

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
    const { body } = await own(o.key);
    assert.deepEqual([body.org, body.name, body.tickets, body.orders, body.money], [true, "Zawadi Events", 3, 2, 3000]);
    assert.ok(!("board" in body) && !("reward" in body));
    assert.equal((await own(other.key)).body.tickets, 0);
    assert.equal((await view()).organizers.list.find(x => x.code === o.code).money, 3000);
  });
  test("they stay out of the marketers' tab, ranks and board", async () => {
    const o = await add("Zawadi Events");
    const mk = (await act({ action: "mk_add", name: "Akinyi" })).body, m = mk.marketers.list[0];
    await sell(o.code, 3); await sell(m.code);
    const d = await view();
    assert.deepEqual(d.marketers.list.map(x => [x.name, x.rank]), [["Akinyi", 1]]);
    const { body } = await own(m.key);
    assert.deepEqual([body.rank, body.of, body.board.length], [1, 1, 1]);
  });
  test("one with sales can be paused but not removed; a new page link ends the old one", async () => {
    const o = await add("Zawadi Events"), empty = await add("Kevo Sounds");
    await sell(o.code);
    assert.equal((await act({ action: "org_remove", code: o.code })).status, 400);
    assert.equal((await act({ action: "org_remove", code: empty.code })).status, 200);
    await act({ action: "org_edit", code: o.code, off: true });
    assert.equal((await sell(o.code)).status, 200); // still sells, just isn't counted
    const r = await act({ action: "org_newkey", code: o.code });
    assert.equal((await own(o.key)).status, 404);
    assert.equal((await own(r.body.organizers.list[0].key)).body.tickets, 1);
  });
});
