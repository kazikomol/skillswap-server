import express from "express";
import cors from "cors";
import helmet from "helmet";
import { rateLimit } from "express-rate-limit";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import Stripe from "stripe";
import crypto from "node:crypto";
import { store } from "./store.js";
import { seedIfEmpty } from "./seed.js";

const CATEGORIES = ["Design", "Writing", "Development", "Marketing", "Other"];
const JWT_SECRET = process.env.JWT_SECRET || "skillswap-local-dev-secret-change-me";
const CLIENT_URL = process.env.CLIENT_URL || "http://localhost:3000";
const IS_PROD = process.env.NODE_ENV === "production";
if (IS_PROD && (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32)) {
  throw new Error("JWT_SECRET must be set to a long random value in production.");
}
// Only the real client site may call the API with cookies. Localhost is
// allowed outside production so the Next.js site can run on this computer.
const ALLOWED_ORIGINS = IS_PROD
  ? [CLIENT_URL]
  : [CLIENT_URL, "http://localhost:3000", "http://127.0.0.1:3000"];
const stripe = process.env.STRIPE_SECRET_KEY ? new Stripe(process.env.STRIPE_SECRET_KEY) : null;

export const app = express();
let readyPromise = null;
export function ensureReady() {
  if (!readyPromise) {
    readyPromise = (async () => {
      const mode = await store.init();
      const seeded = await seedIfEmpty();
      return { mode, seeded };
    })();
  }
  return readyPromise;
}
app.use(async (req, res, next) => {
  try {
    await ensureReady();
    return next();
  } catch (err) {
    return next(err);
  }
});
app.disable("x-powered-by");
app.set("trust proxy", 1);
app.use(helmet({ crossOriginResourcePolicy: { policy: "same-site" } }));
// Stripe webhook needs the raw body for signature verification, so it is
// registered before the JSON parser (handler is defined further below).
app.post("/api/payments/webhook", express.raw({ type: "application/json", limit: "1mb" }), stripeWebhook);
app.use(express.json({ limit: "100kb" }));
app.use(
  cors({
    origin(origin, callback) {
      if (!origin || ALLOWED_ORIGINS.includes(origin)) return callback(null, true);
      return callback(new Error("Origin not allowed by CORS."));
    },
    credentials: true,
  })
);
// CSRF guard for cookie auth: a browser request that changes data must come
// from our own client site. (SameSite cookie below is the second layer.)
app.use("/api", (req, res, next) => {
  if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return next();
  const origin = req.headers.origin;
  if (origin && !ALLOWED_ORIGINS.includes(origin)) {
    return res.status(403).json({ message: "Request origin is not allowed." });
  }
  return next();
});
app.use("/api", rateLimit({ windowMs: 15 * 60 * 1000, max: 600, standardHeaders: true, legacyHeaders: false }));
app.use("/api/auth", rateLimit({ windowMs: 15 * 60 * 1000, max: 60, standardHeaders: true, legacyHeaders: false }));
const loginLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 20, standardHeaders: true, legacyHeaders: false });

const id = () => crypto.randomUUID();
const now = () => new Date().toISOString();

function publicUser(user) {
  if (!user) return null;
  const { password, ...rest } = user;
  return rest;
}

function signToken(user) {
  return jwt.sign({ sub: user.id, role: user.role }, JWT_SECRET, { expiresIn: "7d", algorithm: "HS256" });
}

// Production: client and server are on different domains, so the cookie
// needs SameSite=None + Secure. Localhost: Lax is enough and Secure would
// stop the cookie working over plain http.
const cookieOptions = {
  httpOnly: true,
  sameSite: IS_PROD ? "none" : "lax",
  secure: IS_PROD,
  path: "/",
  maxAge: 7 * 24 * 60 * 60 * 1000,
};

function setAuthCookie(res, user) {
  res.cookie("ss_token", signToken(user), cookieOptions);
}

function readToken(req) {
  const header = req.headers.authorization || "";
  if (header.startsWith("Bearer ")) return header.slice(7);
  const cookie = req.headers.cookie || "";
  const match = cookie.split(";").map((c) => c.trim()).find((c) => c.startsWith("ss_token="));
  return match ? decodeURIComponent(match.slice("ss_token=".length)) : null;
}

function requireAuth(req, res, next) {
  try {
    const payload = jwt.verify(readToken(req) || "", JWT_SECRET, { algorithms: ["HS256"] });
    const user = store.byId("users", payload.sub);
    if (!user) return res.status(401).json({ message: "Please log in again." });
    if (user.status === "blocked") return res.status(403).json({ message: "Your account has been blocked by the admin." });
    req.user = user;
    next();
  } catch {
    return res.status(401).json({ message: "Please log in to continue." });
  }
}

const requireRole = (...roles) => (req, res, next) => {
  if (!roles.includes(req.user.role)) {
    return res.status(403).json({ message: "You do not have access to this page." });
  }
  next();
};

async function notify(userId, type, message, taskId = null) {
  await store.insert("notifications", {
    id: id(), userId, type, message, taskId, isRead: false, createdAt: now(),
  });
}

function taskWithClient(task) {
  const client = store.byId("users", task.clientId);
  const proposalCount = store.find("proposals", (p) => p.taskId === task.id && p.status !== "Withdrawn").length;
  return { ...task, clientName: client ? client.name : "Unknown client", proposalCount };
}

const isEmail = (v) => typeof v === "string" && v.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);
const isSafeUrl = (v) => {
  if (typeof v !== "string" || v.length > 500) return false;
  try { return ["http:", "https:"].includes(new URL(v).protocol); } catch { return false; }
};
const cleanText = (v, max) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const queryText = (v, max = 100) => (typeof v === "string" ? v.slice(0, max) : "");


function freelancerSummary(user) {
  const reviews = store.find("reviews", (r) => r.revieweeId === user.id);
  const finishedJobs = store.find("tasks", (t) => t.status === "Completed" &&
    store.byId("proposals", t.acceptedProposalId || "")?.freelancerId === user.id).length;
  const totalEarnings = store.find("payments", (pay) => pay.freelancerId === user.id && pay.status === "released")
    .reduce((sum, pay) => sum + pay.amount, 0);
  return {
    id: user.id, name: user.name, email: user.email, photoURL: user.photoURL || "",
    skills: user.skills || [], bio: user.bio || "", hourlyRate: user.hourlyRate || 0,
    rating: reviews.length ? Math.round((reviews.reduce((sum, r) => sum + r.rating, 0) / reviews.length) * 10) / 10 : 0,
    reviewCount: reviews.length, finishedJobs, totalEarnings,
  };
}

// ---------- health ----------
app.get("/api/health", (req, res) => {
  res.json({ ok: true, service: "skillswap-server", database: store.mode, stripe: stripe ? "configured" : "local-test-checkout" });
});

// ---------- auth ----------
app.get("/api/auth/providers", (req, res) => {
  res.json({ google: Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET) });
});

app.post("/api/auth/register", async (req, res) => {
  const { name, email, photoURL, password, role, skills } = req.body || {};
  if (typeof name !== "string" || !name.trim() || name.trim().length > 80) return res.status(400).json({ message: "Please write your name." });
  if (!isEmail(email)) return res.status(400).json({ message: "Please write a valid email address." });
  if (typeof password !== "string" || password.length < 6 || password.length > 128 || !/[A-Z]/.test(password) || !/[a-z]/.test(password)) return res.status(400).json({ message: "Password must be at least 6 characters with 1 capital letter and 1 lowercase letter." });
  if (photoURL && !isSafeUrl(photoURL)) return res.status(400).json({ message: "Photo URL must start with http:// or https://." });
  if (!["client", "freelancer"].includes(role)) return res.status(400).json({ message: "Please choose Client or Freelancer." });
  const cleanEmail = email.trim().toLowerCase();
  if (store.findOne("users", (u) => u.email === cleanEmail)) {
    // Generic message on purpose: do not confirm which emails are registered.
    return res.status(400).json({ message: "We could not create the account with these details. If you already have an account, try logging in." });
  }
  const user = {
    id: id(), name: name.trim(), email: cleanEmail,
    password: bcrypt.hashSync(password, 10), role, status: "active",
    photoURL: photoURL?.trim() || "",
    bio: "", hourlyRate: 0,
    skills: Array.isArray(skills) ? skills.filter((s) => typeof s === "string").map((s) => s.trim().slice(0, 40)).filter(Boolean).slice(0, 8) : [],
    createdAt: now(),
  };
  await store.insert("users", user);
  setAuthCookie(res, user);
  res.status(201).json({ user: publicUser(user) });
});

app.post("/api/auth/login", loginLimiter, async (req, res) => {
  const { email, password } = req.body || {};
  const user = store.findOne("users", (u) => u.email === queryText(email, 254).trim().toLowerCase());
  // Compare against a dummy hash when the email is unknown, so response
  // timing does not reveal whether an account exists.
  const hash = user?.password || "$2a$10$invalidinvalidinvalidinvalidinvalidinvalidinvalidinv";
  const passwordOk = typeof password === "string" && password.length <= 128 && bcrypt.compareSync(password, hash);
  if (!user || !user.password || !passwordOk) {
    return res.status(401).json({ message: "Email or password is not correct." });
  }
  if (user.status === "blocked") {
    return res.status(403).json({ message: "Your account has been blocked by the admin. You cannot log in." });
  }
  setAuthCookie(res, user);
  res.json({ user: publicUser(user) });
});

app.post("/api/auth/logout", (req, res) => {
  res.clearCookie("ss_token", { ...cookieOptions, maxAge: undefined });
  res.json({ message: "Logged out." });
});

app.get("/api/auth/me", requireAuth, (req, res) => res.json({ user: publicUser(req.user) }));

// Google login is wired to real OAuth; it activates when the two env
// values are added. Without them the client shows an honest message.
app.get("/api/auth/google", (req, res) => {
  if (!process.env.GOOGLE_CLIENT_ID || !process.env.GOOGLE_CLIENT_SECRET) {
    return res.status(501).json({ message: "Google login is not configured yet. Please use email and password." });
  }
  // Assignment rule: new Google users are saved as Client. Freelancers
  // register through the email form and select the Freelancer option.
  const state = jwt.sign({ purpose: "google-oauth", nonce: crypto.randomUUID() }, JWT_SECRET, { expiresIn: "10m", algorithm: "HS256" });
  const params = new URLSearchParams({
    client_id: process.env.GOOGLE_CLIENT_ID,
    redirect_uri: `${process.env.SERVER_URL || "http://localhost:5000"}/api/auth/google/callback`,
    response_type: "code", scope: "openid email profile", state,
  });
  res.redirect(`https://accounts.google.com/o/oauth2/v2/auth?${params}`);
});

app.get("/api/auth/google/callback", async (req, res) => {
  try {
    const { code, state } = req.query;
    if (typeof code !== "string" || typeof state !== "string") throw new Error("Missing Google code/state");
    const { purpose } = jwt.verify(state, JWT_SECRET, { algorithms: ["HS256"] });
    if (purpose !== "google-oauth") throw new Error("Bad Google state");
    const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code, client_id: process.env.GOOGLE_CLIENT_ID,
        client_secret: process.env.GOOGLE_CLIENT_SECRET,
        redirect_uri: `${process.env.SERVER_URL || "http://localhost:5000"}/api/auth/google/callback`,
        grant_type: "authorization_code",
      }),
    });
    const tokens = await tokenRes.json();
    if (!tokens.access_token) throw new Error("Google token exchange failed");
    const profileRes = await fetch("https://www.googleapis.com/oauth2/v3/userinfo", {
      headers: { Authorization: `Bearer ${tokens.access_token}` },
    });
    const profile = await profileRes.json();
    // Only trust a verified Google email; never create an admin from Google.
    if (!profile.email || profile.email_verified !== true) throw new Error("Google email not verified");
    const googleEmail = String(profile.email).trim().toLowerCase();
    let user = store.findOne("users", (u) => u.email === googleEmail);
    if (!user) {
      user = {
        id: id(), name: cleanText(profile.name, 80) || "SkillSwap User", email: googleEmail, googleId: profile.sub || "",
        password: null, role: "client", status: "active", bio: "", hourlyRate: 0, photoURL: isSafeUrl(profile.picture || "") ? profile.picture : "",
        skills: [], createdAt: now(),
      };
      await store.insert("users", user);
    }
    if (user.status === "blocked") return res.redirect(`${CLIENT_URL}/login?error=blocked`);
    setAuthCookie(res, user);
    res.redirect(user.role === "client" ? `${CLIENT_URL}/` : `${CLIENT_URL}/dashboard/${user.role}`);
  } catch {
    res.redirect(`${CLIENT_URL}/login?error=google`);
  }
});

// ---------- public tasks ----------
app.get("/api/tasks/featured", (req, res) => {
  const tasks = store.find("tasks", (t) => t.status === "Open")
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
    .slice(0, 6).map(taskWithClient);
  res.json({ tasks });
});

app.get("/api/tasks", (req, res) => {
  const page = Math.max(1, parseInt(req.query.page) || 1);
  const limit = Math.min(24, Math.max(1, parseInt(req.query.limit) || 9));
  // Only plain strings are accepted here; objects like ?search[$gt]= are
  // ignored instead of reaching the data layer.
  const search = queryText(req.query.search).toLowerCase();
  const category = queryText(req.query.category, 40);
  const sort = queryText(req.query.sort, 20) || "newest";
  let tasks = store.find("tasks", (t) => t.status === "Open");
  if (search) tasks = tasks.filter((t) => t.title.toLowerCase().includes(search));
  if (category && CATEGORIES.includes(category)) tasks = tasks.filter((t) => t.category === category);
  const sorters = {
    newest: (a, b) => new Date(b.createdAt) - new Date(a.createdAt),
    "budget-high": (a, b) => b.budget - a.budget,
    "budget-low": (a, b) => a.budget - b.budget,
    deadline: (a, b) => new Date(a.deadline) - new Date(b.deadline),
  };
  tasks.sort(sorters[sort] || sorters.newest);
  const total = tasks.length;
  const paged = tasks.slice((page - 1) * limit, page * limit).map(taskWithClient);
  res.json({ tasks: paged, page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) });
});

app.get("/api/freelancers/top", (req, res) => {
  const freelancers = store.find("users", (u) => u.role === "freelancer" && u.status === "active")
    .map(freelancerSummary)
    .sort((a, b) => b.totalEarnings - a.totalEarnings || b.rating - a.rating)
    .slice(0, 6);
  res.json({ freelancers });
});

app.get("/api/freelancers", (req, res) => {
  const search = queryText(req.query.search).toLowerCase();
  let freelancers = store.find("users", (u) => u.role === "freelancer" && u.status === "active").map(freelancerSummary);
  if (search) freelancers = freelancers.filter((f) => f.name.toLowerCase().includes(search) || f.skills.join(" ").toLowerCase().includes(search));
  freelancers.sort((a, b) => b.rating - a.rating || b.finishedJobs - a.finishedJobs);
  res.json({ freelancers });
});

app.get("/api/freelancers/:id", (req, res) => {
  const user = store.byId("users", req.params.id);
  if (!user || user.role !== "freelancer" || user.status === "blocked") return res.status(404).json({ message: "Freelancer not found." });
  const reviews = store.find("reviews", (r) => r.revieweeId === user.id)
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
    .map((r) => ({ ...r, reviewerName: store.byId("users", r.reviewerId)?.name || "Client", taskTitle: store.byId("tasks", r.taskId)?.title }));
  res.json({ freelancer: freelancerSummary(user), reviews });
});

// Edit own profile. Freelancers also set skills, bio and hourly rate (USD).
app.patch("/api/profile", requireAuth, async (req, res) => {
  const { name, photoURL, skills, bio, hourlyRate } = req.body || {};
  if (typeof name !== "string" || !name.trim() || name.trim().length > 80) return res.status(400).json({ message: "Please write your name." });
  if (photoURL && !isSafeUrl(photoURL)) return res.status(400).json({ message: "Photo URL must start with http:// or https://." });
  const changes = { name: name.trim(), photoURL: typeof photoURL === "string" ? photoURL.trim() : req.user.photoURL || "" };
  if (req.user.role === "freelancer") {
    if (typeof bio !== "string" || bio.trim().length > 600) return res.status(400).json({ message: "Bio should be 600 characters or less." });
    if (!Number.isFinite(Number(hourlyRate)) || Number(hourlyRate) < 0 || Number(hourlyRate) > 500) return res.status(400).json({ message: "Hourly rate should be between $0 and $500 USD." });
    changes.bio = bio.trim();
    changes.hourlyRate = Number(hourlyRate);
    changes.skills = Array.isArray(skills) ? skills.filter((x) => typeof x === "string").map((x) => x.trim().slice(0, 40)).filter(Boolean).slice(0, 8) : req.user.skills || [];
  }
  const updated = await store.update("users", req.user.id, changes);
  res.json({ user: publicUser(updated), message: "Profile saved." });
});

// Client rates the freelancer after the task is completed/approved.
app.post("/api/tasks/:id/reviews", requireAuth, requireRole("client"), async (req, res) => {
  const task = store.byId("tasks", req.params.id);
  if (!task || task.clientId !== req.user.id) return res.status(404).json({ message: "Task not found." });
  if (task.status !== "Completed") return res.status(400).json({ message: "You can review after the work is approved and the task is completed." });
  const proposal = store.byId("proposals", task.acceptedProposalId || "");
  if (!proposal) return res.status(400).json({ message: "No accepted freelancer found for this task." });
  const { rating, comment } = req.body || {};
  if (!Number.isInteger(Number(rating)) || Number(rating) < 1 || Number(rating) > 5) return res.status(400).json({ message: "Please choose a star rating from 1 to 5." });
  if (typeof comment !== "string" || comment.trim().length < 5 || comment.trim().length > 500) return res.status(400).json({ message: "Please write a short review (5 to 500 characters)." });
  if (store.findOne("reviews", (r) => r.taskId === task.id && r.reviewerId === req.user.id)) {
    return res.status(409).json({ message: "You already reviewed this task." });
  }
  const freelancer = store.byId("users", proposal.freelancerId);
  const review = {
    id: id(), taskId: task.id, reviewerId: req.user.id, revieweeId: proposal.freelancerId,
    reviewer_email: req.user.email, reviewee_email: freelancer?.email || "",
    rating: Number(rating), comment: comment.trim(), createdAt: now(), created_at: now(),
  };
  await store.insert("reviews", review);
  await notify(proposal.freelancerId, "review-received", `${req.user.name} rated your work on "${task.title}" ${review.rating} star(s).`, task.id);
  res.status(201).json({ review, message: "Review saved. Thank you." });
});

app.get("/api/tasks/:id", requireAuth, (req, res) => {
  const task = store.byId("tasks", req.params.id);
  if (!task) return res.status(404).json({ message: "This task was not found." });
  res.json({ task: taskWithClient(task) });
});

// ---------- client ----------
function validateTask(body) {
  const { title, category, description, budget, deadline, deliverables } = body || {};
  if (typeof title !== "string" || title.trim().length < 8 || title.trim().length > 120) return "Title should be between 8 and 120 characters.";
  if (!CATEGORIES.includes(category)) return "Please choose a valid category.";
  if (typeof description !== "string" || description.trim().length < 30 || description.trim().length > 3000) return "Please write a description of 30 to 3000 characters so freelancers understand the work.";
  if (!Number.isFinite(Number(budget)) || Number(budget) < 5 || Number(budget) > 100000) return "Budget should be between $5 and $100,000 USD.";
  if (!deadline || Number.isNaN(Date.parse(deadline))) return "Please choose a deadline.";
  if (typeof deliverables !== "string" || !deliverables.trim() || deliverables.trim().length > 1000) return "Please write what the freelancer must deliver.";
  return null;
}

app.post("/api/tasks", requireAuth, requireRole("client"), async (req, res) => {
  const error = validateTask(req.body);
  if (error) return res.status(400).json({ message: error });
  const { title, category, description, budget, deadline, deliverables } = req.body;
  const task = {
    id: id(), title: title.trim(), category, description: description.trim(),
    budget: Number(budget), deadline: new Date(deadline).toISOString(),
    deliverables: deliverables.trim(), clientId: req.user.id, status: "Open",
    createdAt: now(), acceptedProposalId: null, submission: null,
  };
  await store.insert("tasks", task);
  res.status(201).json({ task: taskWithClient(task) });
});

app.put("/api/tasks/:id", requireAuth, requireRole("client"), async (req, res) => {
  const task = store.byId("tasks", req.params.id);
  if (!task) return res.status(404).json({ message: "Task not found." });
  if (task.clientId !== req.user.id) return res.status(403).json({ message: "You can only edit your own tasks." });
  if (task.acceptedProposalId) return res.status(400).json({ message: "A proposal is already accepted for this task, so it cannot be edited." });
  const error = validateTask(req.body);
  if (error) return res.status(400).json({ message: error });
  const { title, category, description, budget, deadline, deliverables } = req.body;
  const updated = await store.update("tasks", task.id, {
    title: title.trim(), category, description: description.trim(), budget: Number(budget),
    deadline: new Date(deadline).toISOString(), deliverables: deliverables.trim(),
  });
  res.json({ task: taskWithClient(updated) });
});

app.delete("/api/tasks/:id", requireAuth, requireRole("client", "admin"), async (req, res) => {
  const task = store.byId("tasks", req.params.id);
  if (!task) return res.status(404).json({ message: "Task not found." });
  if (req.user.role === "client" && task.clientId !== req.user.id) {
    return res.status(403).json({ message: "You can only delete your own tasks." });
  }
  if (req.user.role === "client" && task.acceptedProposalId) {
    return res.status(400).json({ message: "This task has an accepted proposal, so it cannot be deleted." });
  }
  if (store.findOne("payments", (pay) => pay.taskId === task.id && ["paid", "released"].includes(pay.status))) {
    return res.status(400).json({ message: "This task has a completed payment, so it cannot be deleted." });
  }
  for (const p of store.find("proposals", (p) => p.taskId === task.id)) await store.remove("proposals", p.id);
  await store.remove("tasks", task.id);
  res.json({ message: "Task deleted." });
});

app.get("/api/client/overview", requireAuth, requireRole("client"), (req, res) => {
  const tasks = store.find("tasks", (t) => t.clientId === req.user.id);
  const payments = store.find("payments", (p) => p.clientId === req.user.id && ["paid", "released"].includes(p.status));
  res.json({
    stats: {
      totalTasks: tasks.length,
      openTasks: tasks.filter((t) => t.status === "Open").length,
      inProgressTasks: tasks.filter((t) => t.status === "In Progress").length,
      completedTasks: tasks.filter((t) => t.status === "Completed").length,
      totalSpent: payments.reduce((sum, p) => sum + p.amount, 0),
    },
  });
});

app.get("/api/client/tasks", requireAuth, requireRole("client"), (req, res) => {
  const tasks = store.find("tasks", (t) => t.clientId === req.user.id)
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)).map(taskWithClient);
  res.json({ tasks });
});

app.get("/api/client/proposals", requireAuth, requireRole("client"), (req, res) => {
  const myTaskIds = new Set(store.find("tasks", (t) => t.clientId === req.user.id).map((t) => t.id));
  const proposals = store.find("proposals", (p) => myTaskIds.has(p.taskId))
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
    .map((p) => {
      const task = store.byId("tasks", p.taskId);
      const freelancer = store.byId("users", p.freelancerId);
      const payment = store.findOne("payments", (pay) => pay.proposalId === p.id && pay.status !== "pending");
      return {
        ...p, taskTitle: task?.title, taskStatus: task?.status, submission: task?.submission || null,
        freelancerId: p.freelancerId, freelancerName: freelancer?.name, freelancerSkills: freelancer?.skills || [],
        hasReview: Boolean(store.findOne("reviews", (r) => r.taskId === p.taskId && r.reviewerId === req.user.id)),
        paymentStatus: payment?.status || null,
      };
    });
  res.json({ proposals });
});

app.get("/api/client/payments", requireAuth, requireRole("client"), (req, res) => {
  const payments = store.find("payments", (p) => p.clientId === req.user.id)
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
    .map((p) => ({ ...p, taskTitle: store.byId("tasks", p.taskId)?.title }));
  res.json({ payments });
});

// Client approves submitted work -> earnings are released to the freelancer.
app.post("/api/client/tasks/:id/approve", requireAuth, requireRole("client"), async (req, res) => {
  const task = store.byId("tasks", req.params.id);
  if (!task || task.clientId !== req.user.id) return res.status(404).json({ message: "Task not found." });
  if (!task.submission || task.submission.approvedAt) return res.status(400).json({ message: "There is no submitted work waiting for approval." });
  const payment = store.findOne("payments", (p) => p.taskId === task.id && p.status === "paid");
  if (!payment) return res.status(400).json({ message: "Payment for this task is not completed yet." });
  await store.update("payments", payment.id, { status: "released", releasedAt: now() });
  await store.update("proposals", task.acceptedProposalId, { status: "Completed" });
  const updated = await store.update("tasks", task.id, {
    status: "Completed",
    submission: { ...task.submission, approvedAt: now() },
  });
  await notify(payment.freelancerId, "payment-released", `Your work on "${task.title}" was approved and $${payment.amount.toLocaleString()} was released to your earnings.`, task.id);
  res.json({ task: taskWithClient(updated), message: "Work approved. Payment released to the freelancer." });
});

// ---------- proposals ----------
app.post("/api/tasks/:id/proposals", requireAuth, requireRole("freelancer"), async (req, res) => {
  const task = store.byId("tasks", req.params.id);
  if (!task) return res.status(404).json({ message: "Task not found." });
  if (task.clientId === req.user.id) return res.status(400).json({ message: "You cannot submit a proposal to your own task." });
  if (task.status !== "Open") return res.status(400).json({ message: "This task is not open for proposals anymore." });
  const { proposedBudget, estimatedDays, coverNote } = req.body || {};
  if (!Number.isFinite(Number(proposedBudget)) || Number(proposedBudget) < 5 || Number(proposedBudget) > 100000) return res.status(400).json({ message: "Proposed budget should be between $5 and $100,000 USD." });
  if (!Number.isInteger(Number(estimatedDays)) || Number(estimatedDays) < 1 || Number(estimatedDays) > 365) return res.status(400).json({ message: "Please write how many days you need (1 to 365)." });
  if (typeof coverNote !== "string" || coverNote.trim().length < 20 || coverNote.trim().length > 2000) return res.status(400).json({ message: "Please write a cover note of 20 to 2000 characters." });
  const existing = store.findOne("proposals", (p) => p.taskId === task.id && p.freelancerId === req.user.id && p.status === "Pending");
  if (existing) return res.status(409).json({ message: "You already sent a proposal for this task." });
  const proposal = {
    id: id(), taskId: task.id, freelancerId: req.user.id,
    proposedBudget: Number(proposedBudget), estimatedDays: Number(estimatedDays),
    coverNote: coverNote.trim(), status: "Pending", createdAt: now(),
  };
  await store.insert("proposals", proposal);
  await notify(task.clientId, "proposal-received", `${req.user.name} sent a proposal for "${task.title}".`, task.id);
  res.status(201).json({ proposal });
});

app.patch("/api/proposals/:id/accept", requireAuth, requireRole("client"), async (req, res) => {
  const proposal = store.byId("proposals", req.params.id);
  if (!proposal) return res.status(404).json({ message: "Proposal not found." });
  const task = store.byId("tasks", proposal.taskId);
  if (!task || task.clientId !== req.user.id) return res.status(403).json({ message: "This is not your task." });
  if (proposal.status !== "Pending") return res.status(400).json({ message: "Only a pending proposal can be accepted." });
  if (task.acceptedProposalId || task.status !== "Open") return res.status(400).json({ message: "Another proposal is already accepted for this task." });
  await store.update("proposals", proposal.id, { status: "Accepted" });
  for (const other of store.find("proposals", (p) => p.taskId === task.id && p.id !== proposal.id && p.status === "Pending")) {
    await store.update("proposals", other.id, { status: "Rejected" });
    await notify(other.freelancerId, "proposal-rejected", `Your proposal for "${task.title}" was not selected.`, task.id);
  }
  await store.update("tasks", task.id, { status: "In Progress", acceptedProposalId: proposal.id });
  await notify(proposal.freelancerId, "proposal-accepted", `Your proposal for "${task.title}" was accepted. Work will start after the client completes payment.`, task.id);
  res.json({ message: "Proposal accepted. Please complete payment so the freelancer can start." });
});

app.patch("/api/proposals/:id/reject", requireAuth, requireRole("client"), async (req, res) => {
  const proposal = store.byId("proposals", req.params.id);
  if (!proposal) return res.status(404).json({ message: "Proposal not found." });
  const task = store.byId("tasks", proposal.taskId);
  if (!task || task.clientId !== req.user.id) return res.status(403).json({ message: "This is not your task." });
  if (proposal.status !== "Pending") return res.status(400).json({ message: "Only a pending proposal can be rejected." });
  await store.update("proposals", proposal.id, { status: "Rejected" });
  await notify(proposal.freelancerId, "proposal-rejected", `Your proposal for "${task.title}" was rejected.`, task.id);
  res.json({ message: "Proposal rejected." });
});

app.patch("/api/proposals/:id/withdraw", requireAuth, requireRole("freelancer"), async (req, res) => {
  const proposal = store.byId("proposals", req.params.id);
  if (!proposal || proposal.freelancerId !== req.user.id) return res.status(404).json({ message: "Proposal not found." });
  if (proposal.status !== "Pending") return res.status(400).json({ message: "Only a pending proposal can be withdrawn." });
  await store.update("proposals", proposal.id, { status: "Withdrawn" });
  res.json({ message: "Proposal withdrawn." });
});

// ---------- freelancer ----------
app.get("/api/freelancer/overview", requireAuth, requireRole("freelancer"), (req, res) => {
  const proposals = store.find("proposals", (p) => p.freelancerId === req.user.id);
  const earnings = store.find("payments", (p) => p.freelancerId === req.user.id && p.status === "released");
  res.json({
    stats: {
      totalProposals: proposals.length,
      pendingProposals: proposals.filter((p) => p.status === "Pending").length,
      acceptedProposals: proposals.filter((p) => ["Accepted", "Completed"].includes(p.status)).length,
      totalEarnings: earnings.reduce((sum, p) => sum + p.amount, 0),
    },
  });
});

app.get("/api/freelancer/proposals", requireAuth, requireRole("freelancer"), (req, res) => {
  const freelancerEmail = queryText(req.query.freelancerEmail, 254);
  if (freelancerEmail && freelancerEmail !== "mine" && freelancerEmail.toLowerCase() !== req.user.email) {
    return res.status(403).json({ message: "You can only see your own proposals." });
  }
  const proposals = store.find("proposals", (p) => p.freelancerId === req.user.id)
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
    .map((p) => ({ ...p, taskTitle: store.byId("tasks", p.taskId)?.title, taskStatus: store.byId("tasks", p.taskId)?.status }));
  res.json({ proposals });
});

app.get("/api/freelancer/active-projects", requireAuth, requireRole("freelancer"), (req, res) => {
  const accepted = store.find("proposals", (p) => p.freelancerId === req.user.id && p.status === "Accepted");
  const projects = accepted.map((p) => {
    const task = store.byId("tasks", p.taskId);
    const payment = store.findOne("payments", (pay) => pay.proposalId === p.id && pay.status !== "pending");
    return {
      proposalId: p.id, proposedBudget: p.proposedBudget, estimatedDays: p.estimatedDays,
      task: task ? taskWithClient(task) : null, paymentStatus: payment?.status || null,
    };
  }).filter((p) => p.task);
  const completed = store.find("proposals", (p) => p.freelancerId === req.user.id && p.status === "Completed")
    .map((p) => ({ proposalId: p.id, proposedBudget: p.proposedBudget, task: store.byId("tasks", p.taskId) ? taskWithClient(store.byId("tasks", p.taskId)) : null }))
    .filter((p) => p.task);
  res.json({ projects, completedProjects: completed });
});

app.post("/api/freelancer/tasks/:id/submit", requireAuth, requireRole("freelancer"), async (req, res) => {
  const task = store.byId("tasks", req.params.id);
  if (!task) return res.status(404).json({ message: "Task not found." });
  const proposal = store.byId("proposals", task.acceptedProposalId || "");
  if (!proposal || proposal.freelancerId !== req.user.id) return res.status(403).json({ message: "This is not your active project." });
  const payment = store.findOne("payments", (p) => p.proposalId === proposal.id && p.status === "paid");
  if (!payment) return res.status(400).json({ message: "The client has not completed payment yet, so work cannot be submitted." });
  if (task.status !== "In Progress" || task.submission?.approvedAt) return res.status(400).json({ message: "This task is not waiting for a submission." });
  const { link, message } = req.body || {};
  if (!isSafeUrl(typeof link === "string" ? link.trim() : "")) return res.status(400).json({ message: "Please give a valid submission link starting with http:// or https://." });
  if (typeof message !== "string" || !message.trim() || message.trim().length > 1000) return res.status(400).json({ message: "Please write a short message with your submission." });
  const updated = await store.update("tasks", task.id, {
    deliverable_url: link.trim(),
    submission: { link: link.trim(), message: message.trim(), submittedAt: now(), approvedAt: null },
  });
  await notify(task.clientId, "work-submitted", `${req.user.name} submitted work for "${task.title}". Please review it.`, task.id);
  res.json({ task: taskWithClient(updated), message: "Work submitted. The client will review it now." });
});

app.get("/api/freelancer/earnings", requireAuth, requireRole("freelancer"), (req, res) => {
  const payments = store.find("payments", (p) => p.freelancerId === req.user.id && ["paid", "released"].includes(p.status))
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
    .map((p) => ({ ...p, taskTitle: store.byId("tasks", p.taskId)?.title, clientName: store.byId("users", p.clientId)?.name, completionDate: p.releasedAt || p.paidAt || p.createdAt }));
  res.json({ payments, totalEarnings: payments.filter((p) => p.status === "released").reduce((s, p) => s + p.amount, 0) });
});

// ---------- payments ----------
// Stripe calls this directly (no login cookie). The signature proves the
// event really came from Stripe; without STRIPE_WEBHOOK_SECRET it stays off
// and the success-page verification above is used instead.
async function stripeWebhook(req, res) {
  if (!stripe || !process.env.STRIPE_WEBHOOK_SECRET) {
    return res.status(501).json({ message: "Stripe webhook is not configured." });
  }
  let event;
  try {
    event = stripe.webhooks.constructEvent(req.body, req.headers["stripe-signature"], process.env.STRIPE_WEBHOOK_SECRET);
  } catch {
    return res.status(400).json({ message: "Invalid Stripe signature." });
  }
  if (event.type === "checkout.session.completed") {
    const session = event.data.object;
    const payment = store.byId("payments", session.metadata?.paymentId || "");
    if (payment && session.payment_status === "paid" &&
        session.amount_total === Math.round(payment.amount * 100) && session.currency === "usd") {
      await markPaymentPaid(payment);
    }
  }
  return res.json({ received: true });
}

async function markPaymentPaid(payment) {
  if (payment.status !== "pending") return payment;
  const alreadyPaid = store.findOne("payments", (pay) => pay.proposalId === payment.proposalId && pay.id !== payment.id && ["paid", "released"].includes(pay.status));
  if (alreadyPaid) {
    await store.update("payments", payment.id, { status: "cancelled" });
    return alreadyPaid;
  }
  const updated = await store.update("payments", payment.id, { status: "paid", paidAt: now() });
  const task = store.byId("tasks", payment.taskId);
  if (task && task.status === "Open") await store.update("tasks", task.id, { status: "In Progress" });
  await notify(payment.freelancerId, "payment-confirmed", `Payment of $${payment.amount.toLocaleString()} for "${task?.title}" is confirmed. You can start the work now.`, payment.taskId);
  return updated;
}


function paymentDetails(payment) {
  return {
    id: payment.id, amount: payment.amount, status: payment.status, mode: payment.mode,
    taskTitle: store.byId("tasks", payment.taskId)?.title,
    freelancerName: store.byId("users", payment.freelancerId)?.name,
    clientName: store.byId("users", payment.clientId)?.name,
  };
}

app.post("/api/payments/checkout/:proposalId", requireAuth, requireRole("client"), async (req, res) => {
  const proposal = store.byId("proposals", req.params.proposalId);
  if (!proposal) return res.status(404).json({ message: "Proposal not found." });
  const task = store.byId("tasks", proposal.taskId);
  if (!task || task.clientId !== req.user.id) return res.status(403).json({ message: "This is not your task." });
  if (proposal.status !== "Accepted") return res.status(400).json({ message: "Accept the proposal first, then pay." });
  const existing = store.findOne("payments", (p) => p.proposalId === proposal.id && ["paid", "released"].includes(p.status));
  if (existing) return res.status(400).json({ message: "Payment for this task is already completed." });

  // Reuse an existing pending payment instead of creating duplicates when
  // the client clicks Pay more than once.
  let payment = store.findOne("payments", (pay) => pay.proposalId === proposal.id && pay.status === "pending");
  if (!payment) {
    payment = {
      id: id(), taskId: task.id, proposalId: proposal.id, clientId: req.user.id,
      freelancerId: proposal.freelancerId, amount: proposal.proposedBudget,
      status: "pending", mode: stripe ? "stripe" : "local-test", createdAt: now(),
    };
    await store.insert("payments", payment);
  }

  if (stripe) {
    const session = await stripe.checkout.sessions.create({
      mode: "payment",
      line_items: [{
        price_data: {
          currency: "usd",
          product_data: { name: `SkillSwap task: ${task.title}` },
          unit_amount: Math.round(proposal.proposedBudget * 100),
        },
        quantity: 1,
      }],
      success_url: `${CLIENT_URL}/payment/success?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${CLIENT_URL}/payment/checkout?cancelled=1&proposalId=${proposal.id}`,
      metadata: { paymentId: payment.id },
    });
    await store.update("payments", payment.id, { stripeSessionId: session.id });
    return res.json({ checkoutUrl: session.url, mode: "stripe" });
  }

  // No Stripe key yet: local test checkout, clearly labelled in the UI.
  res.json({ checkoutUrl: `${CLIENT_URL}/payment/checkout?localPayment=${payment.id}`, mode: "local-test", paymentId: payment.id });
});

app.post("/api/payments/local-confirm/:paymentId", requireAuth, requireRole("client"), async (req, res) => {
  if (stripe) return res.status(400).json({ message: "Stripe is configured; please pay through Stripe Checkout." });
  const payment = store.byId("payments", req.params.paymentId);
  if (!payment || payment.clientId !== req.user.id) return res.status(404).json({ message: "Payment not found." });
  const updated = await markPaymentPaid(payment);
  res.json({ message: "Local test payment confirmed. The freelancer can start work now.", payment: paymentDetails(updated) });
});

async function confirmStripeSession(req, res) {
  if (!stripe) return res.status(400).json({ message: "Stripe is not configured on the server." });
  const sessionId = req.body?.session_id || req.body?.sessionId || req.query.session_id;
  if (typeof sessionId !== "string" || !sessionId) return res.status(400).json({ message: "Missing Stripe session id." });
  const session = await stripe.checkout.sessions.retrieve(sessionId);
  if (session.payment_status !== "paid") return res.status(400).json({ message: "Payment is not completed yet." });
  const payment = store.byId("payments", session.metadata?.paymentId || "");
  if (!payment || payment.clientId !== req.user.id) return res.status(404).json({ message: "Payment record not found." });
  if (session.amount_total !== Math.round(payment.amount * 100) || session.currency !== "usd") {
    return res.status(400).json({ message: "Payment amount does not match this task." });
  }
  const updated = await markPaymentPaid(payment);
  return res.json({ message: "Payment confirmed through Stripe. The freelancer can start work now.", payment: paymentDetails(updated) });
}

// Assignment endpoint: verify the Stripe session on the server before
// the payment is saved as paid. /api/payments/verify is kept as an alias.
app.post("/api/confirm-session", requireAuth, requireRole("client"), confirmStripeSession);
app.post("/api/payments/confirm-session", requireAuth, requireRole("client"), confirmStripeSession);
app.get("/api/payments/verify", requireAuth, requireRole("client"), confirmStripeSession);

// ---------- notifications ----------
app.get("/api/notifications", requireAuth, (req, res) => {
  const notifications = store.find("notifications", (n) => n.userId === req.user.id)
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)).slice(0, 30);
  res.json({ notifications, unread: notifications.filter((n) => !n.isRead).length });
});

app.patch("/api/notifications/:id/read", requireAuth, async (req, res) => {
  const notification = store.byId("notifications", req.params.id);
  if (!notification || notification.userId !== req.user.id) return res.status(404).json({ message: "Notification not found." });
  await store.update("notifications", notification.id, { isRead: true });
  res.json({ message: "Marked as read." });
});

app.patch("/api/notifications/read-all", requireAuth, async (req, res) => {
  for (const n of store.find("notifications", (n) => n.userId === req.user.id && !n.isRead)) {
    await store.update("notifications", n.id, { isRead: true });
  }
  res.json({ message: "All notifications marked as read." });
});

// ---------- admin ----------
app.get("/api/admin/overview", requireAuth, requireRole("admin"), (req, res) => {
  const payments = store.find("payments", (p) => ["paid", "released"].includes(p.status));
  res.json({
    stats: {
      totalUsers: store.all("users").length,
      totalTasks: store.all("tasks").length,
      totalPayments: payments.length,
      activeTasks: store.find("tasks", (t) => t.status === "In Progress").length,
      totalRevenue: payments.reduce((sum, p) => sum + p.amount, 0),
    },
  });
});

app.get("/api/admin/users", requireAuth, requireRole("admin"), (req, res) => {
  const users = store.all("users")
    .sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt))
    .map(publicUser);
  res.json({ users });
});

app.patch("/api/admin/users/:id/status", requireAuth, requireRole("admin"), async (req, res) => {
  const user = store.byId("users", req.params.id);
  if (!user) return res.status(404).json({ message: "User not found." });
  if (user.role === "admin") return res.status(400).json({ message: "Admin account cannot be blocked." });
  const status = req.body?.status === "blocked" ? "blocked" : "active";
  const updated = await store.update("users", user.id, { status });
  res.json({ user: publicUser(updated), message: status === "blocked" ? "User blocked. They cannot log in now." : "User unblocked." });
});

app.get("/api/admin/tasks", requireAuth, requireRole("admin"), (req, res) => {
  const tasks = store.all("tasks")
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)).map(taskWithClient);
  res.json({ tasks });
});

app.get("/api/admin/transactions", requireAuth, requireRole("admin"), (req, res) => {
  const transactions = store.all("payments")
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
    .map((p) => ({
      ...p,
      taskTitle: store.byId("tasks", p.taskId)?.title,
      clientName: store.byId("users", p.clientId)?.name, clientEmail: store.byId("users", p.clientId)?.email,
      freelancerName: store.byId("users", p.freelancerId)?.name, freelancerEmail: store.byId("users", p.freelancerId)?.email,
    }));
  res.json({ transactions });
});

app.use("/api", (req, res) => res.status(404).json({ message: "API route not found." }));
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  if (err?.type === "entity.parse.failed" || err?.type === "entity.too.large") {
    return res.status(400).json({ message: "Request data is not valid." });
  }
  if (err?.message === "Origin not allowed by CORS.") {
    return res.status(403).json({ message: "Request origin is not allowed." });
  }
  console.error(err);
  return res.status(500).json({ message: "Something went wrong on the server. Please try again." });
});

export async function start(port = process.env.PORT || 5000) {
  const { mode, seeded } = await ensureReady();
  const server = app.listen(port, () => {
    console.log(`SkillSwap server running on http://localhost:${port} (database: ${mode}${seeded ? ", starter data added" : ""})`);
  });
  return server;
}
