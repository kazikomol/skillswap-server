# SkillSwap — Freelance Micro-Task Platform (Server)

Node.js + Express API for SkillSwap. The separate client repo is a Next.js website. It handles authentication, tasks, proposals, Stripe
payments, notifications and the three role dashboards (client, freelancer, admin).

**Purpose:** API for SkillSwap, a freelance micro-task marketplace where
clients post small tasks, freelancers propose and deliver work, and payment
is released after client approval.

**Live API link:** https://skillswap-server-kohl.vercel.app
**Client repository:** `skillswap-client` (separate repo)

## Key features

- JWT auth in httpOnly cookie, role protection, blocked-user rule
- Tasks, proposals, payments, reviews, notifications, freelancer profiles
- Stripe Checkout with server `/confirm-session` verification
- Google OAuth (new Google users join as Client)
- MongoDB Atlas in production; seed data with USD budgets and reviews

## npm packages used

- `express` — API server
- `mongodb` — MongoDB Atlas driver
- `jsonwebtoken`, `bcryptjs` — JWT login and password hashing
- `stripe` — Stripe Checkout payments
- `cors`, `helmet`, `express-rate-limit` — security
- `dotenv` — environment variables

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
| `STRIPE_WEBHOOK_SECRET` | Optional. Signing secret for the Stripe webhook endpoint |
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
5. Optional but recommended: in Stripe, add a webhook endpoint
   `SERVER_URL/api/payments/webhook` for the `checkout.session.completed`
   event and put its signing secret in `.env` as `STRIPE_WEBHOOK_SECRET`.
   The server verifies the signature before marking any payment as paid.

Without a key, payment uses a local test checkout page that is clearly labelled
as simulated. It never pretends to be real Stripe.

## Google login setup (one time)

Use your own Google account, in your own browser. Never send the client secret
to anyone or commit it to GitHub.

1. Open Google Cloud Console and create or select a project for SkillSwap.
2. Go to **APIs & Services → OAuth consent screen**: choose External, fill the
   app name (SkillSwap) and your support email, and save. While the app is in
   testing mode, add your own Google email as a test user.
3. Go to **APIs & Services → Credentials → Create credentials → OAuth client
   ID**, application type **Web application**.
4. Authorised JavaScript origin: your client site URL
   (locally `http://localhost:3000`).
5. Authorised redirect URI: `SERVER_URL/api/auth/google/callback`
   (locally `http://localhost:5000/api/auth/google/callback`; after deployment
   use the real server URL, for example
   `https://skillswap-server.onrender.com/api/auth/google/callback`).
6. Copy the client ID and client secret into the server `.env` as
   `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`, restart the server, and test
   the Google button. Before that it shows an honest "not configured yet"
   message and never fakes a login.

New Google users become Client or Freelancer only — the role chosen on the
register page is carried through the OAuth state, an existing account keeps
its own role, and Google can never create an admin. Blocked users are denied.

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
- `/api/payments/checkout/:proposalId`, `/api/confirm-session` (Stripe verification)
- `/api/notifications` — list, mark read, mark all read

## Test

```bash
npm test
```

Runs 50 API smoke checks on a test port with fresh starter data: the full
flow (register, propose, accept, pay, submit work, approve, earnings,
notifications, admin block/unblock) plus security checks (unauthenticated and
wrong-role access, editing another client's task, injection-style query
params, cross-origin CSRF attempt, unsafe URLs, double payment, blocked
login, httpOnly cookie with no token in the response body).

## Deployment notes

- Deploy on Render/Railway/Vercel with start command `npm start`.
- Set every environment variable in the host's dashboard, with `CLIENT_URL`
  pointing to the deployed client and `NODE_ENV=production`.
- Run `npm run seed` once against Atlas before the first real demo.

## Security

Implemented in code (this is a checklist, not a claim of being "100% secure"):

- Passwords hashed with bcrypt; JWT (HS256, 7 days) only in an httpOnly
  cookie — never in localStorage or the response body. Production cookie is
  `Secure; SameSite=None` for the separate client/server domains, localhost
  uses `SameSite=Lax`. Logout clears the cookie with the same flags.
  `JWT_SECRET` must be a long random value in production or the server
  refuses to start.
- Strict CORS: only `CLIENT_URL` (plus localhost outside production) may call
  the API with credentials. Mutating requests from a foreign `Origin` are
  rejected (CSRF guard), on top of the SameSite cookie.
- Helmet headers, `x-powered-by` off, JSON body size limit, rate limiting on
  the API and stricter limits on login/register.
- Input validation on every endpoint: types, length caps, budget/day ranges,
  category allow-list, http/https-only photo and submission URLs, and
  search/filter query params accepted only as plain strings.
- Role middleware plus ownership checks on tasks, proposals, payments,
  notifications and dashboards; blocked users cannot log in or use the API.
- Payment state machine: accept before pay, pay before submit, submit before
  approve, no double payment, paid tasks cannot be deleted. Stripe session
  amount/currency are verified, and the optional webhook verifies Stripe's
  signature.
- Generic login/register error messages, generic 500 responses without stack
  traces, secrets only in `.env` (gitignored) with `.env.example` as a guide.

Still depends on deployment: real `JWT_SECRET`, Atlas network access rules,
Stripe/Google keys, HTTPS on both domains, and changing seeded passwords.

# skillswap-server
