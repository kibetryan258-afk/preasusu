# Make the NOCTRA countdown site unique: design

Approved by the owner on 2026-12-13 ("yes do it and put it live and check phone display").

## Why
Before April 2027 the site shows only the countdown, the brand section, the newsletter and the footer, and it looks
like many other brand sites. The owner wants it to feel unique. The site already has a live Nairobi sky (sunset glow,
stars after dark), but nothing tells visitors that, and the brand's strongest story (sickle cell awareness) was hidden
together with the clothes.

## Goals
1. **The mark draws itself one night at a time.** The NOCTRA constellation behind the countdown shows how far we are
   from 1 April 2027. A faint outline of the whole mark is always there. The bright part grows night by night from the
   horn tips down to the point; each star lights up as the line reaches it; a small pulsing "tonight" star sits at the
   leading edge. The centre star bursts in only on 1 April. A line under the countdown reads
   "Night 13 of 121 · the mark draws itself one night at a time."
2. **Show the live sky.** A small line under the countdown: a pulsing dot, "Live sky", Nairobi time and what the sky is
   doing (night / golden hour / when night falls).
3. **The real reason.** The brand section leads with sickle cell awareness, in the brand's own words, with a short,
   accurate one-line explanation of sickle cell. The generic Premium / Limited / Direct row becomes three true facts
   (teen-founded, a reason in every drop, from Nairobi).
4. **Claim a star.** After a successful newsletter signup, the visitor's own star (with a small "your star" label)
   appears in the sky above the countdown, and stays there on that device (saved in the browser). The thank-you message
   says so and links up to it.

## Non-goals / anti-goals
- No clothes, prices or shop links (the clothes stay hidden until April).
- No new colours or fonts; it must still look like NOCTRA.
- No fake numbers (no made-up member counts or star numbers).
- Must not crowd the countdown on phones.

## Calls made by the builder (owner can change)
- Count starts 1 December 2026 00:00 Nairobi time, so there are 121 nights to 1 April 2027 and the mark is already
  partly drawn on launch.
- The progress mark is only in the first section; the logo copies in other sections stay as they are.
- With "reduce motion" on, nothing pulses; the mark is shown in its current state.

## Approaches considered
- **Chosen: edit the single `index.html`** in place (inline CSS and JS, as the site already is), reusing the existing
  constellation SVG, the Nairobi sunset maths, and the newsletter form. Then deploy it the same way as the last
  release (Vercel build that downloads this commit's `index.html` and checks its checksum).
- A separate page or a framework rebuild: rejected, far more work and risk for no gain on a one-page teaser.
