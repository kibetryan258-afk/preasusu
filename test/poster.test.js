// The home page poster: none by default, the removed one stays off, a new upload shows.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { reset } from "./helpers.js";
import { putDoc } from "../api/_db.js";
import { loadSite, savePoster, SITE_DEFAULTS } from "../api/_site.js";

beforeEach(reset);
const save = posterImage => putDoc("site/settings.json", { ...SITE_DEFAULTS, posterImage }, true);

test("no poster unless staff add one", async () => {
  assert.equal((await loadSite()).posterImage, "");
  await save("/api/site?poster=mxx7tlu7");
  assert.equal((await loadSite()).posterImage, "");
});
test("a new upload and the original poster still work", async () => {
  await savePoster("data:image/png;base64,iVBORw0KGgo=", "me");
  assert.match((await loadSite()).posterImage, /^\/api\/site\?poster=/);
  await savePoster("", "me");
  assert.equal((await loadSite()).posterImage, "/act1-poster.jpg");
});
