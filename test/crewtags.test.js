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
