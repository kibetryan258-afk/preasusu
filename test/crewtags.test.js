// The crew tag emails: admin tags show the NOCTRA logo, the name and the Act One details, never the role or code.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { reset, post, loginAs, emails } from "./helpers.js";
import { ALL_PERMS } from "../api/_db.js";
import { POST as admin } from "../api/act1-admin.js";

let boss;
beforeEach(async () => { await reset(); boss = await loginAs(...ALL_PERMS); });
const tag = async role => {
  const code = (await post(admin, { action: "crew_add", name: "Wanjiru Kamau", role, email: "w@example.com" }, boss)).body.codes[0];
  assert.equal((await post(admin, { action: "crew_email", code }, boss)).status, 200);
  return { code, ...emails.at(-1) };
};

test("an admin's tag has the logo, the name and the Act One details, but no role or code", async () => {
  const m = await tag("Admin");
  assert.match(m.html, /src="https:\/\/[^"]+\/icon-256\.png"/);
  for (const x of [m.html, m.text]) {
    assert.ok(x.includes("Wanjiru Kamau"));
    assert.ok(!/\badmin\b/i.test(x));
    assert.ok(!x.includes(m.code));
  }
  for (const x of ["ACT ONE", "17 APRIL 2027", "NAIROBI", "NOCTRA MANAGEMENT"]) assert.ok(m.html.includes(x), x);
  assert.ok(!m.html.includes("QR code"));
});
test("other crew keep their role, code and QR", async () => {
  const m = await tag("Security");
  for (const x of ["SECURITY", m.code, "ACT ONE", "QR code for crew pass"]) assert.ok(m.html.includes(x), x);
  assert.ok(m.text.includes("(Security)"));
  assert.ok(!/management/i.test(m.html));
});

const admins = (who = boss) => post(admin, { action: "crew_admins" }, who);
test("one button makes a tag for every admin, once, and emails nobody", async () => {
  const before = emails.length;
  await loginAs("door");
  const first = (await admins()).body;
  assert.equal(first.made.length, 1);
  assert.equal(first.tags.length, 1);
  const again = (await admins()).body;
  assert.deepEqual([again.made, again.tags], [[], first.tags]);
  assert.equal(emails.length, before);
});
test("an admin with another role's tag keeps it, and hand-made admin tags are included", async () => {
  const me = (await admins()).body.tags[0];
  await post(admin, { action: "crew_revoke", code: me.code }, boss);
  await post(admin, { action: "crew_add", name: me.name, role: "Production" }, boss);
  await post(admin, { action: "crew_add", name: "Cleon", role: "Admin" }, boss);
  const { tags, made, other } = (await admins()).body;
  assert.deepEqual([tags.map(t => t.name), made, other], [["Cleon"], [], [{ name: me.name, role: "Production" }]]);
});
test("making them needs both Crew passes and Staff logins", async () => {
  assert.equal((await admins(await loginAs("crew"))).status, 403);
  assert.equal((await admins(await loginAs("staff"))).status, 403);
});
