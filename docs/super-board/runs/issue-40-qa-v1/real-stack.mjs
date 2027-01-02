// Drives Quick actions on every signed-in page against the real API and a disposable PostgreSQL database.
// Only Google sign-in is replaced. Run from the repository root:
//   FINSCOPE_TEST_DATABASE_URL=... node docs/super-board/runs/issue-40-qa-v1/real-stack.mjs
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
const savings = await open(`Long savings ${"W".repeat(85)}`, "bank", "999999999999.99");
const main = await open("ETF brokerage");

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

const unauthorized = async () => {
  for (const url of ["/transactions", "/transfers", "/etf-trades"]) {
    for (const [headers, status] of [[{}, 401], [{ authorization: "Bearer stranger" }, 403]]) {
      assert.equal((await app.inject({ method: "POST", url, payload: {}, headers })).statusCode, status, url);
    }
    assert.equal((await app.inject({ method: "POST", url, payload: {}, headers: { authorization: "Bearer owner" } })).statusCode, 400, url);
  }
};
const passed = [];
const step = async (name, run) => { await run(); passed.push(name); console.log("ok", name); };
const shot = (name) => page.screenshot({ path: join(out, `${name}.png`), fullPage: false });
const trigger = page.getByRole("button", { name: "Quick actions" });
const dialog = page.locator(".quick-action-dialog");
const confirm = page.getByRole("dialog", { name: "Discard unsaved changes?" });
const focused = (locator) => locator.and(page.locator(":focus")).waitFor();
const openAction = async (name) => {
  await trigger.press("Enter");
  await page.locator(".header-popover-action").filter({ hasText: name }).press("Enter");
  await dialog.waitFor();
};
const balance = async (account) => (await call("GET", "/financial-accounts?view=overview")).accounts.find(({ id }) => id === account.id).balance;
const pages = [["overview", "Overview", "/"], ["accounts", "Accounts", "/accounts"],
  ["transactions", "Transactions", `/transactions?account=${bank.id}`], ["investments", "Investments", `/investments?account=${main.id}`]];
const sizes = [["desktop", 1920, 1080], ["tablet", 1024, 768], ["mobile", 375, 667]];
const fits = async (label) => assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), true, label);

try {
  await step("AC1 menu and forms on all four pages at three sizes", async () => {
    for (const [slug, title, path] of pages) {
      await page.setViewportSize({ width: 1920, height: 1080 });
      await page.goto(new URL(path, address).href);
      await page.getByRole("heading", { name: title, exact: true, level: 1 }).waitFor();
      for (const [size, width, height] of sizes) {
        await page.setViewportSize({ width, height });
        for (const name of ["Record a transaction", "Transfer cash", "Record an ETF trade"]) {
          await openAction(name);
          await fits(`${title} ${name} ${size}`);
          const box = await dialog.boundingBox();
          if (size === "mobile") assert.deepEqual(box, { x: 0, y: 0, width, height });
          else assert.ok(box.width < width);
          if (name === "Record a transaction") await shot(`ac1-${slug}-${size}`);
          await page.keyboard.press("Escape");
          await dialog.waitFor({ state: "hidden" });
          await focused(trigger);
        }
      }
    }
  });
  await step("AC2 menu lists every action; the API refuses invalid and unauthorized writes", async () => {
    await page.setViewportSize({ width: 1920, height: 1080 });
    await trigger.press("Enter");
    assert.equal(await page.locator(".header-popover-action:visible").count(), 4);
    await shot("ac2-menu-desktop");
    await page.keyboard.press("Escape");
    await focused(trigger);
    await unauthorized();
  });
  await step("AC3 dirty draft survives repeated Escape and a navigation, then discards to the route", async () => {
    await page.setViewportSize({ width: 375, height: 667 });
    await page.goto(new URL("/accounts", address).href);
    await page.getByRole("link", { name: `View history for ${bank.name}` }).click();
    await page.waitForURL("**/transactions?account=*");
    await openAction("Record a transaction");
    const amount = dialog.getByLabel("Amount (SGD)");
    await amount.pressSequentially("7");
    for (let i = 0; i < 4; i++) {
      await page.keyboard.press("Escape");
      await focused(confirm.getByRole("button", { name: "Keep editing" }));
      if (i === 0) await shot("ac3-discard-prompt-mobile");
      await page.keyboard.press("Escape");
      await focused(amount);
    }
    assert.equal(await amount.inputValue(), "7");
    await page.evaluate(() => history.back());
    await confirm.getByRole("button", { name: "Keep editing" }).press("Enter");
    await focused(amount);
    await page.evaluate(() => history.back());
    await confirm.getByRole("button", { name: "Discard changes" }).press("Enter");
    await page.waitForURL("**/accounts");
    await focused(page.getByRole("heading", { name: "Accounts", exact: true, level: 1 }));
  });
  await step("AC4 Tab stays in each form in both presentations; real rejections keep the entries", async () => {
    for (const [, width, height] of [sizes[0], sizes[2]]) {
      await page.setViewportSize({ width, height });
      for (const name of ["Record a transaction", "Transfer cash", "Record an ETF trade"]) {
        await openAction(name);
        for (const key of ["Tab", "Shift+Tab"]) {
          for (let i = 0; i < 25; i++) {
            await page.keyboard.press(key);
            assert.equal(await dialog.evaluate((element) => element.contains(document.activeElement)), true, `${name} ${key} ${i}`);
          }
        }
        const unnamed = await dialog.locator("input, select, textarea").evaluateAll((all) => all.filter((e) => !e.labels?.length && !e.getAttribute("aria-label") && e.type !== "hidden").length);
        assert.equal(unnamed, 0);
        await page.keyboard.press("Escape");
        await dialog.waitFor({ state: "hidden" });
      }
    }
    await openAction("Record an ETF trade");
    await dialog.getByLabel("ETF ticker").fill("ES3");
    await dialog.getByLabel("Quantity").fill("1000");
    await dialog.getByLabel("Execution price per unit (SGD)").fill("50");
    const submit = dialog.getByRole("button", { name: "Record trade", exact: true });
    await submit.press("Enter");
    await dialog.getByRole("alert").first().waitFor();
    await focused(submit);
    assert.equal(await dialog.getByLabel("Quantity").inputValue(), "1000");
    await shot("ac4-rejected-trade-mobile");
    await dialog.getByRole("button", { name: "Close form" }).press("Enter");
    await confirm.getByRole("button", { name: "Discard changes" }).press("Enter");
  });
  await step("AC5 each save writes once, refreshes the page, announces and stays; the trade links to holdings", async () => {
    await page.setViewportSize({ width: 1920, height: 1080 });
    await page.goto(new URL(`/transactions?account=${bank.id}`, address).href);
    await openAction("Record a transaction");
    await dialog.getByLabel("Financial account").selectOption(bank.id);
    await dialog.getByLabel("Amount (SGD)").fill("12.34");
    await dialog.getByRole("button", { name: "Record transaction", exact: true }).dblclick();
    await page.getByRole("status").filter({ hasText: "Transaction recorded." }).waitFor();
    await page.getByRole("region", { name: "Transaction history" }).getByText(/12\.34/).first().waitFor();
    await shot("ac5-transaction-saved-desktop");
    assert.equal(await balance(bank), "1987.66", "a double click records one transaction");
    await focused(trigger);

    await page.goto(new URL(`/investments?account=${main.id}`, address).href);
    await openAction("Transfer cash");
    await dialog.getByLabel("Source financial account").selectOption(bank.id);
    await dialog.getByLabel("Destination financial account").selectOption(main.id);
    await dialog.getByLabel("Amount (SGD)").fill("100.00");
    await dialog.getByRole("button", { name: "Record transfer", exact: true }).press("Enter");
    await page.getByRole("status").filter({ hasText: "Transfer recorded." }).waitFor();
    await page.getByRole("region", { name: "Brokerage holdings" }).getByText("SGD 2,100.00", { exact: true }).waitFor();
    assert.equal(new URL(page.url()).pathname, "/investments");
    assert.equal(await balance(bank), "1887.66");

    await page.goto(new URL("/accounts", address).href);
    await openAction("Record an ETF trade");
    await dialog.getByLabel("ETF ticker").fill("ES3");
    await dialog.getByLabel("Quantity").fill("3");
    await dialog.getByLabel("Execution price per unit (SGD)").fill("50");
    await dialog.getByRole("button", { name: "Record trade", exact: true }).press("Enter");
    const link = page.getByRole("link", { name: "View brokerage holdings" });
    await link.waitFor();
    assert.equal(new URL(page.url()).pathname, "/accounts");
    await shot("ac5-trade-saved-desktop");
    await link.press("Enter");
    await page.waitForURL(`**/investments?account=${main.id}`);
    await page.getByRole("region", { name: "Brokerage holdings" }).getByText("SGD 1,950.00", { exact: true }).first().waitFor();
    await shot("ac5-holdings-desktop");
  });
  await step("AC1 opening an account navigates to Accounts with the form ready", async () => {
    await trigger.press("Enter");
    await page.locator(".header-popover-action").filter({ hasText: "Open a financial account" }).press("Enter");
    await page.waitForURL("**/accounts?open=true");
    await focused(page.getByRole("textbox", { name: "Account name" }));
  });
  // The rejected trade makes Chrome log one expected 409.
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
