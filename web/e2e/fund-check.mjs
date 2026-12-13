// Focused check of the Savings tab against the contract mock. Usage: node e2e/fund-check.mjs <screenshotDir>
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { startMock } from "./mock-server.mjs";
const pw = await import("playwright").catch(() => import("/opt/npm-tools/node_modules/playwright/index.mjs"));
const shots = process.argv[2] || "e2e/shots"; mkdirSync(shots, { recursive: true });
const { server, port } = await startMock({ dist: new URL("../dist", import.meta.url).pathname });
const browser = await pw.chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, deviceScaleFactor: 1 });
const page = await ctx.newPage(); page.setDefaultTimeout(10000);
const errors = []; page.on("pageerror", (e) => errors.push(e.message));
try {
  await page.goto(`http://127.0.0.1:${port}/app/#/signin`);
  await page.getByText("Developer access with an agency API key").click();
  await page.getByLabel("Agency API key").fill("good-key"); await page.getByRole("button", { name: "Use API key" }).click();
  await page.getByRole("heading", { name: /Your trips|Good (morning|afternoon|evening)/ }).first().waitFor();
  if (await page.getByRole("heading", { name: "Your trips" }).count() === 0) { await page.evaluate(() => { location.hash = "#/trips"; }); await page.getByRole("heading", { name: "Your trips" }).waitFor(); }
  if (await page.getByRole("button", { name: "Plan your first trip" }).count()) {
    await page.getByRole("button", { name: "Plan your first trip" }).click();
    await page.getByLabel("Trip name").fill("London conference"); await page.getByLabel("From (airport code)").fill("abv");
    await page.getByLabel("To (city or airport)").fill("London"); await page.getByLabel("Start").fill("2026-12-10"); await page.getByLabel("End").fill("2026-12-17");
    await page.getByRole("button", { name: "Create trip" }).click();
  } else { await page.getByRole("link", { name: /London conference/ }).first().click().catch(() => {}); }
  await page.getByRole("heading", { name: "London conference" }).waitFor();
  await page.getByRole("tab", { name: "Savings" }).click();
  await page.getByLabel("Amount (USD)").first().fill("1200");
  await page.getByLabel("Description").first().fill("Return flights");
  await page.getByLabel("Already saved").fill("300");
  await page.getByLabel("Departure date").fill("2027-10-16");
  await page.getByRole("button", { name: "Save plan" }).click();
  await page.getByText("Savings plan saved.").waitFor();
  await page.getByText("Bucket A:").waitFor();
  await page.getByLabel("Saved now (USD)").fill("400");
  await page.getByRole("button", { name: "Check", exact: true }).click();
  await page.getByText(/^(Ahead of plan|On track|Behind plan): you have/).waitFor();
  await page.screenshot({ path: `${shots}/savings.png`, fullPage: true });
  console.log("OK savings tab: plan saved, buckets shown, check-in answered");
} catch (e) {
  await page.screenshot({ path: `${shots}/savings-fail.png`, fullPage: true });
  console.log("FAIL", e.message.split("\n").slice(0, 4).join(" | "));
  process.exitCode = 1;
} finally {
  if (errors.length) console.log("page errors:", errors);
  await browser.close(); server.close();
}
