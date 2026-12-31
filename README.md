<div align="center">

# SkillSwap Server

### Freelance Micro-Task Platform — API

Node.js + Express API for authentication, tasks, proposals, payments, reviews, notifications, and role dashboards.

[![Live API](https://img.shields.io/badge/Live_API-Health_Check-14532d?style=for-the-badge)](https://skillswap-server-kohl.vercel.app/api/health)
[![Node.js](https://img.shields.io/badge/Node.js-Express-339933?style=for-the-badge&logo=node.js&logoColor=white)](https://expressjs.com)
[![MongoDB](https://img.shields.io/badge/MongoDB-Atlas-47a248?style=for-the-badge&logo=mongodb&logoColor=white)](https://www.mongodb.com/atlas)

**Live API:** https://skillswap-server-kohl.vercel.app  
**Health:** https://skillswap-server-kohl.vercel.app/api/health  
**Client repo:** https://github.com/kazikomol/skillswap-client

</div>

---

## About

This server powers SkillSwap, a freelance micro-task marketplace where clients post small tasks, freelancers propose and deliver work, and payment is released after client approval.

## Key Features

- JWT authentication in an httpOnly cookie
- Email/password login with bcrypt password hashing
- Google OAuth login; new Google users join as Client
- Role protection for Client, Freelancer, and Admin
- Tasks, proposals, payments, reviews, notifications, and freelancer profiles
- Stripe Checkout with `/api/confirm-session` verification
- Search, category filtering, and server-side pagination for tasks
- Blocked-user enforcement, rate limiting, Helmet, strict CORS, and input validation
- MongoDB Atlas in production

## Tech Stack

| Area | Technology |
| --- | --- |
| Runtime | Node.js |
| Framework | Express |
| Database | MongoDB Atlas |
| Auth | JWT + bcrypt + Google OAuth |
| Payments | Stripe Checkout |
| Security | Helmet, CORS, rate limiting |
| Deployment | Vercel |

## npm Packages

- `express`
- `mongodb`
- `jsonwebtoken`, `bcryptjs`
- `stripe`
- `cors`, `helmet`, `express-rate-limit`
- `dotenv`

## Run Locally

```bash
npm install
npm start
```

Server: http://localhost:5000  
Health check: http://localhost:5000/api/health

## Environment Variables

Copy `.env.example` to `.env`. Never commit `.env`.

| Variable | Purpose |
| --- | --- |
| `PORT` | Local server port |
| `CLIENT_URL` | Client site URL for CORS and Stripe redirects |
| `SERVER_URL` | Public server URL for Google callback |
| `JWT_SECRET` | Long random secret for signing login tokens |
| `MONGODB_URI` | MongoDB Atlas connection string |
| `MONGODB_DB` | Database name, `skillswap` |
| `STRIPE_SECRET_KEY` | Stripe test secret key |
| `STRIPE_WEBHOOK_SECRET` | Optional Stripe webhook signing secret |
| `GOOGLE_CLIENT_ID` | Google OAuth client ID |
| `GOOGLE_CLIENT_SECRET` | Google OAuth client secret |
| `NODE_ENV` | `production` when deployed |

## Test Accounts

> Change passwords before real use.

| Role | Email | Password |
| --- | --- | --- |
| Admin | `admin@skillswap.local` | `Admin@12345` |
| Client | `tanvir@skillswap.local` | `Client@12345` |
| Freelancer | `arif@skillswap.local` | `Freelancer@12345` |

## Deployment

Deployed on **Vercel** as a serverless Express API. Production environment variables are set in Vercel, with MongoDB Atlas, Stripe test mode, and Google OAuth connected.

# skillswap-server
