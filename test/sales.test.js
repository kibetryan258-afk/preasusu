// The sales target behind the chart on the admin page's Overview tab.
import { test, describe, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { reset, post, loginAs, getDoc } from "./helpers.js";
import { ALL_PERMS } from "../api/_db.js";
import { POST as admin, GET as adminPage } from "../api/act1-admin.js";

let boss;
beforeEach(async () => { await reset(); boss = await loginAs(...ALL_PERMS); });
const set = (target, who = boss) => post(admin, { action: "sales_target", target }, who);
const view = async who => (await adminPage(new Request("https://noctra.test/api", { headers: who }))).json();

describe("the sales target", () => {
  test("is saved, shown with the event day, and can be removed", async () => {
    assert.equal((await view(boss)).sales.target, null);
    assert.equal((await set("500")).body.target, 500);
    const { sales } = await view(boss);
    assert.equal(sales.target, 500);
    assert.ok(Date.parse(sales.eventAt) > 0);
    assert.equal((await set("")).body.target, null);
    assert.equal((await view(boss)).sales.target, null);
  });
  test("must be a whole number from 1 to 100,000", async () => {
    for (const bad of ["-1", "1.5", "lots", "100001"]) assert.equal((await set(bad)).status, 400, bad);
  });
  test("leaves prices and the ticket settings alone", async () => {
    const before = (await view(boss)).summary.tiers;
    await set("500");
    assert.deepEqual((await view(boss)).summary.tiers, before);
    assert.equal(await getDoc("act1/settings.json"), null);
  });
  test("needs Ticket settings to change, and order access to see", async () => {
    await set("500");
    const finder = await loginAs("find"), crew = await loginAs("crew");
    assert.equal((await set("9", finder)).status, 403);
    assert.equal((await view(finder)).sales.target, 500);
    assert.equal((await view(crew)).sales, null);
  });
});
