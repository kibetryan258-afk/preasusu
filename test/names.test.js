// Admins choose the name they go by after logging in (action "name" in api/account.js).
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { reset, post, loginAs } from "./helpers.js";
import { ALL_PERMS, addStaff, listStaff, newToken } from "../api/_db.js";
import { POST as account, GET as accountGet } from "../api/account.js";
import { POST as admin, GET as adminPage } from "../api/act1-admin.js";

let boss;
beforeEach(async () => { await reset(); boss = await loginAs(...ALL_PERMS); });
const choose = (name, who = boss) => post(account, { action: "name", name }, who);
const me = async (who = boss) => (await (await accountGet(new Request("https://noctra.test/api/account", { headers: who }))).json()).user;
const view = async (who = boss) => (await adminPage(new Request("https://noctra.test/api", { headers: who }))).json();

test("an admin is asked once, and the name is used everywhere", async () => {
  assert.equal((await me()).askName, true);
  assert.equal((await view()).me.askName, true);
  const r = await choose("  Cleon   K ");
  assert.deepEqual([r.status, r.body.user.name, r.body.user.askName], [200, "Cleon K", false]);
  assert.deepEqual([(await me()).name, (await me()).askName], ["Cleon K", false]);
  const v = await view();
  assert.deepEqual([v.me.name, v.me.askName], ["Cleon K", false]);
});
test("it changes on their crew tag, and nobody else's", async () => {
  await post(admin, { action: "crew_add", name: "Otieno", role: "Security", email: "o@example.com" }, boss);
  await post(admin, { action: "crew_admins" }, boss);
  await choose("Cleon");
  assert.deepEqual((await view()).crew.map(c => c.name).sort(), ["Cleon", "Otieno"]);
  const again = (await post(admin, { action: "crew_admins" }, boss)).body; // no second tag under the new name
  assert.deepEqual([again.made, again.tags.map(t => t.name)], [[], ["Cleon"]]);
});
test("two people can't share a name, and it has to fit", async () => {
  await addStaff({ name: "Cleon", email: "c@example.com", password: "", perms: ["door"] });
  assert.equal((await choose("cleon")).status, 409);
  for (const bad of ["", " ", "C", "x".repeat(41)]) assert.equal((await choose(bad)).status, 400, bad);
  assert.equal((await me()).askName, true);
});
test("only admins choose; other staff and strangers can't", async () => {
  const door = await loginAs("door");
  assert.equal((await me(door)).askName, false);
  assert.equal((await choose("Boss", door)).status, 403);
  assert.equal((await choose("Boss", {})).status, 401);
});
test("a new admin is asked after picking a password, but not again at the next login", async () => {
  const id = await addStaff({ name: "Fidel Work", email: "f@example.com", password: "", perms: ALL_PERMS });
  const used = await post(account, { action: "link_use", token: await newToken(id, "invite", 6e5), password: "a new password" });
  assert.equal(used.body.user.askName, true);
  const login = () => post(account, { action: "login", email: "f@example.com", password: "a new password" });
  const r = await login();
  assert.equal(r.body.user.askName, true);
  const { sql } = await import("../api/_db.js");
  await (await sql()).execute({ sql: "UPDATE users SET named_at = 'x' WHERE id = ?", args: [id] });
  assert.equal((await login()).body.user.askName, false);
  const reset2 = await post(account, { action: "link_use", token: await newToken(id, "reset", 6e5), password: "a new password" });
  assert.equal(reset2.body.user.askName, false);
  assert.ok((await listStaff()).some(u => u.name === "Fidel Work"));
});
