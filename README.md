# NOCTRA

Home page (`index.html`), Act 1 ticket site (`act1/`), staff pages (`act1/admin/`, `act1/door/`, `staff/`) and the API (`api/`), deployed on Vercel.

## Vercel environment variables

| Name | What it is |
| --- | --- |
| `NOCTRA_TURSO_DATABASE_URL`, `NOCTRA_TURSO_AUTH_TOKEN` | The Turso database (added by the Turso integration). Holds tickets, orders, crew passes, settings and staff logins. `TURSO_DATABASE_URL` / `TURSO_AUTH_TOKEN` also work. |
| `PAYSTACK_SECRET_KEY` | Paystack secret key (`sk_live_…`). Checks payments and signs the webhook. |
| `GMAIL_APP_PASSWORD` | App password for noctranbo@gmail.com, so the server emails tickets. Without it, tickets are emailed from the buyer's browser with EmailJS. |
| `GMAIL_USER`, `SITE_URL` | Optional: another sending address, another site address (default `https://noctra-nbo.vercel.app`). |

Paystack webhook URL: `https://noctra-nbo.vercel.app/api/paystack-webhook`.

## Staff logins

There is no master key: everyone logs in at `/staff/`. On a new database, `/staff/` shows **Create the first admin** until one login exists; do that straight after deploying. That admin then adds the rest of the crew in the admin page's Staff tab, ticking what each person can do. The old `ADMIN_KEY` variable is no longer used and can be deleted in Vercel.
