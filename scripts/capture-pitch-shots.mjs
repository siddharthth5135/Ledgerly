/**
 * Capture live product screenshots for the client pitch deck.
 * node scripts/capture-pitch-shots.mjs [baseUrl]
 */
import { chromium } from "playwright";
import { mkdirSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";

const BASE = process.argv[2] || "http://localhost:3000";
const OUT = join(dirname(fileURLToPath(import.meta.url)), "..", "pitch-assets");
mkdirSync(OUT, { recursive: true });

const pages = [
  { file: "01-landing.png", path: "/", wait: 1200 },
  { file: "02-pricing.png", path: "/pricing", wait: 800 },
  { file: "03-dashboard.png", path: "/dashboard", wait: 1500 },
  { file: "04-new-bill.png", path: "/invoices/manual", wait: 1500 },
  { file: "05-invoices.png", path: "/invoices", wait: 1200 },
  { file: "06-quotes.png", path: "/documents?tab=quotes", wait: 1500 },
  { file: "07-challans.png", path: "/documents?tab=challans", wait: 1500 },
  { file: "08-products.png", path: "/products", wait: 1200 },
  { file: "09-inventory.png", path: "/inventory?tab=bills", wait: 1500 },
  { file: "10-collections.png", path: "/collections", wait: 1500 },
  { file: "11-payments.png", path: "/payments", wait: 1500 },
  { file: "12-books.png", path: "/books", wait: 1500 },
  { file: "13-reports.png", path: "/reports", wait: 1200 },
  { file: "14-time.png", path: "/time", wait: 1200 },
  { file: "15-events.png", path: "/events", wait: 1000 },
];

const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({
  viewport: { width: 1440, height: 900 },
  deviceScaleFactor: 1.5,
});
const page = await context.newPage();

await page.goto(`${BASE}/login`, { waitUntil: "domcontentloaded" });
await page.fill('input[name="email"], input[type="email"], input[placeholder*="you@"]', "owner@demopackers.in").catch(async () => {
  const email = page.getByLabel(/email|phone/i).first();
  await email.fill("owner@demopackers.in");
});
const pwd = page.getByLabel(/^password$/i).first();
await pwd.fill("Password@123");
await page.getByRole("button", { name: /sign in/i }).click();
await page.waitForURL(/dashboard|invoices|home/i, { timeout: 20000 }).catch(() => {});
await page.waitForTimeout(800);

for (const shot of pages) {
  const dest = join(OUT, shot.file);
  try {
    await page.goto(`${BASE}${shot.path}`, { waitUntil: "networkidle", timeout: 45000 });
  } catch {
    await page.goto(`${BASE}${shot.path}`, { waitUntil: "domcontentloaded", timeout: 45000 });
  }
  await page.waitForTimeout(shot.wait);
  // Hide Next.js dev overlay if present
  await page.evaluate(() => {
    for (const el of document.querySelectorAll("nextjs-portal, [data-nextjs-toast]")) el.remove();
  }).catch(() => {});
  await page.screenshot({ path: dest, fullPage: false });
  console.log("OK", shot.file);
}

await browser.close();
console.log("Saved to", OUT);
