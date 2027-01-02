// Checks issue 7 price entry on the Investments page against the real API and a disposable PostgreSQL database.
// Only Google sign-in is replaced. Run from the repository root:
//   FINSCOPE_TEST_DATABASE_URL=... node docs/super-board/runs/issue-7-qa-v1/real-stack.mjs
// Set FINSCOPE_EVIDENCE_DIR to save the screenshots of a later round elsewhere.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../../../..");
const out = resolve(process.env.FINSCOPE_EVIDENCE_DIR || here);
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
const main = await open("ETF brokerage");
const trade = (accountId, details) => call("POST", "/etf-trades", {
  accountId, ticker: "ES3", exchange: "SGX", currency: "SGD", type: "buy", date: "2026-11-02",
  quantity: "10", executionPrice: "50", fee: "2", ...details,
});
await trade(main.id);
await trade(main.id, { executionPrice: "60" });
await trade(main.id, { ticker: "G3B", quantity: "4", executionPrice: "3", fee: "0" });
const ledger = () => call("GET", `/financial-accounts/${main.id}/holdings`);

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
const es3 = page.getByRole("article").filter({ hasText: "ES3 · SGX" });
const g3b = page.getByRole("article").filter({ hasText: "G3B · SGX" });
const metric = (scope, label, value) => scope.locator("article > dl").or(scope.locator("> dl")).getByText(label, { exact: true })
  .locator("xpath=following-sibling::dd").getByText(value, { exact: true }).waitFor();
const holdingsStatus = page.getByRole("region", { name: "Holdings status" });
const fits = async (label) => assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), true, label);
const investments = new URL(`/investments?account=${main.id}`, address).href;
const enter = async (card, action, date, price) => {
  await card.getByRole("button", { name: new RegExp(`^${action} for`) }).press("Enter");
  await card.getByLabel("Quote date").fill(date);
  await card.getByLabel("Market price per unit (SGD)").fill(price);
  await card.getByRole("button", { name: "Save price" }).press("Enter");
};

try {
  await step("AC1 SGD 62 on 20 units costing SGD 1,104 gives SGD 1,240, SGD 136 and the quote date", async () => {
    await page.goto(investments);
    await es3.getByText("Awaiting price").waitFor();
    await shot("before-price-desktop");
    await enter(es3, "Enter price", "2026-11-10", "62");
    await es3.getByRole("status").filter({ hasText: "Saved SGD 62.00 for 10 Nov 2026." }).waitFor();
    await metric(es3, "Units", "20");
    await metric(es3, "Remaining cost basis", "SGD 1,104.00");
    await metric(es3, "Market value", "SGD 1,240.00");
    await metric(es3, "Unrealised P&L", "SGD 136.00");
    await es3.getByText("Priced on 10 Nov 2026").waitFor();
    await shot("desktop");
  });
  await step("AC3 the unpriced holding keeps units, cost and Awaiting price; Overview stays partial", async () => {
    await g3b.getByText("Awaiting price").waitFor();
    await metric(g3b, "Units", "4");
    await metric(g3b, "Remaining cost basis", "SGD 12.00");
    await page.goto(address);
    await holdingsStatus.getByText("1 holding awaiting a price", { exact: true }).waitFor();
    assert.equal(await holdingsStatus.getByText(/SGD/).count(), 0);
    await shot("overview-partial-desktop");
  });
  await step("AC4 a future date and nonpositive prices keep the active SGD 62 quote, in the form and through the API", async () => {
    await page.setViewportSize({ width: 375, height: 667 });
    await page.goto(investments);
    const before = await ledger();
    await enter(es3, "Update price", "2026-11-10", "0");
    await es3.getByText("Enter a positive SGD price").waitFor();
    await es3.getByLabel("Market price per unit (SGD)").fill("-5");
    await es3.getByRole("button", { name: "Save price" }).press("Enter");
    await es3.getByText("Enter a positive SGD price").waitFor();
    await es3.scrollIntoViewIfNeeded();
    await es3.getByLabel("Quote date").evaluate((node) => node.scrollIntoView({ block: "center" }));
    await shot("rejected-price-mobile");
    await es3.getByLabel("Market price per unit (SGD)").fill("70");
    await es3.getByLabel("Quote date").fill("9998-01-01");
    await es3.getByRole("button", { name: "Save price" }).press("Enter");
    await es3.getByText("Enter a quote date on or before today.").waitFor();
    for (const bad of [{ price: "0" }, { price: "-1" }, { date: "2026-02-30" }, { date: "9998-01-01" }]) {
      const response = await app.inject({ method: "POST", url: "/market-prices", headers: { authorization: "Bearer owner" },
        payload: { ticker: "ES3", exchange: "SGX", currency: "SGD", date: "2026-11-10", price: "70", ...bad } });
      assert.equal(response.statusCode, 400, JSON.stringify(bad));
    }
    assert.deepEqual(await ledger(), before);
    await metric(es3, "Market value", "SGD 1,240.00");
    await fits("rejected price at 375px");
  });
  await step("AC2 on mobile, SGD 63 for the same date gives SGD 1,260 and SGD 156; recorded trades are unchanged", async () => {
    await page.goto(investments);
    const { trades } = await ledger();
    await enter(es3, "Update price", "2026-11-10", "63");
    await es3.getByRole("status").filter({ hasText: "Saved SGD 63.00" }).waitFor();
    await metric(es3, "Market value", "SGD 1,260.00");
    await metric(es3, "Unrealised P&L", "SGD 156.00");
    await metric(es3, "Units", "20");
    await metric(es3, "Remaining cost basis", "SGD 1,104.00");
    await metric(es3, "Total fees", "SGD 4.00");
    assert.deepEqual((await ledger()).trades, trades);
    await es3.getByRole("heading").first().evaluate((node) => node.scrollIntoView());
    await shot("mobile");
    await fits("mobile");
    await page.setViewportSize({ width: 1024, height: 768 });
    await fits("tablet");
    await es3.getByRole("heading").first().evaluate((node) => node.scrollIntoView());
    await shot("tablet");
  });
  await step("AC2 a sale's realised profit is preserved by a price update", async () => {
    const sale = await trade(main.id, { type: "sell", date: "2026-11-12", quantity: "5", executionPrice: "65", fee: "1" });
    assert.equal(sale.realisedPnl, "48.00");
    await page.goto(investments);
    await enter(es3, "Update price", "2026-11-10", "62");
    await metric(es3, "Market value", "SGD 930.00");
    await metric(es3, "Unrealised P&L", "SGD 102.00");
    await metric(es3, "Realised P&L", "SGD 48.00");
    assert.deepEqual((await ledger()).trades[0], sale);
  });
  await step("An older quote entered later leaves the latest quote in use", async () => {
    await enter(es3, "Update price", "2026-11-09", "40");
    await es3.getByRole("status").filter({ hasText: "The valuation still uses the later quote from 10 Nov 2026." }).waitFor();
    await metric(es3, "Market value", "SGD 930.00");
  });
  await step("AC3 the first quote for the last unpriced holding completes the total", async () => {
    await page.setViewportSize({ width: 1920, height: 1080 });
    await page.goto(address);
    await holdingsStatus.getByText("1 holding awaiting a price", { exact: true }).waitFor();
    // Move between pages with links, so the partial status loaded above is still cached when Overview reopens.
    await page.getByRole("region", { name: "Financial accounts" }).getByRole("link", { name: /ETF brokerage/ }).click();
    await enter(g3b, "Enter price", "2026-11-10", "3.5");
    await metric(g3b, "Market value", "SGD 14.00");
    await page.getByRole("navigation", { name: "Primary navigation" }).getByRole("link", { name: "Overview" }).click();
    // Cash 2000 − 502 − 602 − 12 + 324 = 1208, plus 930 and 14.
    await holdingsStatus.getByText("SGD 2,152.00", { exact: true }).waitFor();
    assert.equal(await page.getByText(/holdings? awaiting (a )?price/).count(), 0);
    await shot("overview-complete-desktop");
    await page.setViewportSize({ width: 375, height: 667 });
    await holdingsStatus.evaluate((node) => node.scrollIntoView({ block: "center" }));
    await fits("Overview at 375px");
    await shot("overview-complete-mobile");
  });
  await step("AC5 direct reads and writes need the authorised owner", async () => {
    const payload = { ticker: "ES3", exchange: "SGX", currency: "SGD", date: "2026-11-11", price: "99" };
    const before = await ledger();
    for (const [authorization, expected] of [[undefined, 401], ["Bearer other", 403]]) {
      for (const [method, url] of [["POST", "/market-prices"], ["GET", "/portfolio"], ["GET", `/financial-accounts/${main.id}/holdings`]]) {
        const response = await app.inject({ method, url, headers: authorization ? { authorization } : {}, ...(method === "POST" ? { payload } : {}) });
        assert.equal(response.statusCode, expected, `${method} ${url}`);
      }
    }
    assert.deepEqual(await ledger(), before);
  });
  await step("R2 a price for an ETF whose only trade was deleted is refused with the reason, and a later buy awaits its first quote", async () => {
    const other = await open("Second brokerage");
    const details = { ticker: "A35", quantity: "10", executionPrice: "1.1", fee: "0" };
    const { id } = await trade(other.id, details);
    const a35 = page.getByRole("article").filter({ hasText: "A35 · SGX" });
    await page.goto(new URL(`/investments?account=${other.id}`, address).href);
    await a35.getByText("Awaiting price").waitFor();
    await call("DELETE", `/etf-trades/${id}`);
    await enter(a35, "Enter price", "2026-11-10", "1.2");
    await a35.getByRole("alert").filter({ hasText: "Record a trade in this ETF before entering its price." }).waitFor();
    await a35.getByLabel("Quote date").evaluate((node) => node.scrollIntoView({ block: "center" }));
    await fits("refused price at 375px");
    await shot("r2-no-trades-mobile");
    // Chrome logs the expected 400 as a console error.
    assert.match(problems.pop(), /status of 400/);
    await trade(other.id, details);
    await page.reload();
    await a35.getByText("Awaiting price").waitFor();
  });
  await step("R3 deleting an ETF's last trade in the dialog removes its price, so buying it again awaits a new one", async () => {
    const first = await open("Third brokerage");
    const second = await open("Fourth brokerage");
    const details = { ticker: "CLR", quantity: "10", executionPrice: "1", fee: "0" };
    await trade(first.id, details);
    await trade(second.id, details);
    const clr = page.getByRole("article").filter({ hasText: "CLR · SGX" });
    const visit = (account) => page.goto(new URL(`/investments?account=${account.id}`, address).href);
    const removeTrade = async (name) => {
      await clr.getByText("Trades and cash movements").click();
      await clr.getByRole("button", { name: "Delete trade" }).click();
      const dialog = page.getByRole("dialog");
      await dialog.getByText("Deleting your last trade in an ETF also removes its saved market prices.").waitFor();
      await fits("delete dialog at 375px");
      if (name) await shot(name);
      await dialog.getByRole("button", { name: "Delete trade" }).click();
      await clr.waitFor({ state: "detached" });
    };
    await visit(first);
    await enter(clr, "Enter price", "2026-11-10", "1.5");
    await metric(clr, "Market value", "SGD 15.00");
    await removeTrade("r3-delete-dialog-mobile");
    // The other account still holds the ETF, so its price stays.
    await visit(second);
    await metric(clr, "Market value", "SGD 15.00");
    await removeTrade();
    await trade(first.id, details);
    await visit(first);
    await clr.getByText("Awaiting price").waitFor();
    await clr.evaluate((node) => node.scrollIntoView());
    await shot("r3-bought-again-mobile");
    await page.goto(address);
    // A35 from the previous step and CLR both await a price.
    await holdingsStatus.getByText("2 holdings awaiting prices", { exact: true }).waitFor();
  });
  assert.deepEqual(problems, []);
  console.log(`${passed.length} steps passed; no page errors, 5xx or console errors`);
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
