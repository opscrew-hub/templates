// Signs in to Stalwart's admin page through the proxies, in a real browser.
import { chromium } from "playwright";
const { HOST, LOGIN, FIRST } = process.env;
const browser = await chromium.launch();
const page = await (await browser.newContext({ ignoreHTTPSErrors: true, locale: "en-US" })).newPage();
page.on("response", (r) => r.status() >= 400 && console.log("answer", r.status(), new URL(r.url()).pathname));
const text = async () => (await page.locator("body").innerText().catch(() => "")).replace(/\s+/g, " ").slice(0, 300);
await page.goto(`https://${HOST}/admin`, { waitUntil: "networkidle" });
let sent = false;
for (let i = 0; i < 8; i++) {
  console.log("page", new URL(page.url()).pathname, "|", await text());
  const secret = page.locator("input[type=password]:visible").first();
  const name = page.locator("input:visible:not([type=password]):not([type=checkbox])").first();
  if (sent && !(await secret.count())) break;
  if (!sent && (await name.count())) await name.fill(LOGIN);
  if (await secret.count()) { await secret.fill(FIRST); sent = true; }
  const button = page.locator("button[type=submit]:visible, button:visible").last();
  if (await secret.count()) await secret.press("Enter"); else if (await button.count()) await button.click();
  await page.waitForTimeout(4000);
}
await page.waitForLoadState("networkidle").catch(() => {});
const end = await text();
const good = sent && page.url().startsWith(`https://${HOST}/`) && !(await page.locator("input[type=password]:visible").count()) && !/invalid|incorrect|failed|error/i.test(end);
console.log("end", new URL(page.url()).pathname, "|", end);
console.log(good ? "ok   a browser signs in at the https address" : "FAIL a browser signs in at the https address");
await browser.close();
process.exit(good ? 0 : 1);
