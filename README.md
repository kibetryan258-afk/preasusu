# NOCTRA

Home page and shop (`index.html`), shop orders page (`admin.html`), Act 1 ticket site (`act1/`), staff pages (`act1/admin/`, `act1/door/`, `staff/`) and the API (`api/`), deployed on Vercel.

The lookbook photos, logo and icons (`lookbook/`, `img/`, `icon-*.png`, `og.jpg`) are not in this repo yet; they are only in the Vercel deployment.

## Vercel environment variables

| Name | What it is |
| --- | --- |
| `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN` | The Turso database `noctranbo` (`libsql://noctranbo-kibetryan258-afk.aws-eu-west-1.turso.io`) and a token for it. Holds tickets, ticket orders, shop orders, crew passes, settings and staff logins. If these aren't set, the Vercel integration's `NOCTRA_TURSO_DATABASE_URL` / `NOCTRA_TURSO_AUTH_TOKEN` are used. |
| `PAYSTACK_SECRET_KEY` | Paystack secret key (`sk_live_…`). Checks payments and signs the webhook. |
| `GMAIL_APP_PASSWORD` | App password for noctranbo@gmail.com, so the server emails tickets. Without it, tickets are emailed from the buyer's browser with EmailJS. |
| `PHONE_SALT` | Secret mixed into the phone check on shop order tracking. Keep it the same once orders exist. |
| `GMAIL_USER`, `SITE_URL` | Optional: another sending address, another site address (default `https://noctra-nbo.vercel.app`). |

Paystack webhook URL: `https://noctra-nbo.vercel.app/api/paystack-webhook`.

## Staff logins

There is no master key: everyone logs in at `/staff/`. On a new database, `/staff/` shows **Create the first admin** until one login exists; do that straight after deploying. That admin then adds the rest of the crew in the admin page's Staff tab, ticking what each person can do. Shop orders (`/admin.html`) need **Shop orders** ticked. The old `ADMIN_KEY` variable is no longer used and can be deleted in Vercel.
