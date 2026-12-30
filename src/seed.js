import bcrypt from "bcryptjs";
import { store } from "./store.js";

const day = 24 * 60 * 60 * 1000;
const fromNow = (days) => new Date(Date.now() + days * day).toISOString();
const ago = (days) => new Date(Date.now() - days * day).toISOString();

// Starter data so the home page, browse page and dashboards show real
// computed numbers on first run. Passwords are documented in the README.
export async function seedIfEmpty() {
  if (store.all("users").length > 0) return false;
  await seed();
  return true;
}

export async function seed() {
  const hash = (pw) => bcrypt.hashSync(pw, 10);

  const users = [
    { id: "u-admin", name: "SkillSwap Admin", email: "admin@skillswap.local", password: hash("Admin@12345"), role: "admin", status: "active", photoURL: "", skills: [], createdAt: ago(90) },
    { id: "u-tanvir", name: "Tanvir Hasan", email: "tanvir@skillswap.local", password: hash("Client@12345"), role: "client", status: "active", photoURL: "", skills: [], createdAt: ago(64) },
    { id: "u-nusrat", name: "Nusrat Jahan", email: "nusrat@skillswap.local", password: hash("Client@12345"), role: "client", status: "active", photoURL: "", skills: [], createdAt: ago(52) },
    { id: "u-rakib", name: "Rakibul Islam", email: "rakib@skillswap.local", password: hash("Client@12345"), role: "client", status: "active", photoURL: "", skills: [], createdAt: ago(40) },
    { id: "u-arif", name: "Arif Chowdhury", email: "arif@skillswap.local", password: hash("Freelancer@12345"), role: "freelancer", status: "active", photoURL: "", skills: ["React", "Tailwind CSS", "Node.js"], createdAt: ago(80) },
    { id: "u-farhana", name: "Farhana Akter", email: "farhana@skillswap.local", password: hash("Freelancer@12345"), role: "freelancer", status: "active", photoURL: "", skills: ["Logo Design", "Figma", "Brand Identity"], createdAt: ago(75) },
    { id: "u-mehedi", name: "Mehedi Hasan", email: "mehedi@skillswap.local", password: hash("Freelancer@12345"), role: "freelancer", status: "active", photoURL: "", skills: ["SEO Writing", "Blog Posts", "Copywriting"], createdAt: ago(70) },
    { id: "u-sadia", name: "Sadia Rahman", email: "sadia@skillswap.local", password: hash("Freelancer@12345"), role: "freelancer", status: "active", photoURL: "", skills: ["Facebook Ads", "Social Media", "Canva"], createdAt: ago(58) },
    { id: "u-imran", name: "Imran Hossain", email: "imran@skillswap.local", password: hash("Freelancer@12345"), role: "freelancer", status: "active", photoURL: "", skills: ["Premiere Pro", "Reels Editing", "Subtitles"], createdAt: ago(47) },
    { id: "u-tasnim", name: "Tasnim Ferdous", email: "tasnim@skillswap.local", password: hash("Freelancer@12345"), role: "freelancer", status: "active", photoURL: "", skills: ["Excel", "Other", "Google Sheets"], createdAt: ago(35) },
    { id: "u-shakil", name: "Shakil Ahmed", email: "shakil@skillswap.local", password: hash("Freelancer@12345"), role: "freelancer", status: "active", photoURL: "", skills: ["WordPress", "WooCommerce", "Speed Fix"], createdAt: ago(29) },
  ];

  const profiles = {
    "u-arif": { bio: "React and Next.js developer who builds fast landing pages and small dashboards for local businesses.", hourlyRate: 15 },
    "u-farhana": { bio: "Brand designer for cafes, clothing pages and small shops. Logo, menu and social media kits in Figma.", hourlyRate: 12 },
    "u-mehedi": { bio: "SEO writer for travel, gadget and e-commerce blogs. Clear English, no copied text.", hourlyRate: 10 },
    "u-sadia": { bio: "Facebook ads and social media marketer for clothing and food businesses in Dhaka.", hourlyRate: 14 },
    "u-imran": { bio: "Short-form video editor. Reels with Bangla subtitles, fast cuts and clean sound.", hourlyRate: 11 },
    "u-tasnim": { bio: "Excel and Google Sheets specialist. Product lists, customer data cleaning and reports.", hourlyRate: 8 },
    "u-shakil": { bio: "WordPress and WooCommerce fixer. Speed, checkout bugs and small shop changes.", hourlyRate: 13 },
  };
  for (const u of users) Object.assign(u, { bio: "", hourlyRate: 0 }, profiles[u.id] || {});
  for (const u of users) await store.insert("users", u);

  const openTasks = [
    ["Landing page for a coaching centre in Uttara", "Development", 120, 6, "u-tanvir", "We run a small coaching centre for HSC students and need a one-page site with course list, batch timings and a form that sends enquiries to our WhatsApp. Mobile view matters most, most parents open it from Facebook.", "Responsive landing page, enquiry form, Google Maps embed, deployed link"],
    ["Fix checkout bug on our WooCommerce shop", "Development", 65, 3, "u-rakib", "Customers are dropping off at checkout since last week's update. The bKash option disappears on mobile. Need someone to find the cause and fix it without breaking the current theme.", "Bug fixed on live site, short note on what caused it"],
    ["Logo and visiting card for a tea stall chain", "Design", 45, 5, "u-nusrat", "We have three tea stalls in Mirpur and want one clean logo we can use on cups, signboard and Facebook page. Bengali name with English below it. Two or three options first, then final files.", "Logo in PNG/SVG/PDF, visiting card design, colour codes"],
    ["Facebook page cover and 10 post templates", "Design", 38, 4, "u-tanvir", "Clothing page selling panjabi and kurti. Need a cover photo design plus reusable post templates in Canva so my staff can change price and photo themselves.", "Cover design, 10 editable Canva templates"],
    ["Write 5 blog posts for a travel page", "Writing", 50, 7, "u-nusrat", "Posts about Sajek, Saint Martin, Bandarban, Cox's Bazar and Sylhet. Around 700 words each, with bus fare, hotel cost range and best time to visit. Simple English, no copied text.", "5 articles in Google Docs, headings and meta description included"],
    ["Product descriptions for 40 saree listings", "Writing", 32, 4, "u-rakib", "Each description 60-80 words: fabric, work type, occasion, care instruction. I will give photos and basic details in a sheet, you write the text.", "Completed sheet with 40 descriptions"],
    ["Run Facebook ads for Eid panjabi collection", "Marketing", 90, 8, "u-tanvir", "Budget for ads is separate, this is your service charge for 10 days. Target men 22-40 in Dhaka and Chattogram. Need daily report screenshot and you must have run clothing ads before.", "Campaign setup, daily report, final summary"],
    ["Instagram reels plan for a burger shop", "Marketing", 55, 6, "u-nusrat", "Small burger shop in Dhanmondi. Need a 2-week content plan: 8 reel ideas with hooks, caption and hashtags. Shooting we will do ourselves with phone.", "Content calendar document with scripts"],
    ["Edit 6 short reels from raw phone footage", "Other", 48, 3, "u-rakib", "Raw clips are 2-4 minutes each, need 30-45 second reels with Bangla subtitles, zoom cuts and trending audio suggestion. Files will be shared through Drive.", "6 edited reels in 9:16, subtitles burned in"],
    ["Wedding highlight video, 3 minutes", "Other", 150, 10, "u-nusrat", "We have full day footage from two cameras. Need a 3 minute highlight with colour correction and our chosen song. Previous wedding work sample is a must.", "3 minute highlight in 1080p, one revision included"],
    ["Enter 800 product rows into Excel sheet", "Other", 28, 2, "u-tanvir", "Copy product name, price, size and stock from our notebook photos into the given Excel format. Accuracy is more important than speed, I will check random rows.", "Completed Excel file, no duplicate rows"],
    ["Clean and organise a customer list of 2,000 rows", "Other", 35, 5, "u-rakib", "List has duplicate phone numbers, mixed Bangla/English names and missing areas. Need duplicates removed and columns split properly for SMS campaign.", "Cleaned sheet plus a short summary of what was removed"],
    ["Portfolio site for a photographer", "Development", 180, 12, "u-nusrat", "Gallery-first portfolio with categories for wedding, portrait and product work. Client wants to upload photos himself later, so keep the admin side simple. Fast loading is important.", "Live portfolio site, gallery categories, contact form"],
    ["Menu design for a cafe in Banani", "Design", 60, 6, "u-tanvir", "Two-page printed menu plus a QR version for table. We already have logo and colours. Around 45 items with prices, print-ready file needed.", "Print-ready PDF, QR menu image, source file"],
  ];

  let i = 1;
  for (const [title, category, budget, deadlineDays, clientId, description, deliverables] of openTasks) {
    await store.insert("tasks", {
      id: `t-open-${i}`, title, category, budget, description, deliverables,
      clientId, status: "Open", deadline: fromNow(deadlineDays),
      createdAt: ago(15 - i), acceptedProposalId: null, submission: null,
    });
    i += 1;
  }

  // Finished work, so Top Freelancers and earnings are calculated from
  // real payment records instead of typed-in numbers.
  const finished = [
    ["t-done-1", "Online class booking page", "Development", 220, "u-tanvir", "u-arif", 210, 34],
    ["t-done-2", "Restaurant brand identity pack", "Design", 140, "u-nusrat", "u-farhana", 135, 28],
    ["t-done-3", "SEO articles for a gadget blog", "Writing", 80, "u-rakib", "u-mehedi", 75, 24],
    ["t-done-4", "Ramadan offer campaign design and ads", "Marketing", 110, "u-tanvir", "u-sadia", 105, 20],
    ["t-done-5", "Product launch teaser video", "Other", 95, "u-nusrat", "u-imran", 90, 17],
    ["t-done-6", "Inventory sheet automation", "Other", 60, "u-rakib", "u-tasnim", 58, 13],
    ["t-done-7", "Fix slow WordPress homepage", "Development", 70, "u-tanvir", "u-shakil", 68, 9],
    ["t-done-8", "E-commerce product page redesign", "Development", 160, "u-rakib", "u-arif", 155, 6],
  ];
  for (const [id, title, category, budget, clientId, freelancerId, amount, daysAgo] of finished) {
    const proposalId = `p-${id}`;
    await store.insert("tasks", {
      id, title, category, budget, clientId, status: "Completed",
      description: "Completed through SkillSwap.", deliverables: "Delivered and approved by the client.",
      deadline: ago(daysAgo - 4), createdAt: ago(daysAgo + 6),
      acceptedProposalId: proposalId,
      submission: { link: "https://example.com/delivered-work", message: "Final files shared with the client.", submittedAt: ago(daysAgo + 1), approvedAt: ago(daysAgo) },
    });
    await store.insert("proposals", {
      id: proposalId, taskId: id, freelancerId, proposedBudget: amount,
      estimatedDays: 4, coverNote: "I have done similar work before and can start right away.",
      status: "Completed", createdAt: ago(daysAgo + 5),
    });
    await store.insert("payments", {
      id: `pay-${id}`, taskId: id, proposalId, clientId, freelancerId,
      amount, status: "released", mode: "seed", createdAt: ago(daysAgo + 4), releasedAt: ago(daysAgo),
    });
  }


  // Client reviews for finished work, so ratings are computed from records.
  const reviewNotes = [
    ["t-done-1", "u-tanvir", "u-arif", 5, "Booking page was ready before the deadline and parents found it easy to use."],
    ["t-done-2", "u-nusrat", "u-farhana", 5, "Clean logo options and final files were print-ready. Very easy to work with."],
    ["t-done-3", "u-rakib", "u-mehedi", 4, "Good research and simple writing. Needed one small revision, done quickly."],
    ["t-done-4", "u-tanvir", "u-sadia", 5, "Daily ad reports were clear and sales improved during the campaign."],
    ["t-done-5", "u-nusrat", "u-imran", 5, "Teaser video looked professional and subtitles were accurate."],
    ["t-done-6", "u-rakib", "u-tasnim", 4, "Sheet was organised well and duplicates were removed carefully."],
    ["t-done-7", "u-tanvir", "u-shakil", 5, "Homepage speed problem found and fixed the same day."],
    ["t-done-8", "u-rakib", "u-arif", 5, "Product page redesign was clean and mobile checkout worked smoothly."],
  ];
  for (const [taskId, reviewerId, revieweeId, rating, comment] of reviewNotes) {
    const reviewer = users.find((u) => u.id === reviewerId);
    const reviewee = users.find((u) => u.id === revieweeId);
    await store.insert("reviews", {
      id: `review-${taskId}`, taskId, reviewerId, revieweeId,
      reviewer_email: reviewer.email, reviewee_email: reviewee.email,
      rating, comment, createdAt: ago(3), created_at: ago(3),
    });
  }

  // A few pending proposals on open tasks so client dashboards have data.
  const pending = [
    ["t-open-1", "u-arif", 110, 5, "I built two coaching centre sites last year. I can finish the landing page with the WhatsApp form in five days."],
    ["t-open-1", "u-shakil", 95, 7, "WordPress developer with 3 years of experience. I will make it fast and easy to update."],
    ["t-open-3", "u-farhana", 42, 4, "I design logos for small businesses in Dhaka. I will share three directions before finalising."],
    ["t-open-9", "u-imran", 45, 2, "I edit reels daily for two food pages. Bangla subtitles and fast cuts are my regular work."],
  ];
  let j = 1;
  for (const [taskId, freelancerId, proposedBudget, estimatedDays, coverNote] of pending) {
    await store.insert("proposals", {
      id: `p-pending-${j}`, taskId, freelancerId, proposedBudget, estimatedDays,
      coverNote, status: "Pending", createdAt: ago(j),
    });
    j += 1;
  }
}
