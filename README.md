# SkillSwap — Freelance Micro-Task Platform (Server)

Node.js + Express API for SkillSwap. The separate client repo is a Next.js website. It handles authentication, tasks, proposals, Stripe
payments, notifications and the three role dashboards (client, freelancer, admin).

**Live API link:** _add the deployed link here after deployment_
**Client repository:** `skillswap-client` (separate repo)

## Tech stack

- Node.js + Express
- MongoDB (Atlas) in production through `MONGODB_URI`
- JWT in an httpOnly cookie, bcrypt password hashing
- Stripe Checkout for payments
- Helmet, CORS and rate limiting on auth routes

## Run locally

```bash
npm install
npm start
```

The server runs on http://localhost:5000. Check it with
http://localhost:5000/api/health

On first start it adds starter data (admin, clients, freelancers, open tasks and
finished work with payment history) so the home page and dashboards are not empty.

### Local mode vs MongoDB mode

- If `MONGODB_URI` is **not** set, the server uses a local JSON file
  (`data/db.json`, gitignored). This is only for offline local testing.
- If `MONGODB_URI` **is** set, the server uses MongoDB Atlas. This is the
  production path.

To reset the data and add the starter data again:

```bash
npm run seed
```

Warning: the seed command clears existing SkillSwap data first. It works in both
modes — with `MONGODB_URI` set in `.env`, it seeds the Atlas `skillswap` database.

## Environment variables

Copy `.env.example` to `.env` and fill in the values. Never commit `.env`.

| Variable | What it is |
| --- | --- |
| `PORT` | Server port (5000 locally) |
| `CLIENT_URL` | Client site URL, used for CORS and Stripe redirects |
| `SERVER_URL` | This server's public URL, used for the Google callback |
| `JWT_SECRET` | Long random secret for signing login tokens |
| `MONGODB_URI` | Atlas connection string for the `skillswap` database |
| `MONGODB_DB` | Database name, `skillswap` |
| `STRIPE_SECRET_KEY` | Stripe secret key (test key first). Without it, a clearly labelled local test checkout is used so the flow can be tested offline |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | Enables Google login when both are set |

## MongoDB Atlas setup (one time)

Use a **separate database** for SkillSwap inside the existing Atlas account — do
not reuse another project's database.

1. Open MongoDB Atlas and select the existing cluster.
2. Go to **Database Access** → **Add New Database User**.
   - Username: `skillswap_app`
   - Password: generate a strong one and save it in a password manager
     (never in chat or GitHub).
   - Database User Privileges: **Specific Privileges** →
     `readWrite` on database `skillswap` only. Do not give access to other
     databases.
3. Go to **Network Access** and allow the IP that will run the server
   (for a hosted server like Render, follow that host's guidance; avoid opening
   `0.0.0.0/0` permanently if a narrower option exists).
4. Go to **Database** → **Connect** → **Drivers**, copy the connection string,
   and replace `<password>` with the `skillswap_app` password. Make sure the
   database in the string is `skillswap`, for example:
   `mongodb+srv://skillswap_app:<password>@<cluster>/skillswap?retryWrites=true&w=majority`
5. Put that string in the server `.env` as `MONGODB_URI` (locally and in the
   hosting provider's environment settings — never in GitHub).
6. Run `npm run seed` once to create the starter data and the admin account in
   Atlas, then start the server and check `/api/health` shows `"database":"mongodb"`.

## Stripe setup (one time)

1. Create a Stripe account and stay in **test mode** first.
2. Copy the test **secret key** into `.env` as `STRIPE_SECRET_KEY`.
3. Set `CLIENT_URL` to the real client URL so Stripe can redirect back after
   payment. The server verifies the Checkout session before marking a payment
   as paid.
4. Test with Stripe's test card `4242 4242 4242 4242`, any future date and any CVC.

Without a key, payment uses a local test checkout page that is clearly labelled
as simulated. It never pretends to be real Stripe.

## Google login setup (one time)

1. In Google Cloud Console, create an OAuth client (Web application).
2. Add the authorised redirect URI:
   `SERVER_URL/api/auth/google/callback` (locally:
   `http://localhost:5000/api/auth/google/callback`).
3. Put the client ID and secret in `.env`. The Google button then works for real;
   before that it shows an honest "not configured yet" message.

## Seeded accounts

Created by the seed script for testing. Change passwords before real use.

- **Admin:** `admin@skillswap.local` / `Admin@12345` (admin cannot be created
  from the register page; it is seeded in the database)
- **Client (test):** `tanvir@skillswap.local` / `Client@12345`
- **Freelancer (test):** `arif@skillswap.local` / `Freelancer@12345`

## Main API groups

- `/api/auth/*` — register, login, logout, current user, Google OAuth
- `/api/tasks` — browse (search/filter/sort/pagination), featured, details, create/edit/delete
- `/api/tasks/:id/proposals`, `/api/proposals/:id/accept|reject|withdraw`
- `/api/client/*`, `/api/freelancer/*`, `/api/admin/*` — role dashboards
- `/api/payments/checkout/:proposalId`, `/api/payments/verify`
- `/api/notifications` — list, mark read, mark all read

## Test

```bash
npm test
```

Runs an API smoke test on a test port with fresh starter data and walks through
the full flow: register, propose, accept, pay, submit work, approve, earnings,
notifications, admin block/unblock and role protection.

## Deployment notes

- Deploy on Render/Railway/Vercel with start command `npm start`.
- Set every environment variable in the host's dashboard, with `CLIENT_URL`
  pointing to the deployed client and `NODE_ENV=production`.
- Run `npm run seed` once against Atlas before the first real demo.
