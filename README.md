# NOCTRA

Home page for the next event, Act 1 (`index.html`), Act 1 ticket site (`act1/`), staff pages (`act1/admin/`, `act1/door/`, `staff/`) and the API (`api/`), deployed on Vercel.

The icons are `icon-*.png`. `img/` holds the old logo, which no page uses now. An older share image, `og.jpg`, is only in the Vercel deployment; no page uses it.

## Vercel environment variables

| Name | What it is |
| --- | --- |
| `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN` | The Turso database `noctranbo` (`libsql://noctranbo-kibetryan258-afk.aws-eu-west-1.turso.io`) and a token for it. Holds tickets, ticket orders, crew passes, settings, the home page text and staff logins. If these aren't set, the Vercel integration's `NOCTRA_TURSO_DATABASE_URL` / `NOCTRA_TURSO_AUTH_TOKEN` are used. |
| `PAYSTACK_SECRET_KEY` | Paystack secret key (`sk_live_…`). Checks payments and signs the webhook. |
| `BREVO_API_KEY` | Brevo (brevo.com) emails tickets and crew passes, free up to 300 a day. Add and confirm the sending address under Brevo > Senders first. No website domain needed. |
| `RESEND_API_KEY`, `RESEND_FROM` | Resend (resend.com), free up to 100 a day. `RESEND_FROM` like `NOCTRA <tickets@yourdomain>`: needs a domain you own, checked in Resend. |
| `GMAIL_APP_PASSWORD` | App password for noctranbo@gmail.com, about 500 emails a day. |
| `SETUP_CODE` | Only needed to make the first admin on an empty database: 8 or more characters you make up, typed on `/staff/`. Delete it afterwards. |
| `MAIL_FROM`, `GMAIL_USER`, `MAIL_ORDER`, `SITE_URL` | Optional: the sending address for Brevo and replies (default noctranbo@gmail.com); another Gmail account; the order services are tried in (default `brevo,resend,gmail`); another site address. |

Every email tries the services that are set up, in order, and moves on to the next if one fails. The admin page shows them at the top (for example "Email: Brevo → Gmail"). If none works, nothing is emailed: buyers see their tickets on the page and are told to take a screenshot.

Paystack webhook URL: `https://noctra-nbo.vercel.app/api/paystack-webhook`. It also hears about refunds and disputes: the order is marked on the admin page, and its tickets keep working until someone cancels them there.

Closing ticket sales (admin page, **Site** tab) is enforced by the server. Payments made in the first 15 minutes after closing still get tickets, because those buyers were already paying; later ones are kept as **Needs a refund**.

## Promo codes

Made on the admin page, **Settings** tab, by anyone with **Ticket settings** access. A code takes a percent or an amount in shillings off each ticket, and can have an end date and a limit on how many orders use it. The lowest price is KSh 10 a ticket; free tickets are made with **+ Guest ticket**. The server works out the discount (`api/_promo.js`) and checks it against what was paid. A code that ends, runs out or is switched off still counts for payments made in the next 15 minutes, so nobody mid-payment is charged without getting tickets; a limited code can go over its limit that way by a tenth of the limit, at least 1 and at most 5 orders. Anyone past that who already paid is kept as **Needs a refund**.

## Run it on your computer

Needs [Node.js 22](https://nodejs.org). On Windows, double-click `start-windows.bat`. Otherwise: `npm ci`, then `npm run dev`, then open http://localhost:3000. The terminal shows the admin login. It uses its own database file (`local.db`; delete it to start fresh), pretend payments and sends no emails, so nothing reaches the live site.

## Tests

`npm ci`, then `npm test`. The tests cover payments, promo codes, ticket transfers, door check-in and abuse such as password guessing (`test/`). They use a throwaway database file and fake Paystack and email services, so they never touch the live ones.

## Admin tags

**Crew → Make admin tags (PDF)** makes a tag for every admin login without one (nobody is emailed) and downloads all the admin tags, nine to an A4 page. It's drawn by `act1/lib/admintags.js`, which copies the `.tag.admin` design in `act1/admin/tags/`: change both together.

## Sales chart

The admin page's **Overview** tab shows paid tickets or money per Nairobi day (per week once "All" covers more than 60 days). Guest, test and cancelled tickets are left out, so the money adds up to Revenue. Staff with **Ticket settings** can set a target (saved in `act1/target.json`). "On track" means the last 7 days' average is enough to reach it by the "Doors open at" day in the Site tab.

## Organizers

Full admins add organizers in the admin page's Organizers tab. Each one gets a login (role `organizer` in the `users` table) and a welcome email, and sees only their own sales at `/organizer/`. They are not staff: `currentUser` never returns them, so staff pages and actions refuse them.

## Staff logins

There is no master key: everyone logs in at `/staff/`. On a new database, `/staff/` shows **Create the first admin** until one login exists. It asks for the `SETUP_CODE` set in Vercel. That admin then adds the rest of the crew in the admin page's Staff tab, ticking what each person can do. Nobody can give access they don't have themselves, or change the login of someone with more access than theirs. Adding someone sends them an invite email with a link to pick their own password (the link also shows on screen to send by WhatsApp; it works for 7 days, once). Anyone who forgets their password presses **Forgot password?** on `/staff/` and gets a reset link by email (works for 1 hour), or an admin presses **Send reset link** on their card. New people can also press **New? Ask to join** on `/staff/`: the request shows under **Asked to join** in the Staff tab (and people with Staff logins access get an email). **Approve** sends them the invite email; **Decline** removes the request. Nobody can log in until someone approves them. **Staff log** in the Staff tab shows who changed what on the admin page. Every word on the home page, the countdown and which sections show are edited in the admin page's **Site** tab (needs **Main website** ticked). The old `ADMIN_KEY` variable is no longer used and can be deleted in Vercel.

### Lineup photos on the NOCTRA background
When you add a photo in Admin > Lineup, the admin page cuts the person out and puts them on the NOCTRA night background (red glow, stars). This runs in your browser; the photo isn't sent anywhere else. If no person is found, the photo gets a dark NOCTRA colour wash instead. Untick "Put new photos on the NOCTRA background" to upload photos as they are. The cut-out uses Google's MediaPipe selfie segmenter (Apache 2.0), kept in `act1/lib/mp/`.
