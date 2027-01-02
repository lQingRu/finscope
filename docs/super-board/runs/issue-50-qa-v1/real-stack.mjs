// Records and corrects expenses against the real API and a disposable PostgreSQL database. Only Google sign-in
// is replaced. Run from the repository root:
//   FINSCOPE_TEST_DATABASE_URL=... node docs/super-board/runs/issue-50-qa-v1/real-stack.mjs
// With BEFORE=<checkout of the base commit> it only screenshots that checkout's form.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const out = dirname(fileURLToPath(import.meta.url));
const before = process.env.BEFORE;
const root = before ?? resolve(out, "../../../..");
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
const send = (method, url, payload, authorization = "Bearer owner") =>
  app.inject({ method, url, payload, headers: authorization ? { authorization } : {} });
const opened = await send("POST", "/financial-accounts", { name: "Everyday banking", type: "bank", currency: "SGD", openingDate: "2026-11-01", openingBalance: "2000" });
assert.ok(opened.statusCode < 300, opened.body);
const bank = opened.json();

const browser = await chromium.launch({ channel: process.env.FINSCOPE_BROWSER_CHANNEL || undefined });
const user = { id: ownerUserId, email: "owner@example.test", aud: "authenticated", app_metadata: {}, user_metadata: {}, created_at: "2026-01-01T00:00:00Z" };
const session = { access_token: "owner", refresh_token: "r", token_type: "bearer", expires_at: Math.floor(Date.now() / 1000) + 3600, user };
const context = await browser.newContext({ viewport: { width: 1920, height: 1080 }, storageState: { cookies: [], origins: [{
  origin: new URL(address).origin, localStorage: [{ name: "sb-finscope-test-auth-token", value: JSON.stringify(session) }] }] } });
const page = await context.newPage();
page.setDefaultTimeout(30000);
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

const sizes = [["desktop", 1920, 1080], ["tablet", 1024, 768], ["mobile", 375, 667]];
const dialog = page.getByRole("dialog", { name: "Record a transaction" });
const category = dialog.getByLabel("Category", { exact: true });
const needOrWant = dialog.getByLabel("Need or Want");
const openForm = async () => {
  await page.getByRole("button", { name: "Quick actions" }).click();
  await page.getByRole("button", { name: "Record a transaction" }).click();
  await category.waitFor();
};
const shot = (name) => page.screenshot({ path: join(out, `${name}.png`) });
// A closed native select hides its options, so the list is expanded for the picture only.
const listShot = async (name, field) => {
  await field.evaluate((element) => { element.size = element.options.length; element.style.height = "auto"; });
  await field.scrollIntoViewIfNeeded();
  await shot(name);
  await field.evaluate((element) => { element.removeAttribute("size"); element.style.height = ""; });
};
const passed = [];
const step = async (name, run) => { await run(); passed.push(name); console.log("ok", name); };
const saved = async () => (await pool.query(
  "SELECT type, category, need_or_want, amount FROM finscope_private.transactions WHERE owner_user_id = $1 ORDER BY created_at", [ownerUserId])).rows;

try {
  await page.goto(new URL(`/transactions?account=${bank.id}`, address).href);
  await page.getByRole("heading", { name: "Transactions", exact: true, level: 1 }).waitFor();
  if (before) {
    for (const [size, width, height] of sizes) {
      await page.setViewportSize({ width, height });
      await openForm();
      await listShot(`before-${size}`, category);
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
    }
  } else {
    const names = ["Transport", "Food", "Shopping", "Personal Care", "Entertainment", "Insurance", "Health", "Gifts", "Home", "Travel", "Others"];
    const wants = ["Entertainment", "Gifts", "Travel"];
    await step("AC1 AC2 form at three sizes: 11 categories, every default, no sideways scroll", async () => {
      for (const [size, width, height] of sizes) {
        await page.setViewportSize({ width, height });
        await openForm();
        assert.deepEqual(await category.locator("option").allTextContents(), names);
        for (const name of names) {
          await category.selectOption(name);
          assert.equal(await needOrWant.inputValue(), wants.includes(name) ? "Want" : "Need", name);
        }
        await category.selectOption("Entertainment");
        await listShot(`after-${size}`, category);
        await needOrWant.scrollIntoViewIfNeeded();
        await shot(`ac2-prefill-${size}`);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), true, size);
        await page.keyboard.press("Escape");
        await page.getByRole("button", { name: "Discard changes" }).click();
        await dialog.waitFor({ state: "hidden" });
      }
    });
    await step("AC2 keyboard override is saved, kept on correction, and cleared when corrected to income", async () => {
      await page.setViewportSize({ width: 1920, height: 1080 });
      await openForm();
      await dialog.getByLabel("Financial account").selectOption(bank.id);
      await dialog.getByLabel("Amount (SGD)").fill("12.34");
      await category.selectOption("Travel");
      await category.press("Tab");
      await needOrWant.and(page.locator(":focus")).waitFor();
      await page.keyboard.press("N");
      assert.equal(await needOrWant.inputValue(), "Need");
      await dialog.getByRole("button", { name: "Record transaction", exact: true }).click();
      await page.getByRole("status").filter({ hasText: "Transaction recorded." }).waitFor();
      assert.deepEqual(await saved(), [{ type: "expense", category: "Travel", need_or_want: "Need", amount: "12.34" }]);
      const history = page.getByRole("region", { name: "Transaction history" });
      const editor = history.getByRole("region", { name: "Edit transaction" });
      await history.getByRole("button", { name: /^Edit Travel transaction/ }).click();
      assert.equal(await editor.getByLabel("Need or Want").inputValue(), "Need");
      await editor.getByLabel("Amount (SGD)").fill("15.00");
      await shot("ac2-correction-desktop");
      await editor.getByRole("button", { name: "Save transaction" }).click();
      await editor.waitFor({ state: "hidden" });
      assert.deepEqual(await saved(), [{ type: "expense", category: "Travel", need_or_want: "Need", amount: "15.00" }]);
      await history.getByRole("button", { name: /^Edit Travel transaction/ }).click();
      await editor.getByLabel("Transaction type").selectOption("income");
      assert.equal(await editor.getByLabel("Need or Want").count(), 0);
      await editor.getByRole("button", { name: "Save transaction" }).click();
      await editor.waitFor({ state: "hidden" });
      assert.deepEqual(await saved(), [{ type: "income", category: "Other Income", need_or_want: null, amount: "15.00" }]);
    });
    await step("AC1 AC2 API refuses old categories, a missing or unknown value, Need on income and strangers", async () => {
      const expense = { accountId: bank.id, type: "expense", amount: "1.00", date: "2026-11-05", category: "Food", needOrWant: "Need" };
      const existing = (await send("GET", `/financial-accounts/${bank.id}/transactions`)).json().transactions[0].id;
      for (const [change, field] of [[{ category: "Bills" }, "category"], [{ category: "Other Expense" }, "category"], [{ category: "food" }, "category"],
        [{ needOrWant: undefined }, "needOrWant"], [{ needOrWant: null }, "needOrWant"], [{ needOrWant: "need" }, "needOrWant"],
        [{ type: "income", category: "Salary" }, "needOrWant"]]) {
        for (const [method, url] of [["POST", "/transactions"], ["PATCH", `/transactions/${existing}`]]) {
          const response = await send(method, url, { ...expense, ...change });
          assert.equal(response.statusCode, 400, `${method} ${JSON.stringify(change)} ${response.body}`);
          assert.ok(response.json().fieldErrors?.[field], `${method} ${response.body}`);
        }
      }
      assert.equal((await send("POST", "/transactions", expense, null)).statusCode, 401);
      assert.equal((await send("POST", "/transactions", expense, "Bearer stranger")).statusCode, 403);
      assert.equal((await saved()).length, 1);
    });
  }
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
