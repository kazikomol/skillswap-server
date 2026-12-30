// API smoke test: starts the server on a test port with a fresh data
// file, then walks through the full client -> freelancer flow.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const dataFile = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "data", "db.json");
if (fs.existsSync(dataFile)) fs.rmSync(dataFile);

const { start } = await import("../src/app.js");
const server = await start(5055);
const BASE = "http://localhost:5055/api";

let passed = 0;
function check(name, condition, extra = "") {
  if (!condition) throw new Error(`FAILED: ${name} ${extra}`);
  passed += 1;
  console.log(`ok ${passed} - ${name}`);
}

async function call(method, url, { token, body, headers = {} } = {}) {
  const res = await fetch(BASE + url, {
    method,
    headers: { "Content-Type": "application/json", ...(token ? { Cookie: token } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  // Auth is cookie-only: capture the httpOnly cookie like a browser would.
  data._bodyHadToken = "token" in data;
  const setCookie = res.headers.get("set-cookie") || "";
  if (setCookie.startsWith("ss_token=")) data.token = setCookie.split(";")[0];
  data._setCookie = setCookie;
  return { status: res.status, data };
}

try {
  const health = await call("GET", "/health");
  check("health check", health.data.ok === true);

  const featured = await call("GET", "/tasks/featured");
  check("featured shows 6 open tasks", featured.data.tasks.length === 6);

  const browse = await call("GET", "/tasks?page=2");
  check("browse page 2 has remaining tasks (9 per page)", browse.data.tasks.length === 5 && browse.data.total === 14);

  const search = await call("GET", "/tasks?search=logo");
  check("search by title", search.data.tasks.every((t) => t.title.toLowerCase().includes("logo")) && search.data.total >= 1);

  const filtered = await call("GET", "/tasks?category=Design&sort=budget-high");
  check("category filter + budget sort", filtered.data.tasks.every((t) => t.category === "Design") &&
    filtered.data.tasks[0].budget >= filtered.data.tasks.at(-1).budget);

  const top = await call("GET", "/freelancers/top");
  check("top freelancers from earnings", top.data.freelancers.length === 6 && top.data.freelancers[0].totalEarnings >= top.data.freelancers[1].totalEarnings);

  const freelancers = await call("GET", "/freelancers");
  check("browse freelancers with rating and hourly rate", freelancers.data.freelancers.length >= 6 && freelancers.data.freelancers[0].rating > 0 && freelancers.data.freelancers[0].hourlyRate > 0);
  const profile = await call("GET", `/freelancers/${freelancers.data.freelancers[0].id}`);
  check("freelancer public profile has reviews", profile.status === 200 && profile.data.reviews.length >= 1 && profile.data.freelancer.finishedJobs >= 1);
  const injection = await call("GET", "/tasks?search[$gt]=&category[$ne]=x");
  check("injection-style query params are ignored safely", injection.status === 200 && Array.isArray(injection.data.tasks));

  const stamp = Date.now();
  const client = await call("POST", "/auth/register", { body: { name: "Test Client", email: `client${stamp}@test.local`, password: "Secret123", role: "client" } });
  check("register client", client.status === 201);
  const freelancer = await call("POST", "/auth/register", { body: { name: "Test Freelancer", email: `free${stamp}@test.local`, password: "Secret123", role: "freelancer", skills: ["React"] } });
  check("register freelancer", freelancer.status === 201);
  const freelancer2 = await call("POST", "/auth/register", { body: { name: "Second Freelancer", email: `free2${stamp}@test.local`, password: "Secret123", role: "freelancer" } });
  const admin = await call("POST", "/auth/login", { body: { email: "admin@skillswap.local", password: "Admin@12345" } });
  check("admin login", admin.status === 200 && admin.data.user.role === "admin");
  check("login sets httpOnly cookie and returns no token in body",
    admin.data._setCookie.includes("HttpOnly") && admin.data._bodyHadToken === false);
  const weakPassword = await call("POST", "/auth/register", { body: { name: "Weak Password", email: `weak${stamp}@test.local`, password: "secret", role: "client" } });
  check("password needs capital and lowercase letter", weakPassword.status === 400);
  const otherCategory = await call("GET", "/tasks?category=Other");
  check("Other category filter works", otherCategory.data.tasks.every((t) => t.category === "Other") && otherCategory.data.total >= 1);
  const badPhoto = await call("POST", "/auth/register", { body: { name: "Bad Photo", email: `bad${stamp}@test.local`, password: "Secret123", role: "client", photoURL: "javascript:alert(1)" } });
  check("unsafe photo URL rejected", badPhoto.status === 400);
  const csrf = await call("POST", "/tasks", {
    token: client.data.token, headers: { Origin: "https://evil.example" },
    body: { title: "CSRF attempt task", category: "Design", description: "This request comes from a foreign origin and must fail.", budget: 10, deadline: new Date(Date.now() + 864e5).toISOString(), deliverables: "Nothing" },
  });
  check("cross-origin mutating request blocked (CSRF guard)", csrf.status === 403);

  const noAuth = await call("GET", `/tasks/${featured.data.tasks[0].id}`);
  check("task details needs login", noAuth.status === 401);

  const roleDenied = await call("GET", "/admin/overview", { token: freelancer.data.token });
  check("freelancer cannot use admin API", roleDenied.status === 403);

  const created = await call("POST", "/tasks", {
    token: client.data.token,
    body: { title: "Test task for smoke check", category: "Development", description: "A long enough description for the smoke test task creation flow.", budget: 50, deadline: new Date(Date.now() + 5 * 864e5).toISOString(), deliverables: "Working page" },
  });
  check("client creates task (Open)", created.status === 201 && created.data.task.status === "Open");
  const taskId = created.data.task.id;

  const otherClient = await call("POST", "/auth/register", { body: { name: "Other Client", email: `other${stamp}@test.local`, password: "Secret123", role: "client" } });
  const stealEdit = await call("PUT", `/tasks/${taskId}`, {
    token: otherClient.data.token,
    body: { title: "Hijacked task title", category: "Design", description: "Trying to edit another client task from a second account.", budget: 10, deadline: new Date(Date.now() + 864e5).toISOString(), deliverables: "Nothing" },
  });
  check("other client cannot edit someone else's task", stealEdit.status === 403);
  const stealDelete = await call("DELETE", `/tasks/${taskId}`, { token: otherClient.data.token });
  check("other client cannot delete someone else's task", stealDelete.status === 403);

  const ownProposal = await call("POST", `/tasks/${taskId}/proposals`, {
    token: client.data.token, body: { proposedBudget: 40, estimatedDays: 3, coverNote: "Trying to propose on my own task here." },
  });
  check("client cannot propose (role + own task rule)", ownProposal.status === 403);

  const proposal = await call("POST", `/tasks/${taskId}/proposals`, {
    token: freelancer.data.token, body: { proposedBudget: 45, estimatedDays: 3, coverNote: "I can do this work properly and deliver on time." },
  });
  check("freelancer submits proposal", proposal.status === 201);
  const proposal2 = await call("POST", `/tasks/${taskId}/proposals`, {
    token: freelancer2.data.token, body: { proposedBudget: 42, estimatedDays: 4, coverNote: "I am also interested in this task, please consider me." },
  });
  check("second proposal submitted", proposal2.status === 201);

  const clientNotes = await call("GET", "/notifications", { token: client.data.token });
  check("client notified about proposals", clientNotes.data.unread >= 2);
  const markRead = await call("PATCH", `/notifications/${clientNotes.data.notifications[0].id}/read`, { token: client.data.token });
  check("notification mark read", markRead.status === 200);

  const accept = await call("PATCH", `/proposals/${proposal.data.proposal.id}/accept`, { token: client.data.token });
  check("client accepts proposal", accept.status === 200);
  const proposals2 = await call("GET", "/freelancer/proposals", { token: freelancer2.data.token });
  check("other pending proposal auto-rejected", proposals2.data.proposals[0].status === "Rejected");

  const deleteBlocked = await call("DELETE", `/tasks/${taskId}`, { token: client.data.token });
  check("task with accepted proposal cannot be deleted", deleteBlocked.status === 400);

  const earlySubmit = await call("POST", `/freelancer/tasks/${taskId}/submit`, {
    token: freelancer.data.token, body: { link: "https://example.com/work", message: "Done early" },
  });
  check("cannot submit work before payment", earlySubmit.status === 400);

  const checkout = await call("POST", `/payments/checkout/${proposal.data.proposal.id}`, { token: client.data.token });
  check("local test checkout created (no Stripe key)", checkout.data.mode === "local-test" && checkout.data.paymentId && checkout.data.checkoutUrl.includes("/payment/checkout"));
  const pay = await call("POST", `/payments/local-confirm/${checkout.data.paymentId}`, { token: client.data.token });
  check("payment confirmed with success-page details", pay.status === 200 && pay.data.payment.taskTitle && pay.data.payment.amount === 45 && pay.data.payment.freelancerName);

  const payAgain = await call("POST", `/payments/checkout/${proposal.data.proposal.id}`, { token: client.data.token });
  check("double payment blocked after payment completed", payAgain.status === 400);
  const unsafeSubmit = await call("POST", `/freelancer/tasks/${taskId}/submit`, {
    token: freelancer.data.token, body: { link: "javascript:alert(1)", message: "Unsafe link attempt" },
  });
  check("unsafe submission link rejected", unsafeSubmit.status === 400);

  const submit = await call("POST", `/freelancer/tasks/${taskId}/submit`, {
    token: freelancer.data.token, body: { link: "https://example.com/final-work", message: "Final work is ready, please check." },
  });
  check("freelancer submits work", submit.status === 200);

  const approve = await call("POST", `/client/tasks/${taskId}/approve`, { token: client.data.token });
  check("client approves work", approve.status === 200 && approve.data.task.status === "Completed");

  const review = await call("POST", `/tasks/${taskId}/reviews`, { token: client.data.token, body: { rating: 5, comment: "Great work, delivered exactly as promised." } });
  check("client reviews freelancer after completion", review.status === 201);
  const reviewAgain = await call("POST", `/tasks/${taskId}/reviews`, { token: client.data.token, body: { rating: 4, comment: "Trying to review the same task twice." } });
  check("duplicate review blocked", reviewAgain.status === 409);
  const mine = await call("GET", "/freelancer/proposals?freelancerEmail=mine", { token: freelancer.data.token });
  check("my proposals supports freelancerEmail=mine", mine.status === 200 && mine.data.proposals.length >= 1);
  const profileEdit = await call("PATCH", "/profile", { token: freelancer.data.token, body: { name: "Test Freelancer", photoURL: "", skills: ["React", "Next.js"], bio: "I build small web apps.", hourlyRate: 18 } });
  check("freelancer edits profile bio and hourly rate", profileEdit.status === 200 && profileEdit.data.user.hourlyRate === 18);
  const earnings = await call("GET", "/freelancer/earnings", { token: freelancer.data.token });
  check("earnings released to freelancer", earnings.data.totalEarnings === 45);

  const freelancerNotes = await call("GET", "/notifications", { token: freelancer.data.token });
  check("freelancer notified (accepted/payment/released)", freelancerNotes.data.notifications.length >= 3);

  const block = await call("PATCH", `/admin/users/${freelancer2.data.user.id}/status`, { token: admin.data.token, body: { status: "blocked" } });
  check("admin blocks user", block.status === 200);
  const blockedLogin = await call("POST", "/auth/login", { body: { email: `free2${stamp}@test.local`, password: "Secret123" } });
  check("blocked user cannot log in", blockedLogin.status === 403);
  const unblock = await call("PATCH", `/admin/users/${freelancer2.data.user.id}/status`, { token: admin.data.token, body: { status: "active" } });
  check("admin unblocks user", unblock.status === 200);

  const adminOverview = await call("GET", "/admin/overview", { token: admin.data.token });
  check("admin stats include active tasks and revenue", typeof adminOverview.data.stats.activeTasks === "number" && adminOverview.data.stats.totalRevenue > 0);
  const transactions = await call("GET", "/admin/transactions", { token: admin.data.token });
  check("transactions include client and freelancer emails", transactions.data.transactions.some((t) => t.clientEmail && t.freelancerEmail));
  const adminDeletePaid = await call("DELETE", `/tasks/${taskId}`, { token: admin.data.token });
  check("paid task cannot be deleted (payment record protected)", adminDeletePaid.status === 400);
  const adminDelete = await call("DELETE", `/tasks/${featured.data.tasks[0].id}`, { token: admin.data.token });
  check("admin can delete an open task", adminDelete.status === 200);

  console.log(`\nAll ${passed} smoke checks passed.`);
} finally {
  server.close();
}
