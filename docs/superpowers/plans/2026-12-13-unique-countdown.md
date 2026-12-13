# Unique countdown site: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the pre-April NOCTRA page unique: a constellation that draws itself night by night, a visible live-sky line, a real "reason" section, and a claimable star for newsletter sign-ups.

**Architecture:** Everything stays in the single `index.html` (inline CSS + JS), reusing the hero constellation SVG, `sunTimes()`, the countdown IIFE and the FormSubmit newsletter handler. Checked by a Playwright script with a fake clock.

**Tech Stack:** HTML/CSS/vanilla JS; Playwright (pre-installed) for checks; Vercel deploy via the build that downloads `index.html` at a commit and checks its SHA-1.

**Spec:** `docs/superpowers/specs/2026-12-13-unique-countdown-design.md`

## Global Constraints
- Count runs from `2026-12-01T00:00:00+03:00` to `2027-04-01T00:00:00+03:00`: 121 nights; night n = floor((now − start) / 1 day) + 1, clamped to 1..121, always in Nairobi time (UTC+3), whatever the visitor's time zone.
- Night line copy: `Night 13 of 121 · the mark draws itself one night at a time.`
- No clothes, prices or shop links; no new colours or fonts; no fake numbers.
- Section logo copies (`.sec-logo`) must not carry the progress layer.
- `prefers-reduced-motion`: no pulsing; mark shown in its current state.

## Review Focus
1. Visitor in another time zone (e.g. New York) must see the same night number as Nairobi → test with `timezoneId: "America/New_York"`.
2. Browser storage blocked (private mode) → sign-up still thanks the visitor, no crash, no star.
3. Newsletter request fails → no star is created, error message shown.
4. Phone at 390×844 → no sideways scroll; the star label never runs off-screen; countdown and both new lines fit on the first screen.
5. On or after 1 April 2027 → all 13 stars lit, centre star burst, text "April is here".

---

### Task 1: Checks script (written first, fails now)
**Files:** Create `<scratchpad>/unique.test.js`
- [ ] Load local `index.html` (CDN requests aborted) with `page.clock.setFixedTime`, and assert:
  - at `2026-12-13T21:14:00+03:00` (tz New York): `#cdNight` text = `Night 13 of 121 · the mark draws itself one night at a time.`; `.hero .constel.prog`; `.hero .constel .pts circle.lit` count = 2; `.hero .constel .now` count = 2; no `.sec-logo .ghost, .sec-logo .now`, no `.sec-logo.prog`; `#nightClock` contains `21:14` and `night`.
  - at `2026-12-13T14:00:00+03:00`: `#nightClock` contains `night falls at`.
  - at `2027-03-31T12:00:00+03:00`: `Night 121 of 121`, 13 lit, no `.done`.
  - at `2027-04-01T00:00:05+03:00`: `.hero .constel.done`, `.vol` = `April is here`.
  - `#story h2` = `Every drop carries a reason.`; `#story` contains `sickle cell`; pillars contain `Teen-founded`.
  - sign-up with FormSubmit mocked `{"success":"true"}` → `.mystar` in `#hero`, `localStorage["noctra-my-star"]` set; after reload `.mystar` still present. Mocked HTTP 500 → no `.mystar`. Storage throwing → thank-you text, no error.
  - phone 390×844: `scrollWidth <= clientWidth`; `.mystar` box inside viewport; `#cdNight` and `.cd-live` bottoms < 844.
  - zero page errors.
- [ ] Run `node unique.test.js` → FAIL on the first assertion.

### Task 2: Night-by-night constellation + night line
**Files:** Modify `index.html` (hero markup, CSS near `.constel`, countdown IIFE, logo-clone IIFE)
- [ ] Add `<p class="cd-night" id="cdNight">` after `#countdown`.
- [ ] Add CSS: `.constel .ghost, .constel .now {display:none}`; under `.hero .constel.prog`: ghost outline visible, `.ln` uses `stroke-dashoffset: var(--off)` with transition, dim `.pts circle`, bright `circle.lit` (`filter:url(#cglow)`), spark/halo hidden until `.done` (reuse `sspark`/`sglint`/`shalo`), pulsing `.now`.
- [ ] JS `drawNights(night: number, done: boolean): void` in the countdown IIFE: build ghost + two `.now` groups once; route = outer horn (`.ln.a`) then inner stroke (`.ln.b`), d = night/121 × (La + Lb); set `--off` per path; light each circle whose nearest-point route distance ≤ d; place `.now` at the leading point on both sides. Re-run when the night number changes.
- [ ] Logo-clone IIFE: strip `.ghost, .now` and class `prog`/`done` from each copy.
- [ ] Run checks → constellation asserts pass. Commit.

### Task 3: Live sky line
- [ ] Add `<p class="cd-live"><span class="live"><i></i>Live sky over Nairobi</span> <span id="nightClock"></span></p>` after `#cdNight`; style small, steel, pulsing brass dot.
- [ ] Rewrite the three `clock.textContent` strings: night `· HH:MM · night has fallen`; golden hour `· HH:MM · golden hour · dark in Xm`; day `· HH:MM · night falls at HH:MM`.
- [ ] Run checks → clock asserts pass. Commit.

### Task 4: The reason section
- [ ] Replace `#story` copy: kicker `The reason`; h2 `Every drop carries a reason.`; lead (brand's own words + "from Nairobi"); one-line sickle cell explanation; brand's "Beyond fashion…" line; pillars `Teen-founded / Built on purpose and vision`, `Sickle cell / Awareness in every drop`, `Nairobi / Made for the night`.
- [ ] Run checks → story asserts pass. Commit.

### Task 5: Claim a star
- [ ] Newsletter copy: add `Join, and a star in the sky above the countdown becomes yours.`; button `Claim your star`.
- [ ] JS `showMyStar(s: {u:number, v:number}): void` adds `.mystar` (`--u`, `--v`) to `#hero`; on load read `localStorage["noctra-my-star"]`; on sign-up success create one if none, save, show, and say `You’re on the list. Your star is now in the sky above the countdown.` with a `See your star` link to `#top`. All storage in try/catch.
- [ ] CSS position: desktop `left: calc(56% + u·30%)`, `top: calc(5% + v·8%)`; phones `left: calc(52% + u·22%)`, `top: calc(1.5% + v·5%)`.
- [ ] Run checks → all pass. Commit.

### Task 6: Phone check, ship, verify live
- [ ] Screenshots at 390×844 (night and day) and 1280×800; look at them.
- [ ] Push branch; deploy to production with `fetch-index.mjs` COMMIT/SHA1 updated; verify live `/` is byte-identical to the commit's `index.html`, `/api/track` 405, `/admin.html` 200.
