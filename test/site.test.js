// The home page wording: old built-in lines are swapped for the plainer ones, staff's own words are kept.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { reset } from "./helpers.js";
import { putDoc } from "../api/_db.js";
import { loadSite, saveSite, SITE_DEFAULTS } from "../api/_site.js";

beforeEach(reset);

test("old built-in lines are replaced, staff's own lines stay", async () => {
  await putDoc("site/settings.json", { ...SITE_DEFAULTS, storyTitle: "Every night carries a reason.", storyKicker: "The reason", pillar1Title: "Teen-founded", joinButton: "Claim your star", joinTitle: "Our own words" }, true);
  const s = await loadSite();
  assert.deepEqual([s.storyTitle, s.storyKicker, s.pillar1Title, s.joinButton, s.joinTitle], ["Why we do this", "", "", "Join", "Our own words"]);
});
test("staff can still fill in the lines that start empty", async () => {
  await saveSite({ storyKicker: "Our cause", pillar1Title: "Since 2026" }, "me");
  const s = await loadSite();
  assert.deepEqual([s.storyKicker, s.pillar1Title], ["Our cause", "Since 2026"]);
});
