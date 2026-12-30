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

const CATEGORIES = ["Development", "Design", "Writing", "Marketing", "Video Editing", "Data Entry"];
const JWT_SECRET = process.env.JWT_SECRET || "skillswap-local-dev-secret-change-me";
const CLIENT_URL = process.env.CLIENT_URL || "http://localhost:3000";
const stripe = process.env.STRIPE_SECRET_KEY ? new Stripe(process.env.STRIPE_SECRET_KEY) : null;

export const app = express();
app.use(helmet());
app.use(express.json({ limit: "1mb" }));
app.use(
  cors({
    origin: [CLIENT_URL, "http://localhost:3000", "http://127.0.0.1:3000"],
    credentials: true,
  })
);
app.use("/api/auth", rateLimit({ windowMs: 15 * 60 * 1000, max: 100 }));

const id = () => crypto.randomUUID();
const now = () => new Date().toISOString();

function publicUser(user) {
  if (!user) return null;
  const { password, ...rest } = user;
  return rest;
}

function signToken(user) {
  return jwt.sign({ sub: user.id, role: user.role }, JWT_SECRET, { expiresIn: "7d" });
}

function setAuthCookie(res, user) {
  res.cookie("ss_token", signToken(user), {
    httpOnly: true,
    sameSite: process.env.NODE_ENV === "production" ? "none" : "lax",
    secure: process.env.NODE_ENV === "production",
    maxAge: 7 * 24 * 60 * 60 * 1000,
  });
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
    const payload = jwt.verify(readToken(req) || "", JWT_SECRET);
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

const isEmail = (v) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v || "");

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
  if (!name?.trim()) return res.status(400).json({ message: "Please write your name." });
  if (!isEmail(email)) return res.status(400).json({ message: "Please write a valid email address." });
  if (!password || password.length < 6) return res.status(400).json({ message: "Password must be at least 6 characters." });
  if (!["client", "freelancer"].includes(role)) return res.status(400).json({ message: "Please choose Client or Freelancer." });
  const cleanEmail = email.trim().toLowerCase();
  if (store.findOne("users", (u) => u.email === cleanEmail)) {
    return res.status(409).json({ message: "An account with this email already exists. Try logging in." });
  }
  const user = {
    id: id(), name: name.trim(), email: cleanEmail,
    password: bcrypt.hashSync(password, 10), role, status: "active",
    photoURL: photoURL?.trim() || "",
    skills: Array.isArray(skills) ? skills.map(String).slice(0, 8) : [],
    createdAt: now(),
  };
  await store.insert("users", user);
  setAuthCookie(res, user);
  res.status(201).json({ user: publicUser(user), token: signToken(user) });
});

app.post("/api/auth/login", async (req, res) => {
  const { email, password } = req.body || {};
  const user = store.findOne("users", (u) => u.email === (email || "").trim().toLowerCase());
  if (!user || !user.password || !bcrypt.compareSync(password || "", user.password)) {
    return res.status(401).json({ message: "Email or password is not correct." });
  }
  if (user.status === "blocked") {
    return res.status(403).json({ message: "Your account has been blocked by the admin. You cannot log in." });
  }
  setAuthCookie(res, user);
  res.json({ user: publicUser(user), token: signToken(user) });
});

app.post("/api/auth/logout", (req, res) => {
  res.clearCookie("ss_token", { httpOnly: true, sameSite: "lax" });
  res.json({ message: "Logged out." });
});

app.get("/api/auth/me", requireAuth, (req, res) => res.json({ user: publicUser(req.user) }));

// Google login is wired to real OAuth; it activates when the two env
// values are added. Without them the client shows an honest message.
app.get("/api/auth/google", (req, res) => {
  if (!process.env.GOOGLE_CLIENT_ID || !process.env.GOOGLE_CLIENT_SECRET) {
    return res.status(501).json({ message: "Google login is not configured yet. Please use email and password." });
  }
  const role = req.query.role === "freelancer" ? "freelancer" : "client";
  const state = jwt.sign({ role }, JWT_SECRET, { expiresIn: "10m" });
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
    const { role } = jwt.verify(state, JWT_SECRET);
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
    let user = store.findOne("users", (u) => u.email === profile.email);
    if (!user) {
      user = {
        id: id(), name: profile.name || "SkillSwap User", email: profile.email,
        password: null, role, status: "active", photoURL: profile.picture || "",
        skills: [], createdAt: now(),
      };
      await store.insert("users", user);
    }
    if (user.status === "blocked") return res.redirect(`${CLIENT_URL}/login?error=blocked`);
    setAuthCookie(res, user);
    res.redirect(`${CLIENT_URL}/dashboard/${user.role}`);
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
  const search = (req.query.search || "").toLowerCase();
  const category = req.query.category || "";
  const sort = req.query.sort || "newest";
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
  const earnings = {};
  for (const p of store.find("payments", (p) => p.status === "released")) {
    earnings[p.freelancerId] = (earnings[p.freelancerId] || 0) + p.amount;
  }
  const freelancers = store.find("users", (u) => u.role === "freelancer" && u.status === "active")
    .map((u) => ({ id: u.id, name: u.name, photoURL: u.photoURL, skills: u.skills || [], totalEarnings: earnings[u.id] || 0 }))
    .sort((a, b) => b.totalEarnings - a.totalEarnings)
    .slice(0, 6);
  res.json({ freelancers });
});

app.get("/api/tasks/:id", requireAuth, (req, res) => {
  const task = store.byId("tasks", req.params.id);
  if (!task) return res.status(404).json({ message: "This task was not found." });
  res.json({ task: taskWithClient(task) });
});

// ---------- client ----------
function validateTask(body) {
  const { title, category, description, budget, deadline, deliverables } = body || {};
  if (!title?.trim() || title.trim().length < 8) return "Title should be at least 8 characters.";
  if (!CATEGORIES.includes(category)) return "Please choose a valid category.";
  if (!description?.trim() || description.trim().length < 30) return "Please write a description of at least 30 characters so freelancers understand the work.";
  if (!Number.isFinite(Number(budget)) || Number(budget) < 100) return "Budget should be at least ৳100.";
  if (!deadline || Number.isNaN(Date.parse(deadline))) return "Please choose a deadline.";
  if (!deliverables?.trim()) return "Please write what the freelancer must deliver.";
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
        freelancerName: freelancer?.name, freelancerSkills: freelancer?.skills || [],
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
  await notify(payment.freelancerId, "payment-released", `Your work on "${task.title}" was approved and ৳${payment.amount.toLocaleString()} was released to your earnings.`, task.id);
  res.json({ task: taskWithClient(updated), message: "Work approved. Payment released to the freelancer." });
});

// ---------- proposals ----------
app.post("/api/tasks/:id/proposals", requireAuth, requireRole("freelancer"), async (req, res) => {
  const task = store.byId("tasks", req.params.id);
  if (!task) return res.status(404).json({ message: "Task not found." });
  if (task.clientId === req.user.id) return res.status(400).json({ message: "You cannot submit a proposal to your own task." });
  if (task.status !== "Open") return res.status(400).json({ message: "This task is not open for proposals anymore." });
  const { proposedBudget, estimatedDays, coverNote } = req.body || {};
  if (!Number.isFinite(Number(proposedBudget)) || Number(proposedBudget) < 100) return res.status(400).json({ message: "Proposed budget should be at least ৳100." });
  if (!Number.isFinite(Number(estimatedDays)) || Number(estimatedDays) < 1) return res.status(400).json({ message: "Please write how many days you need." });
  if (!coverNote?.trim() || coverNote.trim().length < 20) return res.status(400).json({ message: "Please write a cover note of at least 20 characters." });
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
  res.json({ projects });
});

app.post("/api/freelancer/tasks/:id/submit", requireAuth, requireRole("freelancer"), async (req, res) => {
  const task = store.byId("tasks", req.params.id);
  if (!task) return res.status(404).json({ message: "Task not found." });
  const proposal = store.byId("proposals", task.acceptedProposalId || "");
  if (!proposal || proposal.freelancerId !== req.user.id) return res.status(403).json({ message: "This is not your active project." });
  const payment = store.findOne("payments", (p) => p.proposalId === proposal.id && p.status === "paid");
  if (!payment) return res.status(400).json({ message: "The client has not completed payment yet, so work cannot be submitted." });
  const { link, message } = req.body || {};
  if (!link?.trim() || !/^https?:\/\//.test(link.trim())) return res.status(400).json({ message: "Please give a valid submission link starting with http." });
  if (!message?.trim()) return res.status(400).json({ message: "Please write a short message with your submission." });
  const updated = await store.update("tasks", task.id, {
    submission: { link: link.trim(), message: message.trim(), submittedAt: now(), approvedAt: null },
  });
  await notify(task.clientId, "work-submitted", `${req.user.name} submitted work for "${task.title}". Please review it.`, task.id);
  res.json({ task: taskWithClient(updated), message: "Work submitted. The client will review it now." });
});

app.get("/api/freelancer/earnings", requireAuth, requireRole("freelancer"), (req, res) => {
  const payments = store.find("payments", (p) => p.freelancerId === req.user.id && ["paid", "released"].includes(p.status))
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
    .map((p) => ({ ...p, taskTitle: store.byId("tasks", p.taskId)?.title }));
  res.json({ payments, totalEarnings: payments.filter((p) => p.status === "released").reduce((s, p) => s + p.amount, 0) });
});

// ---------- payments ----------
async function markPaymentPaid(payment) {
  if (payment.status !== "pending") return payment;
  const updated = await store.update("payments", payment.id, { status: "paid", paidAt: now() });
  const task = store.byId("tasks", payment.taskId);
  if (task && task.status === "Open") await store.update("tasks", task.id, { status: "In Progress" });
  await notify(payment.freelancerId, "payment-confirmed", `Payment of ৳${payment.amount.toLocaleString()} for "${task?.title}" is confirmed. You can start the work now.`, payment.taskId);
  return updated;
}

app.post("/api/payments/checkout/:proposalId", requireAuth, requireRole("client"), async (req, res) => {
  const proposal = store.byId("proposals", req.params.proposalId);
  if (!proposal) return res.status(404).json({ message: "Proposal not found." });
  const task = store.byId("tasks", proposal.taskId);
  if (!task || task.clientId !== req.user.id) return res.status(403).json({ message: "This is not your task." });
  if (proposal.status !== "Accepted") return res.status(400).json({ message: "Accept the proposal first, then pay." });
  const existing = store.findOne("payments", (p) => p.proposalId === proposal.id && ["paid", "released"].includes(p.status));
  if (existing) return res.status(400).json({ message: "Payment for this task is already completed." });

  const payment = {
    id: id(), taskId: task.id, proposalId: proposal.id, clientId: req.user.id,
    freelancerId: proposal.freelancerId, amount: proposal.proposedBudget,
    status: "pending", mode: stripe ? "stripe" : "local-test", createdAt: now(),
  };
  await store.insert("payments", payment);

  if (stripe) {
    const session = await stripe.checkout.sessions.create({
      mode: "payment",
      line_items: [{
        price_data: {
          currency: "bdt",
          product_data: { name: `SkillSwap task: ${task.title}` },
          unit_amount: Math.round(proposal.proposedBudget * 100),
        },
        quantity: 1,
      }],
      success_url: `${CLIENT_URL}/dashboard/client?payment=success&session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${CLIENT_URL}/dashboard/client?payment=cancelled`,
      metadata: { paymentId: payment.id },
    });
    await store.update("payments", payment.id, { stripeSessionId: session.id });
    return res.json({ checkoutUrl: session.url, mode: "stripe" });
  }

  // No Stripe key yet: local test checkout, clearly labelled in the UI.
  res.json({ checkoutUrl: `${CLIENT_URL}/dashboard/client?localPayment=${payment.id}`, mode: "local-test", paymentId: payment.id });
});

app.post("/api/payments/local-confirm/:paymentId", requireAuth, requireRole("client"), async (req, res) => {
  if (stripe) return res.status(400).json({ message: "Stripe is configured; please pay through Stripe Checkout." });
  const payment = store.byId("payments", req.params.paymentId);
  if (!payment || payment.clientId !== req.user.id) return res.status(404).json({ message: "Payment not found." });
  await markPaymentPaid(payment);
  res.json({ message: "Local test payment confirmed. The freelancer can start work now." });
});

app.get("/api/payments/verify", requireAuth, requireRole("client"), async (req, res) => {
  if (!stripe) return res.status(400).json({ message: "Stripe is not configured on the server." });
  const session = await stripe.checkout.sessions.retrieve(req.query.session_id);
  if (session.payment_status !== "paid") return res.status(400).json({ message: "Payment is not completed yet." });
  const payment = store.byId("payments", session.metadata.paymentId);
  if (!payment || payment.clientId !== req.user.id) return res.status(404).json({ message: "Payment record not found." });
  await markPaymentPaid(payment);
  res.json({ message: "Payment confirmed through Stripe. The freelancer can start work now." });
});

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
      clientName: store.byId("users", p.clientId)?.name,
      freelancerName: store.byId("users", p.freelancerId)?.name,
    }));
  res.json({ transactions });
});

app.use("/api", (req, res) => res.status(404).json({ message: "API route not found." }));
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).json({ message: "Something went wrong on the server. Please try again." });
});

export async function start(port = process.env.PORT || 5000) {
  const mode = await store.init();
  const seeded = await seedIfEmpty();
  const server = app.listen(port, () => {
    console.log(`SkillSwap server running on http://localhost:${port} (database: ${mode}${seeded ? ", starter data added" : ""})`);
  });
  return server;
}
