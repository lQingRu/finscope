// Drives the Investments page against the real API and a disposable PostgreSQL database.
// Only Google sign-in is replaced. Run from the repository root:
//   FINSCOPE_TEST_DATABASE_URL=... node docs/super-board/runs/issue-39-qa-v1/real-stack.mjs
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const out = dirname(fileURLToPath(import.meta.url));
const root = resolve(out, "../../../..");
const load = async (app, name) => import(pathToFileURL(createRequire(join(root, app, "package.json")).resolve(name)).href);
const api = (path) => import(pathToFileURL(join(root, "apps/api/src", path)).href);
const { default: pg } = await load("apps/api", "pg");
const { drizzle } = await load("apps/api", "drizzle-orm/node-postgres");
const pw = await load("apps/web", "playwright-core");
const chromium = pw.chromium ?? pw.default.chromium;
const { createServer } = await import(pathToFileURL(join(root, "apps/web/node_modules/vite/dist/node/index.js")).href);
const { createApi } = await api("app/create-api.ts");
const { migrateDatabase } = await api("infrastructure/postgres.ts");
const mod = async (dir, name) => ({ ...(await api(`${dir}/${dir}.repository.ts`)), ...(await api(`${dir}/${dir}.service.ts`)) })[name];

const pool = new pg.Pool({ connectionString: process.env.FINSCOPE_TEST_DATABASE_URL });
await migrateDatabase(pool);
const db = drizzle(pool);
const ownerUserId = randomUUID();
const web = await createServer({
  root: join(root, "apps/web"), configFile: join(root, "apps/web/vite.config.ts"),
  server: { host: "127.0.0.1", port: 0 },
  define: {
    "import.meta.env.VITE_SUPABASE_URL": JSON.stringify("https://finscope-test.supabase.co"),
    "import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY": JSON.stringify("sb_publishable_finscope-browser-tests"),
    "import.meta.env.VITE_API_URL": JSON.stringify("https://finscope-api.test"),
  },
});
await web.listen();
const address = web.resolvedUrls.local[0];
const app = await createApi({
  checkDatabase: async () => {}, corsOrigin: new URL(address).origin, reportError: (error) => console.error("API error", error),
  workspace: {
    authorize: async (header) => header === "Bearer owner" ? { status: "authorized", ownerUserId }
      : { status: header ? "forbidden" : "unauthenticated" },
    financialAccountService: (await mod("financial-accounts", "createFinancialAccountService"))((await mod("financial-accounts", "createFinancialAccountRepository"))(db)),
    transactionService: (await mod("transactions", "createTransactionService"))((await mod("transactions", "createTransactionRepository"))(db)),
    transferService: (await mod("transfers", "createTransferService"))((await mod("transfers", "createTransferRepository"))(db)),
    etfTradeService: (await mod("etf-trades", "createEtfTradeService"))((await mod("etf-trades", "createEtfTradeRepository"))(db)),
  },
});
const call = async (method, url, payload) => {
  const response = await app.inject({ method, url, payload, headers: { authorization: "Bearer owner" } });
  assert.ok(response.statusCode < 300, `${method} ${url} ${response.statusCode} ${response.body}`);
  return response.body ? response.json() : undefined;
};
const open = (name, type = "brokerage", openingBalance = "2000") =>
  call("POST", "/financial-accounts", { name, type, currency: "SGD", openingDate: "2026-11-01", openingBalance });
const bank = await open("Everyday banking", "bank");
const main = await open("ETF brokerage");
const long = await open(`Long brokerage ${"W".repeat(85)}`, "brokerage", "999999999999.99");
const trade = (accountId, details) => call("POST", "/etf-trades", {
  accountId, ticker: "ES3", exchange: "SGX", currency: "SGD", type: "buy", date: "2026-11-02",
  quantity: "10", executionPrice: "50", fee: "2", ...details,
});
await trade(main.id);
await trade(main.id, { type: "sell", date: "2026-11-03", quantity: "2", executionPrice: "60" });
await trade(long.id, { ticker: "LARGE", quantity: "1234567.12345678", executionPrice: "98765.12345678" });

const browser = await chromium.launch({ channel: process.env.FINSCOPE_BROWSER_CHANNEL || undefined });
const user = { id: ownerUserId, email: "owner@example.test", aud: "authenticated", app_metadata: {}, user_metadata: {}, created_at: "2026-01-01T00:00:00Z" };
const session = { access_token: "owner", refresh_token: "r", token_type: "bearer", expires_at: Math.floor(Date.now() / 1000) + 3600, user };
const context = await browser.newContext({ viewport: { width: 1920, height: 1080 }, storageState: { cookies: [], origins: [{
  origin: new URL(address).origin, localStorage: [{ name: "sb-finscope-test-auth-token", value: JSON.stringify(session) }] }] } });
const page = await context.newPage();
page.setDefaultTimeout(20000);
const problems = [];
page.on("pageerror", (error) => problems.push(`pageerror: ${error.message}`));
page.on("console", (message) => { if (message.type() === "error") problems.push(`console: ${message.text()}`); });
await page.route("https://finscope-test.supabase.co/**", (route) => route.fulfill({ json: user }));
await page.route("https://finscope-api.test/**", async (route) => {
  const request = route.request();
  const url = new URL(request.url());
  const headers = { ...request.headers() };
  delete headers["content-length"];
  const response = await app.inject({ method: request.method(), url: url.pathname + url.search, headers, payload: request.postData() ?? undefined });
  if (response.statusCode >= 500) problems.push(`${request.method()} ${url.pathname} ${response.statusCode}`);
  await route.fulfill({ status: response.statusCode, headers: response.headers, body: response.body });
});

const passed = [];
const step = async (name, run) => { await run(); passed.push(name); console.log("ok", name); };
const shot = (name) => page.screenshot({ path: join(out, `${name}.png`), fullPage: false });
const region = page.getByRole("region", { name: "Brokerage holdings" });
const metric = (scope, label, value) => scope.getByText(label, { exact: true }).locator("xpath=following-sibling::dd").getByText(value, { exact: true }).waitFor();
const selector = page.getByLabel("Brokerage account", { exact: true });
const summary = region.locator("article > dl");
const fits = async (label) => assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), true, label);

try {
  await step("AC1 Accounts offers holdings for brokerage accounts only and encodes the account", async () => {
    await page.goto(new URL("/accounts", address).href);
    await page.getByRole("link", { name: `View holdings for ${main.name}` }).waitFor();
    assert.equal(await page.getByRole("link", { name: `View holdings for ${bank.name}` }).count(), 0);
    await shot("ac1-accounts-desktop");
    await page.getByRole("link", { name: `View holdings for ${main.name}` }).press("Enter");
    await page.waitForURL(`**/investments?account=${main.id}`);
    await metric(summary, "Units", "8");
    await shot("desktop");
  });
  await step("AC2 no account shows the selector; refresh and Back keep the account; a bank account is refused", async () => {
    await page.reload();
    await metric(summary, "Units", "8");
    await page.getByRole("link", { name: "Investments", exact: true }).click();
    await page.waitForURL((url) => url.pathname === "/investments" && !url.search);
    assert.equal(await region.count(), 0);
    await shot("ac2-choose-account-desktop");
    await page.goBack();
    await metric(summary, "Units", "8");
    await page.goto(new URL(`/investments?account=${bank.id}`, address).href);
    await page.getByRole("alert").filter({ hasText: "This isn’t one of your available brokerage accounts." }).waitFor();
    await shot("ac2-unavailable-desktop");
    await selector.selectOption(main.id);
    await metric(summary, "Units", "8");
  });
  await step("AC3 exact holdings and trade history from the real API", async () => {
    await metric(summary, "Remaining cost basis", "SGD 401.60");
    await metric(summary, "Average cost per unit", "SGD 50.20");
    await region.getByText("Awaiting price").waitFor();
    await region.getByText("SGD 1,616.00", { exact: true }).waitFor();
    await region.getByText("Trades and cash movements").press("Enter");
    const sale = region.locator("details li").first();
    await sale.getByText("3 Nov 2026").waitFor();
    await metric(sale, "Brokerage cash movement", "SGD 118.00");
    await metric(sale, "Realised P&L", "SGD 17.60");
    await metric(region.locator("details li").nth(1), "Brokerage cash movement", "-SGD 502.00");
  });
  await step("AC4 correction: restriction, validation, real API rejection, recovery, refreshed cash", async () => {
    await page.setViewportSize({ width: 375, height: 667 });
    const entries = region.locator("details li");
    await entries.nth(1).getByRole("button", { name: "Edit context" }).waitFor();
    assert.equal(await entries.nth(1).getByRole("button", { name: "Delete trade" }).count(), 0);
    const latest = entries.first();
    await latest.getByRole("button", { name: "Edit trade" }).press("Enter");
    const save = latest.getByRole("button", { name: "Save changes" });
    await latest.getByLabel("Quantity").fill("-1");
    await save.press("Enter");
    await latest.getByText(/Enter a positive quantity/).waitFor();
    await latest.getByLabel("Quantity").fill("25");
    await save.press("Enter");
    await latest.getByRole("alert").filter({ hasText: "exceeds available units" }).waitFor();
    await shot("ac4-rejected-correction-mobile");
    await fits("rejected correction at 375px");
    await latest.getByLabel("Quantity").fill("4");
    await save.press("Enter");
    await latest.getByRole("status").filter({ hasText: "Trade updated." }).waitFor();
    await metric(summary, "Units", "6");
    await region.getByText("SGD 1,736.00", { exact: true }).waitFor();
  });
  await step("AC4 deletion: confirmation, cancel, refreshed holdings, history and cash", async () => {
    const remove = region.locator("details li").first().getByRole("button", { name: "Delete trade" });
    const dialog = page.getByRole("dialog", { name: "Delete this ETF trade?" });
    await remove.press("Enter");
    await dialog.waitFor();
    await shot("ac4-confirm-deletion-mobile");
    await page.keyboard.press("Escape");
    await metric(summary, "Units", "6");
    await remove.press("Enter");
    await dialog.getByRole("button", { name: "Delete trade" }).press("Enter");
    await region.getByText("Trade deleted.").waitFor();
    await metric(summary, "Units", "10");
    await region.getByText("SGD 1,498.00", { exact: true }).waitFor();
    assert.equal(await region.locator("details li").count(), 1);
  });
  await step("AC5 long names and large values fit, with several accounts in the selector", async () => {
    await selector.selectOption(long.id);
    await region.getByRole("heading", { name: long.name, exact: true }).waitFor();
    await metric(summary, "Units", "1234567.12345678");
    await region.getByText("Trades and cash movements").press("Enter");
    for (const width of [1920, 1024, 768, 375, 320]) {
      await page.setViewportSize({ width, height: 800 });
      await fits(`long account at ${width}px`);
    }
    await page.setViewportSize({ width: 375, height: 667 });
    await page.evaluate(() => scrollTo(0, 0));
    await shot("ac5-long-values-mobile");
  });
  await step("Screens at tablet and mobile", async () => {
    await page.goto(new URL(`/investments?account=${main.id}`, address).href);
    await metric(summary, "Units", "10");
    await page.setViewportSize({ width: 1024, height: 768 });
    await fits("tablet");
    await shot("tablet");
    await page.setViewportSize({ width: 375, height: 667 });
    await fits("mobile");
    await shot("mobile");
  });
  await step("AC6 an ETF trade recorded through Quick actions links to the account's holdings", async () => {
    await page.setViewportSize({ width: 1920, height: 1080 });
    await page.goto(address);
    await page.getByRole("button", { name: "Quick actions" }).press("Enter");
    await page.getByRole("button", { name: "Record an ETF trade" }).click();
    const dialog = page.getByRole("dialog", { name: "Record an ETF trade" });
    await dialog.getByLabel("Brokerage account").selectOption(main.id);
    await dialog.getByLabel("ETF ticker").fill("ES3");
    await dialog.getByLabel("Exchange (optional)").fill("SGX");
    await dialog.getByLabel("Trade date").fill("2026-11-04");
    await dialog.getByLabel("Quantity").fill("1");
    await dialog.getByLabel("Execution price per unit (SGD)").fill("50");
    await dialog.getByRole("button", { name: "Record trade", exact: true }).click();
    const link = page.getByRole("link", { name: "View brokerage holdings" });
    await link.waitFor();
    await shot("ac6-recorded-desktop");
    await link.press("Enter");
    await page.waitForURL(`**/investments?account=${main.id}`);
    await metric(summary, "Units", "11");
    await region.getByText("SGD 1,448.00", { exact: true }).waitFor();
  });
  // The rejected correction makes Chrome log one expected 409.
  const unexpected = problems.filter((problem) => !problem.includes("409"));
  assert.deepEqual(unexpected, []);
  console.log(`${passed.length} steps passed; no page errors, 5xx or unexpected console errors`);
} catch (error) {
  await shot("failure").catch(() => {});
  console.error("problems", problems);
  throw error;
} finally {
  await browser.close();
  await web.close();
  await app.close();
  await pool.end();
}
