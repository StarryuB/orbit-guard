/**
 * Checks the page a person actually sees, against the live testnet contract.
 *
 *   cd web && npm install && npm run check:ui
 *
 * Serves this folder over HTTP (file:// breaks the vendored SDK), opens it in
 * Chromium, and asserts the states: live numbers, empty history, loading,
 * a failed RPC, and the mobile layout. Saves one screenshot per state into
 * web/screenshots/.
 *
 * Nothing is hardcoded from a previous run: the expected payment count comes
 * from the same RPC the page uses, so the check keeps working as the guard is
 * used.
 */
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import { chromium } from "playwright";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const shots = path.join(root, "screenshots");
const PORT = 4318;
const RPC_HOST = "soroban-testnet.stellar.org";
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".png": "image/png" };

let failures = 0;
const check = (label, actual, expected) => {
  const ok = String(actual).trim() === String(expected).trim();
  console.log(`${ok ? "ok  " : "FAIL"} ${label}: ${JSON.stringify(actual)}${ok ? "" : ` (expected ${JSON.stringify(expected)})`}`);
  if (!ok) failures++;
};
const checkMatch = (label, actual, pattern) => {
  const ok = pattern.test(String(actual));
  console.log(`${ok ? "ok  " : "FAIL"} ${label}: ${JSON.stringify(actual)}${ok ? "" : ` (expected ${pattern})`}`);
  if (!ok) failures++;
};

fs.mkdirSync(shots, { recursive: true });

const server = http.createServer((request, response) => {
  const relative = request.url === "/" ? "/index.html" : request.url.split("?")[0];
  const file = path.join(root, path.normalize(relative));
  if (!file.startsWith(root) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    response.writeHead(404);
    response.end("not found");
    return;
  }
  response.writeHead(200, { "content-type": TYPES[path.extname(file)] ?? "application/octet-stream" });
  response.end(fs.readFileSync(file));
});

const browser = await chromium.launch();

try {
  await new Promise((resolve) => server.listen(PORT, resolve));
  const url = `http://127.0.0.1:${PORT}/`;

  // 1. Live page against the deployed contract.
  const page = await browser.newPage({ viewport: { width: 1100, height: 900 }, deviceScaleFactor: 2 });
  const consoleErrors = [];
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  page.on("pageerror", (error) => consoleErrors.push(String(error)));

  await page.goto(url, { waitUntil: "domcontentloaded" });
  await page.locator("#status").filter({ hasText: /^Live from testnet/ }).waitFor({ timeout: 30_000 });

  const stats = await page.locator(".stat .value").allInnerTexts();
  for (const [index, value] of stats.entries()) checkMatch(`stat ${index} is a number`, value, /^-?[\d,]+(\.\d+)?$/);
  const [limit, spent, left] = stats.map((value) => Number(value.replace(/,/g, "")));
  check("spent + left equals limit", (spent + left).toFixed(7), limit.toFixed(7));

  const allowed = await page.locator("#allowlist .chip").count();
  checkMatch("allowlist hint", await page.locator("#allow-hint").innerText(), /^\d+ allowed$/);
  checkMatch("payments hint", await page.locator("#payments-hint").innerText(), /^\d+ payments? in the last [\d,]+ ledgers$/);
  const payments = Number((await page.locator("#payments-hint").innerText()).match(/^(\d+)/)[1]);
  const rows = await page.locator("#payments .row:not(.head):not(.skeleton)").count();
  check("rendered rows match the count", rows, payments);
  if (payments === 0) {
    checkMatch("empty history text", await page.locator("#payments .empty").innerText(), /No payments yet/);
  } else {
    check("head row shown", await page.locator("#payments .row.head").count(), 1);
  }
  checkMatch("status line", await page.locator("#status").innerText(), /^Live from testnet, ledger \d+$/);
  check("console errors", consoleErrors.length, 0);
  await page.screenshot({ path: path.join(shots, "live.png"), fullPage: true });

  // 2. Loading: hold the RPC so the skeletons stay on screen.
  const loading = await browser.newPage({ viewport: { width: 1100, height: 900 }, deviceScaleFactor: 2 });
  await loading.route(`**${RPC_HOST}**`, async (route) => {
    await sleep(4_000);
    await route.continue();
  });
  await loading.goto(url, { waitUntil: "domcontentloaded" });
  await loading.locator("#stats .value", { hasText: "--" }).first().waitFor();
  check("loading skeletons in payments", await loading.locator("#payments .skeleton").count(), 3);
  check("stats marked busy", await loading.locator("#stats").getAttribute("aria-busy"), "true");
  await loading.screenshot({ path: path.join(shots, "loading.png"), fullPage: true });

  // 3. Failed RPC: dashes, a plain sentence, and a retry.
  const broken = await browser.newPage({ viewport: { width: 1100, height: 900 }, deviceScaleFactor: 2 });
  await broken.route(`**${RPC_HOST}**`, (route) => route.abort());
  await broken.goto(url, { waitUntil: "domcontentloaded" });
  await broken.locator("#retry").waitFor({ state: "visible", timeout: 30_000 });
  check("error dashes, no fake numbers", (await broken.locator(".stat .value").allInnerTexts()).join(" "), "-- -- --");
  checkMatch("error message", await broken.locator("#payments .empty").innerText(), /Could not read the contract/);
  await broken.screenshot({ path: path.join(shots, "error.png"), fullPage: true });

  // 4. Phone width: the same data, stacked with labels.
  const phone = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
  await phone.goto(url, { waitUntil: "domcontentloaded" });
  await phone.locator("#status").filter({ hasText: /^Live from testnet/ }).waitFor({ timeout: 30_000 });
  check("mobile stacks the stats", await phone.locator(".stats").evaluate((node) => getComputedStyle(node).gridTemplateColumns.split(" ").length), 1);
  if (payments > 0) {
    check("mobile row shows labels", await phone.locator("#payments .row span[data-label]").first().evaluate((node) => getComputedStyle(node, "::before").content !== "none"), true);
  }
  await phone.screenshot({ path: path.join(shots, "mobile.png"), fullPage: true });

  console.log(`\ncontract allowed recipients: ${allowed}`);
} catch (error) {
  console.error("ui check crashed:", error);
  failures++;
} finally {
  await browser.close();
  server.close();
}

process.exit(failures === 0 ? 0 : 1);
