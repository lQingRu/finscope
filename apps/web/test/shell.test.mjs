import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { chromium } from "playwright-core";
import { createServer } from "vite";

const authOrigin = "https://finscope-test.supabase.co";
const apiOrigin = "https://finscope-api.test";
const user = {
  id: "50000000-0000-4000-8000-000000000001",
  email: "owner@example.test",
  user_metadata: { full_name: "Test Owner" },
  app_metadata: {},
  aud: "authenticated",
  created_at: "2026-01-01T00:00:00Z",
};
const session = {
  access_token: "test-access-token",
  refresh_token: "test-refresh-token",
  token_type: "bearer",
  expires_at: Math.floor(Date.now() / 1000) + 3600,
  user,
};
const historyAccounts = [
  { id: "50000000-0000-4000-8000-000000000010", name: "Everyday banking", type: "bank" },
  { id: "50000000-0000-4000-8000-000000000011", name: "ETF brokerage", type: "brokerage" },
].map((account) => ({
  ...account, openingDate: "2026-06-01", currency: "SGD",
  openingBalance: "0.00", balance: "0.00", earliestActivityDate: null,
}));

let server;
let browser;
let address;

before(async () => {
  server = await createServer({
    server: { host: "127.0.0.1", port: 0 },
    define: {
      "import.meta.env.VITE_SUPABASE_URL": JSON.stringify(authOrigin),
      "import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY": JSON.stringify("sb_publishable_finscope-browser-tests"),
      "import.meta.env.VITE_API_URL": JSON.stringify(apiOrigin),
    },
  });
  await server.listen();
  address = server.resolvedUrls.local[0];
  browser = await chromium.launch({ channel: process.env.FINSCOPE_BROWSER_CHANNEL || undefined });
});

after(async () => {
  await browser?.close();
  await server?.close();
});

async function openWorkspace(t, {
  viewport, signedIn = true, accountsStatus = 200, accounts = [], path = "/", readHistory, readHoldings, write,
  beforeGoto,
} = {}) {
  const records = [...accounts];
  const context = await browser.newContext({
    viewport,
    storageState: {
      cookies: [],
      origins: signedIn ? [{
        origin: new URL(address).origin,
        localStorage: [{ name: "sb-finscope-test-auth-token", value: JSON.stringify(session) }],
      }] : [],
    },
  });
  t.after(() => context.close());
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  await page.route(`${authOrigin}/auth/v1/**`, async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/logout")) return route.fulfill({ status: 204 });
    if (path.endsWith("/user")) return route.fulfill({ json: user });
    return route.abort();
  });
  await page.route(`${apiOrigin}/**`, async (route) => {
    if (route.request().headers().authorization !== `Bearer ${session.access_token}`) {
      return route.fulfill({ status: 401, json: { status: "unauthenticated" } });
    }
    const path = new URL(route.request().url()).pathname;
    if (route.request().method() !== "GET" && write) return write(route, records);
    if (path === "/financial-accounts") {
      const status = typeof accountsStatus === "function" ? accountsStatus(records) : accountsStatus;
      if (status !== 200) return route.fulfill({ status, json: {} });
      return route.fulfill({ json: {
        accounts: records,
        summary: {
          currency: "SGD", balance: records[0]?.balance ?? "0.00",
          income: "0.00", expenses: "0.00", netCashflow: "0.00",
          from: "2026-06-01", to: "2026-06-30",
        },
      } });
    }
    const holdingsAccount = records.find(({ id }) => path === `/financial-accounts/${id}/holdings`);
    if (holdingsAccount) {
      if (readHoldings) return readHoldings(route, holdingsAccount, records);
      return route.fulfill({ json: { holdings: [], trades: [] } });
    }
    const historyAccount = records.find(({ id }) => path === `/financial-accounts/${id}/transactions`);
    if (historyAccount) {
      if (readHistory) return readHistory(route, historyAccount, records);
      return route.fulfill({ json: { transactions: [], transfers: [] } });
    }
    if (path === "/portfolio") {
      return route.fulfill({ json: {
        currency: "SGD", knownSubtotal: records[0]?.balance ?? "0.00",
        valuation: "complete", unpricedHoldings: 0,
      } });
    }
    return route.abort();
  });
  await beforeGoto?.(page);
  await page.goto(new URL(path, address).href);
  return page;
}

test("keeps the desktop Overview link current when collapsing and reopening navigation", async (t) => {
  const page = await openWorkspace(t);
  await page.getByRole("heading", { name: "Overview", exact: true }).waitFor();
  const navigation = page.getByRole("navigation", { name: "Primary navigation" });
  const overview = navigation.getByRole("link", { name: "Overview" });
  const collapse = page.getByRole("button", { name: "Collapse navigation" });
  const expand = page.getByRole("button", { name: "Expand navigation" });

  assert.equal(await overview.getAttribute("aria-current"), "page");
  assert.equal(await collapse.getAttribute("aria-expanded"), "true");
  await collapse.press("Enter");
  assert.equal(await expand.getAttribute("aria-expanded"), "false");
  assert.equal(await overview.getAttribute("aria-current"), "page");
  await expand.press("Enter");
  assert.equal(await collapse.getAttribute("aria-expanded"), "true");
});

test("keeps keyboard focus within mobile navigation and returns it on dismissal", async (t) => {
  const page = await openWorkspace(t, { viewport: { width: 390, height: 844 } });
  const trigger = page.getByRole("button", { name: "Open navigation" });
  const drawer = page.getByRole("dialog", { name: "Navigation" });
  const close = drawer.getByRole("button", { name: "Close navigation" });

  await trigger.press("Enter");
  await drawer.waitFor();
  await close.and(page.locator(":focus")).waitFor();
  await page.keyboard.press("Shift+Tab");
  await drawer.getByRole("link", { name: "Investments" }).and(page.locator(":focus")).waitFor();
  await page.keyboard.press("Tab");
  await close.and(page.locator(":focus")).waitFor();
  await page.keyboard.press("Escape");
  await drawer.waitFor({ state: "hidden" });
  await trigger.and(page.locator(":focus")).waitFor();

  await trigger.press("Enter");
  await close.press("Enter");
  await drawer.waitFor({ state: "hidden" });
  await trigger.and(page.locator(":focus")).waitFor();
});

test("moves keyboard focus to desktop navigation when an open drawer becomes a sidebar", async (t) => {
  const page = await openWorkspace(t, { viewport: { width: 390, height: 844 } });
  const trigger = page.getByRole("button", { name: "Open navigation" });
  const drawer = page.getByRole("dialog", { name: "Navigation" });

  await trigger.press("Enter");
  await drawer.getByRole("button", { name: "Close navigation" }).and(page.locator(":focus")).waitFor();
  await page.setViewportSize({ width: 1024, height: 844 });
  await drawer.waitFor({ state: "hidden" });
  const overview = page.getByRole("navigation", { name: "Primary navigation" }).getByRole("link", { name: "Overview" });
  await overview.and(page.locator(":focus")).waitFor();
  assert.equal(await overview.getAttribute("aria-current"), "page");
});

test("signs out with the keyboard from the profile disclosure and stays signed out on reload", async (t) => {
  const page = await openWorkspace(t);
  await page.getByRole("heading", { name: "Financial accounts" }).waitFor();
  const profile = page.getByRole("button", { name: "Profile menu" });
  const signOut = page.getByRole("button", { name: "Sign out", exact: true });

  await profile.press("Enter");
  assert.equal(await profile.getAttribute("aria-expanded"), "true");
  await page.keyboard.press("Tab");
  await signOut.and(page.locator(":focus")).waitFor();
  await page.keyboard.press("Escape");
  await profile.and(page.locator(":focus")).waitFor();
  assert.equal(await profile.getAttribute("aria-expanded"), "false");

  await profile.press("Enter");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  const signIn = page.getByRole("heading", { name: "Sign in to FinScope" });
  await signIn.waitFor();
  await page.reload();
  await signIn.waitFor();
});

test("opens the dedicated Accounts creation view from Overview Quick actions", async (t) => {
  const page = await openWorkspace(t);
  const quickActions = page.getByRole("button", { name: "Quick actions" });
  await quickActions.press("Enter");
  assert.equal(await quickActions.getAttribute("aria-expanded"), "true");
  assert.equal(await page.getByRole("button", { name: "Record a transaction" }).count(), 0);
  assert.equal(await page.getByRole("button", { name: "Transfer cash" }).count(), 0);
  assert.equal(await page.getByRole("button", { name: "Record an ETF trade" }).count(), 0);
  await page.keyboard.press("Tab");
  await page.getByRole("button", { name: "Open a financial account" }).and(page.locator(":focus")).waitFor();
  await page.keyboard.press("Enter");
  const form = page.getByRole("region", { name: "Open a financial account" });
  await form.getByRole("textbox", { name: "Account name" }).and(page.locator(":focus")).waitFor();
  assert.equal(new URL(page.url()).pathname, "/accounts");
  assert.equal(new URL(page.url()).searchParams.get("open"), "true");
  assert.equal(await page.getByRole("link", { name: "Accounts", exact: true }).getAttribute("aria-current"), "page");
  assert.equal(await page.getByRole("heading", { name: "Period summary" }).count(), 0);
  assert.equal(await page.getByRole("table").count(), 0);
  const chooseDate = form.getByRole("button", { name: "Choose date" });
  await chooseDate.press("Enter");
  const calendar = form.getByRole("dialog", { name: "Choose opening date" });
  await calendar.getByRole("button", { name: /^Today,/ }).waitFor();
  await page.keyboard.press("Escape");
  await calendar.waitFor({ state: "hidden" });
  await chooseDate.and(page.locator(":focus")).waitFor();
  await form.getByRole("button", { name: "Cancel" }).press("Enter");
  await form.waitFor({ state: "hidden" });
  await page.getByRole("button", { name: "Open a financial account", exact: true }).and(page.locator(":focus")).waitFor();
  await page.goBack();
  await page.getByRole("heading", { name: "Overview", exact: true }).waitFor();
});

test("keeps account names, exact balances and row actions available across viewport sizes", async (t) => {
  const name = `Long financial account ${"X".repeat(76)}`;
  const page = await openWorkspace(t, {
    viewport: { width: 1440, height: 900 },
    path: "/accounts",
    accounts: [{
      id: "50000000-0000-4000-8000-000000000002",
      name, openingDate: "2026-06-01", type: "bank", currency: "SGD",
      openingBalance: "999999999999.99", balance: "999999999999.9912345678901234",
      earliestActivityDate: null,
    }],
  });
  const table = page.getByRole("table", { name: "Financial accounts" });
  const row = table.getByRole("row").filter({ hasText: name });

  for (const width of [1440, 1024, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    await row.getByRole("rowheader", { name: name, exact: false }).waitFor();
    await row.getByText("SGD 999,999,999,999.9912345678901234", { exact: true }).waitFor();
    await row.getByRole("link", { name: `View history for ${name}` }).waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), true);
  }
});

test("opens brokerage holdings from Accounts and restores them on refresh and with Back", async (t) => {
  const [bank, brokerage] = historyAccounts;
  const page = await openWorkspace(t, { path: "/accounts", accounts: historyAccounts });
  const investments = page.getByRole("region", { name: "Brokerage holdings" });
  const selected = investments.getByRole("heading", { name: brokerage.name, exact: true });
  const openHoldings = page.getByRole("link", { name: `View holdings for ${brokerage.name}` });

  await openHoldings.waitFor();
  assert.equal(await page.getByRole("link", { name: `View holdings for ${bank.name}` }).count(), 0);
  await openHoldings.press("Enter");
  await page.waitForURL(`**/investments?account=${brokerage.id}`);
  await page.getByRole("heading", { name: "Investments", exact: true }).and(page.locator(":focus")).waitFor();
  await selected.waitFor();
  await page.reload();
  await selected.waitFor();

  await page.getByRole("link", { name: "Transactions", exact: true }).click();
  await page.getByRole("heading", { name: "Transaction history" }).waitFor();
  await page.goBack();
  await selected.waitFor();
  assert.equal(new URL(page.url()).searchParams.get("account"), brokerage.id);
});

test("selects accounts from Transactions navigation and restores the previous account with Back", async (t) => {
  const [bank, brokerage] = historyAccounts;
  const page = await openWorkspace(t, { accounts: historyAccounts });
  const navigation = page.getByRole("navigation", { name: "Primary navigation" });
  const transactions = navigation.getByRole("link", { name: "Transactions" });
  const heading = page.getByRole("heading", { name: "Transaction history", exact: true, level: 2 });
  const selector = page.getByLabel("Financial account", { exact: true });
  const history = page.getByRole("region", { name: "Transaction history" });

  await transactions.press("Enter");
  await page.waitForURL("**/transactions");
  await heading.waitFor();
  await selector.waitFor();
  const titlePosition = await heading.boundingBox();
  const selectorPosition = await selector.boundingBox();
  assert.ok(titlePosition && selectorPosition && titlePosition.y + titlePosition.height < selectorPosition.y);
  assert.equal(await transactions.getAttribute("aria-current"), "page");
  assert.equal(await selector.inputValue(), "");
  assert.equal(await history.count(), 0);

  await selector.selectOption(bank.id);
  await page.waitForURL(`**/transactions?account=${bank.id}`);
  await history.getByRole("heading", { name: bank.name, exact: true, level: 3 }).waitFor();
  assert.equal(await heading.count(), 1);
  await selector.selectOption(brokerage.id);
  await page.waitForURL(`**/transactions?account=${brokerage.id}`);
  await history.getByText(brokerage.name, { exact: true }).waitFor();
  await page.reload();
  await history.getByText(brokerage.name, { exact: true }).waitFor();
  assert.equal(await selector.inputValue(), brokerage.id);
  await page.goBack();
  await page.waitForURL(`**/transactions?account=${bank.id}`);
  await history.getByText(bank.name, { exact: true }).waitFor();
  assert.equal(await selector.inputValue(), bank.id);
});

test("auto-selects the sole financial account without adding an intermediate Back entry", async (t) => {
  const [bank] = historyAccounts;
  const page = await openWorkspace(t, { accounts: [bank] });
  const nav = page.getByRole("navigation", { name: "Primary navigation" });
  await nav.getByRole("link", { name: "Transactions" }).press("Enter");
  await page.waitForURL(`**/transactions?account=${bank.id}`, { timeout: 5000 });
  await page.getByRole("region", { name: "Transaction history" }).getByText(bank.name, { exact: true }).waitFor();
  await page.goBack();
  await page.getByRole("heading", { name: "Overview", exact: true }).waitFor();
});

test("opens a different account after following an unavailable Transactions URL", async (t) => {
  const [bank, unavailable] = historyAccounts;
  const page = await openWorkspace(t, { path: `/transactions?account=${unavailable.id}`, accounts: [bank] });
  await page.getByRole("alert").filter({ hasText: "This financial account is no longer available." }).waitFor();
  assert.equal(new URL(page.url()).searchParams.get("account"), unavailable.id);
  const history = page.getByRole("region", { name: "Transaction history" });
  assert.equal(await history.count(), 0);

  const selector = page.getByLabel("Financial account", { exact: true });
  await selector.focus();
  await selector.selectOption(bank.id);
  await page.waitForURL(`**/transactions?account=${bank.id}`);
  await history.getByRole("heading", { name: bank.name }).and(page.locator(":focus")).waitFor();
});

test("offers to open a financial account when Transactions has no eligible accounts", async (t) => {
  const page = await openWorkspace(t, { path: "/transactions" });
  const actionName = "Open your first financial account";
  const action = page.getByRole("link", { name: actionName });
  const readButtonStyle = (element) => {
    const { backgroundColor, color, minHeight, borderRadius } = getComputedStyle(element);
    return { backgroundColor, color, minHeight, borderRadius };
  };

  await page.getByRole("heading", { name: "Transaction history", level: 2 }).waitFor();
  await page.getByText("No financial accounts yet. Open an account to see its transaction history.").waitFor();
  assert.equal(await page.getByRole("region", { name: "Transaction history" }).count(), 0);
  const transactionsStyle = await action.evaluate(readButtonStyle);
  await page.getByRole("navigation", { name: "Primary navigation" }).getByRole("link", { name: "Accounts" }).click();
  const accountsStyle = await page.getByRole("button", { name: actionName, exact: true }).evaluate(readButtonStyle);
  assert.deepEqual(transactionsStyle, accountsStyle);
  await page.goBack();
  await action.press("Enter");
  await page.waitForURL("**/accounts?open=true");
  await page.getByRole("heading", { name: "Open a financial account" }).waitFor();
});

test("hides the previous account's history while the newly selected account loads", async (t) => {
  const [bank, brokerage] = historyAccounts;
  const brokerageResponse = Promise.withResolvers();
  const bankDescription = "Bank adjustment";
  const brokerageDescription = "Brokerage adjustment";
  const page = await openWorkspace(t, {
    path: `/transactions?account=${bank.id}`,
    accounts: historyAccounts,
    readHistory: async (route, account) => {
      if (account.id === brokerage.id) await brokerageResponse.promise;
      return route.fulfill({ json: {
        transactions: [{
          id: account.id === bank.id ? "50000000-0000-4000-8000-000000000012" : "50000000-0000-4000-8000-000000000013",
          accountId: account.id, type: "income", category: "Other Income", amount: "25.00", date: "2026-06-02",
          description: account.id === bank.id ? bankDescription : brokerageDescription,
        }],
        transfers: [],
      } });
    },
  });
  const history = page.getByRole("region", { name: "Transaction history" });
  const bankEntry = history.getByText(bankDescription, { exact: true });
  try {
    await bankEntry.waitFor();
    await page.getByLabel("Financial account", { exact: true }).selectOption(brokerage.id);
    await page.waitForURL(`**/transactions?account=${brokerage.id}`);
    await history.getByRole("status").filter({ hasText: "Loading transactions" }).waitFor();
    assert.equal(await bankEntry.count(), 0);
  } finally {
    brokerageResponse.resolve();
  }
  await history.getByText(brokerageDescription, { exact: true }).waitFor();
  assert.equal(await bankEntry.count(), 0);
});

const secondBrokerage = {
  ...historyAccounts[1], id: "50000000-0000-4000-8000-000000000012", name: "Retirement brokerage",
};
const buyTrade = {
  id: "50000000-0000-4000-8000-000000000031", accountId: historyAccounts[1].id,
  ticker: "EXAMPLE", exchange: "SGX", currency: "SGD", type: "buy", date: "2026-06-02",
  quantity: "3", executionPrice: "10.12345678", fee: "1.00",
  purpose: "", strategy: "", tags: [], notes: "",
  grossAmount: "30.37037034", cashMovement: "-31.37037034", realisedPnl: null,
  canChangeFinancialDetails: true,
};
const openHolding = {
  ticker: "EXAMPLE", exchange: "SGX", currency: "SGD", units: "3",
  costBasis: "31.37037034", averageCost: "10.45679011", fees: "1.00", realisedPnl: "0.00",
  valuation: "awaiting_price", marketPrice: null, marketValue: null, unrealisedPnl: null,
};

function fitsViewport(page) {
  return page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
}

function signStaysWithAmount(value) {
  return value.evaluate((element) => {
    const text = element.firstChild;
    const top = (offset) => {
      const range = document.createRange();
      range.setStart(text, offset);
      range.setEnd(text, offset + 1);
      return range.getBoundingClientRect().top;
    };
    return text.data.startsWith("-") && top(0) === top(1);
  });
}

function metricValue(scope, label) {
  return scope.getByText(label, { exact: true }).locator("xpath=following-sibling::dd");
}

test("selects brokerage accounts from Investments navigation and restores the previous one with Back", async (t) => {
  const [bank, brokerage] = historyAccounts;
  const page = await openWorkspace(t, { accounts: [bank, brokerage, secondBrokerage] });
  const investments = page.getByRole("navigation", { name: "Primary navigation" }).getByRole("link", { name: "Investments" });
  const selector = page.getByLabel("Brokerage account", { exact: true });
  const holdings = page.getByRole("region", { name: "Brokerage holdings" });

  await investments.press("Enter");
  await page.waitForURL("**/investments");
  await selector.waitFor();
  assert.equal(await investments.getAttribute("aria-current"), "page");
  assert.deepEqual(await selector.getByRole("option").allTextContents(),
    ["Select a brokerage account", brokerage.name, secondBrokerage.name]);
  assert.equal(await holdings.count(), 0);

  await selector.selectOption(brokerage.id);
  await page.waitForURL(`**/investments?account=${brokerage.id}`);
  await holdings.getByRole("heading", { name: brokerage.name, exact: true }).waitFor();
  await selector.selectOption(secondBrokerage.id);
  await page.waitForURL(`**/investments?account=${secondBrokerage.id}`);
  await holdings.getByRole("heading", { name: secondBrokerage.name, exact: true }).waitFor();
  await page.goBack();
  await holdings.getByRole("heading", { name: brokerage.name, exact: true }).waitFor();
  assert.equal(await selector.inputValue(), brokerage.id);
});

test("auto-selects the sole brokerage account without adding an intermediate Back entry", async (t) => {
  const [, brokerage] = historyAccounts;
  const page = await openWorkspace(t, { accounts: historyAccounts });
  await page.getByRole("link", { name: "Investments", exact: true }).click();
  await page.waitForURL(`**/investments?account=${brokerage.id}`);
  await page.getByRole("region", { name: "Brokerage holdings" })
    .getByRole("heading", { name: brokerage.name, exact: true }).waitFor();
  assert.equal(await page.getByLabel("Brokerage account", { exact: true }).count(), 0);
  await page.goBack();
  await page.getByRole("heading", { name: "Overview", exact: true }).waitFor();
});

test("offers an eligible brokerage account when the Investments URL names another account", async (t) => {
  const [bank, brokerage] = historyAccounts;
  for (const [scenario, account] of [["a bank account", bank.id], ["an unknown account", "missing"]]) {
    await t.test(scenario, async (t) => {
      const page = await openWorkspace(t, { path: `/investments?account=${account}`, accounts: historyAccounts });
      await page.getByRole("alert").filter({ hasText: "This isn’t one of your available brokerage accounts." }).waitFor();
      assert.equal(await page.getByRole("region", { name: "Brokerage holdings" }).count(), 0);
      await page.getByLabel("Brokerage account", { exact: true }).selectOption(brokerage.id);
      await page.waitForURL(`**/investments?account=${brokerage.id}`);
      await page.getByRole("heading", { name: brokerage.name, exact: true }).and(page.locator(":focus")).waitFor();
    });
  }
});

test("offers to open a brokerage account when Investments has no eligible accounts", async (t) => {
  const page = await openWorkspace(t, { path: "/investments", accounts: [historyAccounts[0]] });
  await page.getByText("No brokerage accounts yet.").waitFor();
  await page.getByRole("link", { name: "Open a brokerage account" }).press("Enter");
  await page.getByRole("region", { name: "Open a financial account" }).waitFor();
});

test("distinguishes loading, failed, retried and empty holdings", async (t) => {
  const [, brokerage] = historyAccounts;
  let fail = true;
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  const page = await openWorkspace(t, {
    path: `/investments?account=${brokerage.id}`, accounts: historyAccounts,
    readHoldings: async (route) => {
      await held;
      return fail
        ? route.fulfill({ status: 503, json: { status: "unavailable" } })
        : route.fulfill({ json: { holdings: [], trades: [] } });
    },
  });
  const holdings = page.getByRole("region", { name: "Brokerage holdings" });
  const empty = holdings.getByText("No ETF trades recorded in this brokerage account.");
  await holdings.getByRole("status").filter({ hasText: "Loading holdings…" }).waitFor();
  release();
  await holdings.getByRole("alert").filter({ hasText: "FinScope couldn’t load these holdings." }).waitFor();
  assert.equal(await empty.count(), 0);
  fail = false;
  await holdings.getByRole("button", { name: "Try again" }).press("Enter");
  await empty.waitFor();
  assert.equal(await holdings.getByRole("alert").count(), 0);
});

test("shows exact holdings and trades for long names and large values at every width", async (t) => {
  const name = "W".repeat(100);
  const ticker = "X".repeat(24);
  const account = { ...historyAccounts[1], name, balance: "-999999999999.9912345678901234" };
  const trade = {
    ...buyTrade, ticker, type: "sell", quantity: "999999999999.12345678",
    executionPrice: "999999999999.12345678", grossAmount: "999999999998246913578024.6913578024691358",
    cashMovement: "999999999998246913578023.6913578024691358", realisedPnl: "-0.0000000000000001",
  };
  const page = await openWorkspace(t, {
    path: `/investments?account=${account.id}`, accounts: [account],
    readHoldings: (route) => route.fulfill({ json: {
      holdings: [
        { ...openHolding, ticker, units: "0.00000001", costBasis: "999999999999.1234567890123456",
          realisedPnl: "-999999999999.1234567890123456" },
        { ...openHolding, ticker: "CLOSED", units: "0", costBasis: "0.00", averageCost: null, valuation: "closed",
          marketValue: "0.00", unrealisedPnl: "0.00" },
      ],
      trades: [trade],
    } }),
  });
  const holding = page.getByRole("article").filter({ hasText: ticker });
  await holding.getByText("Awaiting price").waitFor();
  await page.getByRole("article").filter({ hasText: "CLOSED" }).getByText("Closed position").waitFor();
  const cash = page.getByText("-SGD 999,999,999,999.9912345678901234", { exact: true });
  await cash.waitFor();
  const summary = holding.locator("> dl");
  assert.equal(await metricValue(summary, "Units").textContent(), "0.00000001");
  assert.match(await metricValue(summary, "Remaining cost basis").textContent(), /^SGD\s999,999,999,999\.1234567890123456$/);
  assert.equal(await metricValue(summary, "Market value").textContent(), "—");

  await holding.getByText("Trades and cash movements").press("Enter");
  const entry = holding.getByRole("listitem");
  assert.equal(await entry.locator("time").getAttribute("datetime"), "2026-06-02");
  assert.equal(await metricValue(entry, "Quantity").textContent(), "999999999999.12345678");
  assert.match(await metricValue(entry, "Brokerage cash movement").textContent(),
    /^SGD\s999,999,999,998,246,913,578,023\.6913578024691358$/);
  assert.match(await metricValue(entry, "Realised P&L").textContent(), /^-SGD\s0\.0000000000000001$/);

  await entry.getByRole("button", { name: "Edit trade" }).press("Enter");
  await entry.getByRole("heading", { name: "Edit ETF trade" }).and(page.locator(":focus")).waitFor();
  for (const width of [1440, 1024, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    assert.equal(await fitsViewport(page), true, `Page width at ${width}px`);
    assert.equal(await signStaysWithAmount(cash), true, `Cash sign at ${width}px`);
    assert.equal(await signStaysWithAmount(metricValue(summary, "Realised P&L")), true, `P&L sign at ${width}px`);
  }
  await entry.getByRole("button", { name: "Cancel" }).press("Enter");
  await entry.getByRole("button", { name: "Edit trade" }).and(page.locator(":focus")).waitFor();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  const confirm = page.getByRole("dialog", { name: "Delete this ETF trade?" });
  await confirm.getByRole("button", { name: "Cancel" }).and(page.locator(":focus")).waitFor();
  assert.equal(await fitsViewport(page), true);
  await page.keyboard.press("Escape");
  await entry.getByRole("button", { name: "Delete trade" }).and(page.locator(":focus")).waitFor();
});

test("corrects and deletes the latest trade, recovering from failures and refreshing holdings and cash", async (t) => {
  const [, brokerage] = historyAccounts;
  const older = { ...buyTrade, id: "50000000-0000-4000-8000-000000000030", date: "2026-06-01", canChangeFinancialDetails: false };
  const conflict = "Purchase of EXAMPLE on 2026-06-02 exceeds available cash by SGD 5.00.";
  let trades = [buyTrade, older];
  let units = "6";
  let rejectSave = true;
  let rejectDeletion = true;
  const page = await openWorkspace(t, {
    viewport: { width: 375, height: 667 },
    path: `/investments?account=${brokerage.id}`,
    accounts: [{ ...brokerage, balance: "100.00" }],
    readHoldings: (route) => route.fulfill({ json: { holdings: [{ ...openHolding, units }], trades } }),
    write: (route, records) => {
      const request = route.request();
      assert.equal(new URL(request.url()).pathname, `/etf-trades/${buyTrade.id}`);
      if (request.method() === "PATCH") {
        const input = request.postDataJSON();
        assert.equal(input.quantity, "4");
        if (rejectSave) {
          rejectSave = false;
          return route.fulfill({ status: 409, json: { status: "insufficient_cash", message: conflict } });
        }
        trades = [{ ...buyTrade, quantity: "4" }, older];
        units = "7";
        records[0] = { ...records[0], balance: "89.87654322" };
        return route.fulfill({ json: trades[0] });
      }
      assert.equal(request.method(), "DELETE");
      if (rejectDeletion) {
        rejectDeletion = false;
        return route.fulfill({ status: 503, json: { status: "unavailable" } });
      }
      trades = [{ ...older, canChangeFinancialDetails: true }];
      units = "3";
      records[0] = { ...records[0], balance: "131.37037034" };
      return route.fulfill({ status: 204 });
    },
  });
  const holdings = page.getByRole("region", { name: "Brokerage holdings" });
  const holding = holdings.getByRole("article");
  const unitsHeld = (value) => metricValue(holding.locator("> dl"), "Units").getByText(value, { exact: true }).waitFor();
  const cash = (value) => holdings.getByText(value, { exact: true }).waitFor();
  await unitsHeld("6");
  await cash("SGD 100.00");
  await holding.getByText("Trades and cash movements").press("Enter");
  const entries = holding.locator("details > ul > li");
  const historical = entries.nth(1);
  await historical.getByRole("button", { name: "Edit context" }).waitFor();
  assert.equal(await historical.getByRole("button", { name: "Delete trade" }).count(), 0);

  const latest = entries.first();
  const edit = latest.getByRole("button", { name: "Edit trade" });
  await edit.press("Enter");
  const quantity = latest.getByLabel("Quantity");
  const save = latest.getByRole("button", { name: "Save changes" });
  await quantity.fill("0");
  await save.press("Enter");
  await latest.getByText(/Enter a positive quantity/).waitFor();
  await quantity.fill("4");
  await save.press("Enter");
  await latest.getByRole("alert").filter({ hasText: conflict }).waitFor();
  assert.equal(await quantity.inputValue(), "4");
  await unitsHeld("6");
  await save.press("Enter");
  await latest.getByRole("status").filter({ hasText: "Trade updated." }).waitFor();
  await edit.and(page.locator(":focus")).waitFor();
  assert.equal(await metricValue(latest, "Quantity").textContent(), "4");
  await unitsHeld("7");
  await cash("SGD 89.87654322");

  await latest.getByRole("button", { name: "Delete trade" }).press("Enter");
  const confirm = page.getByRole("dialog", { name: "Delete this ETF trade?" });
  const remove = confirm.getByRole("button", { name: "Delete trade" });
  await remove.press("Enter");
  await confirm.getByRole("alert").filter({ hasText: "FinScope couldn’t confirm the deletion." }).waitFor();
  await unitsHeld("7");
  await remove.press("Enter");
  await holdings.getByRole("status").filter({ hasText: "Trade deleted." }).waitFor();
  await holdings.getByRole("heading", { name: brokerage.name, exact: true }).and(page.locator(":focus")).waitFor();
  await unitsHeld("3");
  await cash("SGD 131.37037034");
  assert.equal(await entries.count(), 1);
});

test("refreshes the holdings when a trade disappeared before its correction or deletion", async (t) => {
  const [, brokerage] = historyAccounts;
  for (const method of ["PATCH", "DELETE"]) {
    await t.test(method, async (t) => {
      let gone = false;
      const page = await openWorkspace(t, {
        path: `/investments?account=${brokerage.id}`, accounts: [brokerage],
        readHoldings: (route) => route.fulfill({ json: gone
          ? { holdings: [], trades: [] } : { holdings: [openHolding], trades: [buyTrade] } }),
        write: (route) => {
          assert.equal(route.request().method(), method);
          gone = true;
          return route.fulfill({ status: 404, json: { status: "not_found" } });
        },
      });
      const holdings = page.getByRole("region", { name: "Brokerage holdings" });
      await holdings.getByText("Trades and cash movements").click();
      if (method === "PATCH") {
        await holdings.getByRole("button", { name: "Edit trade" }).click();
        await holdings.getByLabel("Quantity").fill("4");
        await holdings.getByRole("button", { name: "Save changes" }).click();
      } else {
        await holdings.getByRole("button", { name: "Delete trade" }).click();
        await page.getByRole("dialog").getByRole("button", { name: "Delete trade" }).click();
      }
      await holdings.getByRole("alert").filter({ hasText: "This trade is no longer available." }).waitFor();
      await holdings.getByText("No ETF trades recorded in this brokerage account.").waitFor();
      await holdings.getByRole("heading", { name: brokerage.name, exact: true }).and(page.locator(":focus")).waitFor();
    });
  }
});

test("requires fresh holdings after a trade correction or deletion is denied", async (t) => {
  const [, brokerage] = historyAccounts;
  for (const [method, action] of [["PATCH", "save"], ["DELETE", "delete"]]) {
    await t.test(method, async (t) => {
      let holdingsStatus = 200;
      const page = await openWorkspace(t, {
        path: `/investments?account=${brokerage.id}`, accounts: [brokerage],
        readHoldings: (route) => holdingsStatus === 200
          ? route.fulfill({ json: { holdings: [openHolding], trades: [buyTrade] } })
          : route.fulfill({ status: holdingsStatus, json: { status: "unavailable" } }),
        write: (route) => {
          assert.equal(route.request().method(), method);
          holdingsStatus = 503;
          return route.fulfill({ status: 403, json: { status: "forbidden" } });
        },
      });
      const holdings = page.getByRole("region", { name: "Brokerage holdings" });
      await holdings.getByText("Trades and cash movements").click();
      if (method === "PATCH") {
        await holdings.getByRole("button", { name: "Edit trade" }).click();
        await holdings.getByLabel("Quantity").fill("4");
        await holdings.getByRole("button", { name: "Save changes" }).click();
      } else {
        await holdings.getByRole("button", { name: "Delete trade" }).click();
        await page.getByRole("dialog").getByRole("button", { name: "Delete trade" }).click();
      }
      await holdings.getByRole("alert").filter({ hasText: `FinScope couldn’t ${action} this trade because access was denied.` }).waitFor();
      await holdings.getByRole("alert").filter({ hasText: "FinScope couldn’t load these holdings." }).waitFor();
      assert.equal(await holdings.getByRole("article").count(), 0);
      holdingsStatus = 200;
      await holdings.getByRole("button", { name: "Try again" }).press("Enter");
      await holdings.getByRole("article").waitFor();
    });
  }
});

test("removes cached holdings when a refresh loses access to them", async (t) => {
  const [, brokerage] = historyAccounts;
  for (const status of [401, 403]) {
    await t.test(`holdings return ${status}`, async (t) => {
      let denied = false;
      const page = await openWorkspace(t, {
        path: `/investments?account=${brokerage.id}`, accounts: [brokerage, secondBrokerage],
        readHoldings: (route) => denied
          ? route.fulfill({ status, json: { status: status === 401 ? "unauthenticated" : "forbidden" } })
          : route.fulfill({ json: { holdings: [openHolding], trades: [buyTrade] } }),
      });
      const selector = page.getByLabel("Brokerage account", { exact: true });
      await page.getByRole("article").waitFor();
      await selector.selectOption(secondBrokerage.id);
      await page.getByRole("heading", { name: secondBrokerage.name, exact: true }).waitFor();
      await page.getByRole("article").waitFor();
      denied = true;
      await selector.selectOption(brokerage.id);
      await page.getByRole("alert").filter({ hasText: "Your session no longer has access." }).waitFor();
      assert.equal(await page.getByRole("article").count(), 0);
    });
  }
});

test("offers another brokerage account when the selected one is removed", async (t) => {
  const [, brokerage] = historyAccounts;
  let removed = false;
  const page = await openWorkspace(t, {
    path: `/investments?account=${brokerage.id}`, accounts: [brokerage, secondBrokerage],
    accountsStatus: (records) => {
      if (removed) records.splice(0, records.length, secondBrokerage);
      return 200;
    },
    readHoldings: (route, account) => {
      if (account.id !== brokerage.id) return route.fulfill({ json: { holdings: [], trades: [] } });
      removed = true;
      return route.fulfill({ status: 404, json: { status: "not_found" } });
    },
  });
  await page.getByRole("alert").filter({ hasText: "This isn’t one of your available brokerage accounts." }).waitFor();
  await page.getByLabel("Brokerage account", { exact: true }).selectOption(secondBrokerage.id);
  await page.getByText("No ETF trades recorded in this brokerage account.").waitFor();
});

test("requires sign-in to open an Investments URL", async (t) => {
  const page = await openWorkspace(t, {
    path: `/investments?account=${historyAccounts[1].id}`, signedIn: false, accounts: historyAccounts,
  });
  await page.getByRole("heading", { name: "Sign in to FinScope" }).waitFor();
  assert.equal(await page.getByRole("region", { name: "Brokerage holdings" }).count(), 0);
});

test("requires sign-in to open a Transactions URL", async (t) => {
  const page = await openWorkspace(t, {
    path: `/transactions?account=${historyAccounts[0].id}`, signedIn: false, accounts: historyAccounts,
  });
  await page.getByRole("heading", { name: "Sign in to FinScope" }).waitFor();
  assert.equal(await page.getByRole("region", { name: "Transaction history" }).count(), 0);
});

test("shows exact transaction and transfer amounts in a responsive history table", async (t) => {
  const [bank, brokerage] = historyAccounts;
  const longName = "Brokerage" + "LongAccountName".repeat(6);
  const page = await openWorkspace(t, {
    path: `/transactions?account=${bank.id}`,
    accounts: [bank, { ...brokerage, name: longName }],
    readHistory: (route) => route.fulfill({ json: {
      transactions: [{
        id: "50000000-0000-4000-8000-000000000021", accountId: bank.id, type: "expense",
        category: "Food", amount: "999999999999.99", date: "2026-06-02", description: "Restaurant",
      }],
      transfers: [{
        id: "50000000-0000-4000-8000-000000000022", sourceAccountId: brokerage.id,
        destinationAccountId: bank.id, amount: "50.25", date: "2026-06-03", direction: "incoming",
      }],
    } }),
  });
  const table = page.getByRole("table", { name: "Transaction history" });
  const headers = table.getByRole("columnheader");
  const transfer = table.getByRole("row").filter({ hasText: longName });
  const expense = table.getByRole("row").filter({ hasText: "Restaurant" });

  await table.waitFor();
  assert.deepEqual(await headers.allTextContents(), ["Date", "Activity", "Amount", "Actions"]);
  await transfer.getByRole("cell", { name: "3 Jun 2026", exact: true }).waitFor();
  await transfer.getByRole("cell", { name: "+SGD 50.25", exact: true }).waitFor();
  await expense.getByRole("cell", { name: "−SGD 999,999,999,999.99", exact: true }).waitFor();
  assert.deepEqual(await table.locator("tbody time").allTextContents(), ["3 Jun 2026", "2 Jun 2026"]);

  for (const width of [1440, 820, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    const date = await expense.getByRole("cell", { name: "2 Jun 2026", exact: true }).boundingBox();
    const amountCell = expense.getByRole("cell", { name: "−SGD 999,999,999,999.99", exact: true });
    const amount = await amountCell.boundingBox();
    assert.ok(date && amount);
    if (width === 1440) assert.equal(date.y, amount.y);
    if (width === 320) assert.ok(amount.y > date.y);
    const amountLines = await amountCell.evaluate((cell) => {
      const range = document.createRange();
      range.selectNodeContents(cell);
      return new Set(Array.from(range.getClientRects(), (rect) => rect.top)).size;
    });
    assert.equal(amountLines, 1, `Keep the full amount on one line at ${width}px`);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), true);
  }

  const edit = expense.getByRole("button", { name: /^Edit Food transaction/ });
  const remove = expense.getByRole("button", { name: /^Delete Food transaction/ });
  await edit.press("Enter");
  const editor = table.getByRole("region", { name: "Edit transaction" });
  await editor.waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), true);
  await editor.getByRole("button", { name: "Cancel" }).press("Enter");
  await edit.and(page.locator(":focus")).waitFor();
  await page.keyboard.press("Tab");
  await remove.and(page.locator(":focus")).waitFor();
  await page.keyboard.press("Enter");
  const confirmation = page.getByRole("dialog", { name: "Delete transaction?" });
  await confirmation.waitFor();
  await page.keyboard.press("Escape");
  await confirmation.waitFor({ state: "hidden" });
  await remove.and(page.locator(":focus")).waitFor();
});

test("applies type, category and date filters and restores keyboard focus when cleared", async (t) => {
  const [bank] = historyAccounts;
  const transaction = {
    id: "50000000-0000-4000-8000-000000000023", accountId: bank.id, type: "expense",
    category: "Food", amount: "12.34", date: "2026-06-02", description: "Lunch",
  };
  const page = await openWorkspace(t, {
    viewport: { width: 390, height: 844 },
    path: `/transactions?account=${bank.id}`,
    accounts: [bank],
    readHistory: (route) => {
      const query = new URL(route.request().url()).searchParams;
      const excludesLunch = query.get("type") === "expense" && query.get("category") === "Food"
        && query.get("from") === "2026-06-10" && query.get("to") === "2026-06-11";
      return route.fulfill({ json: { transactions: excludesLunch ? [] : [transaction], transfers: [] } });
    },
  });
  const form = page.getByRole("form", { name: "Filter transaction history" });
  const type = form.getByLabel("Filter by type");
  const category = form.getByLabel("Filter by category");
  const from = form.getByLabel("History start date");
  const to = form.getByLabel("History end date");
  const apply = form.getByRole("button", { name: "Apply filters" });
  const lunch = page.getByRole("table", { name: "Transaction history" }).getByText("Lunch");

  await lunch.waitFor();
  await type.selectOption("expense");
  await category.selectOption("Food");
  await from.fill("2026-06-10");
  await to.fill("2026-06-11");
  await apply.press("Enter");
  await page.getByText("No transactions match these filters.").waitFor();
  assert.equal(await lunch.count(), 0);

  await form.getByRole("button", { name: "Clear filters" }).press("Enter");
  await apply.and(page.locator(":focus")).waitFor();
  await lunch.waitFor();
  assert.deepEqual(await Promise.all([type.inputValue(), category.inputValue(), from.inputValue(), to.inputValue()]), ["", "", "", ""]);
});

test("distinguishes a failed history request, retry loading, and an empty history", async (t) => {
  const [bank] = historyAccounts;
  const retryResponse = Promise.withResolvers();
  let historyUnavailable = true;
  const page = await openWorkspace(t, {
    path: `/transactions?account=${bank.id}`,
    accounts: [bank],
    readHistory: async (route) => {
      if (historyUnavailable) return route.fulfill({ status: 503, json: {} });
      await retryResponse.promise;
      return route.fulfill({ json: { transactions: [], transfers: [] } });
    },
  });
  const history = page.getByRole("region", { name: "Transaction history" });
  const heading = history.getByRole("heading", { name: bank.name, exact: true, level: 3 });
  const error = history.getByRole("alert").filter({ hasText: "FinScope couldn’t load the transaction history." });
  const empty = history.getByText("No transactions recorded for this account.");

  try {
    await error.waitFor();
    assert.equal(await empty.count(), 0);
    historyUnavailable = false;
    await history.getByRole("button", { name: "Try again" }).press("Enter");
    await history.getByRole("status").filter({ hasText: "Loading transactions" }).waitFor();
    await heading.and(page.locator(":focus")).waitFor();
    assert.equal(await error.count(), 0);
  } finally {
    retryResponse.resolve();
  }
  await empty.waitFor();
  assert.equal(await history.getByText("No transactions match these filters.").count(), 0);
});

test("removes cached history and its open confirmation when a refresh loses access", async (t) => {
  const [bank] = historyAccounts;
  const transaction = {
    id: "50000000-0000-4000-8000-000000000026", accountId: bank.id, type: "expense",
    category: "Food", amount: "12.34", date: "2026-06-02", description: "Lunch",
  };
  for (const [status, message] of [
    [403, "Your session no longer has access."],
    [404, "This financial account is no longer available."],
  ]) {
    await t.test(`history returns ${status}`, async (t) => {
      let invalidateAccess = false;
      let delayUnfiltered = false;
      const unfilteredResponse = Promise.withResolvers();
      const page = await openWorkspace(t, {
        path: `/transactions?account=${bank.id}`,
        accounts: [bank],
        readHistory: async (route) => {
          if (!invalidateAccess) return route.fulfill({ json: { transactions: [transaction], transfers: [] } });
          if (delayUnfiltered && !new URL(route.request().url()).searchParams.has("type")) {
            await unfilteredResponse.promise;
          }
          return route.fulfill({ status, json: {} });
        },
      });
      const history = page.getByRole("region", { name: "Transaction history" });
      const remove = history.getByRole("button", { name: /^Delete Food transaction/ });
      await remove.waitFor();
      await history.getByLabel("Filter by type").selectOption("expense");
      const filtered = page.waitForResponse((response) =>
        new URL(response.url()).searchParams.get("type") === "expense" && response.ok());
      await history.getByRole("button", { name: "Apply filters" }).press("Enter");
      await filtered;
      await remove.press("Enter");
      const confirm = page.getByRole("dialog", { name: "Delete transaction?" });
      await confirm.waitFor();
      invalidateAccess = true;
      const denied = page.waitForResponse((response) =>
        response.status() === status && new URL(response.url()).pathname.endsWith("/transactions"));
      await page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
      await denied;
      await confirm.waitFor({ state: "hidden" });
      const error = history.getByRole("alert").filter({ hasText: message });
      await error.waitFor();
      assert.equal(await history.getByRole("table").count(), 0);
      assert.equal(await history.getByText("No transactions recorded for this account.").count(), 0);

      try {
        delayUnfiltered = true;
        await history.getByRole("button", { name: "Clear filters" }).press("Enter");
        await history.getByRole("status").filter({ hasText: "Loading transactions" }).waitFor();
        assert.equal(await history.getByRole("table").count(), 0);
      } finally {
        unfilteredResponse.resolve();
      }
      await error.waitFor();
    });
  }
});

test("offers another account when the sole known account becomes unavailable", async (t) => {
  const [bank, brokerage] = historyAccounts;
  const transaction = {
    id: "50000000-0000-4000-8000-000000000033", accountId: bank.id, type: "expense",
    category: "Food", amount: "12.34", date: "2026-06-02", description: "Original account expense",
  };
  const page = await openWorkspace(t, {
    path: `/transactions?account=${bank.id}`,
    accounts: [bank],
    readHistory: (route, account, records) => {
      if (account.id === bank.id && new URL(route.request().url()).searchParams.has("type")) {
        records.splice(0, records.length, brokerage);
        return route.fulfill({ status: 404, json: {} });
      }
      return route.fulfill({ json: { transactions: account.id === bank.id ? [transaction] : [], transfers: [] } });
    },
  });
  await page.getByText(transaction.description).waitFor();
  const account = page.getByLabel("Financial account", { exact: true });
  assert.equal(await account.count(), 0);

  await page.getByLabel("Filter by type").selectOption("expense");
  await page.getByRole("button", { name: "Apply filters" }).click();
  await page.getByRole("alert").filter({ hasText: "This financial account is no longer available." }).waitFor();
  await account.getByRole("option", { name: brokerage.name }).waitFor({ state: "attached", timeout: 5000 });
  assert.equal(await account.getByRole("option", { name: bank.name }).count(), 0);
  await account.selectOption(brokerage.id);
  await page.waitForURL(`**/transactions?account=${brokerage.id}`);
  await page.getByRole("heading", { name: brokerage.name }).and(page.locator(":focus")).waitFor();
  await page.getByText("No transactions recorded for this account.").waitFor();
});

test("requires fresh history for a previously viewed account after workspace access is denied", async (t) => {
  const [bank, brokerage] = historyAccounts;
  const transaction = {
    id: "50000000-0000-4000-8000-000000000032", accountId: brokerage.id, type: "expense",
    category: "Food", amount: "12.34", date: "2026-06-02", description: "Previously viewed expense",
  };

  for (const status of [401, 403]) {
    await t.test(`history returns ${status}`, async (t) => {
      let denied = false;
      const brokerageResponse = Promise.withResolvers();
      const page = await openWorkspace(t, {
        path: `/transactions?account=${brokerage.id}`,
        accounts: historyAccounts,
        readHistory: async (route, account) => {
          if (denied) {
            if (account.id === brokerage.id) await brokerageResponse.promise;
            return route.fulfill({ status, json: {} });
          }
          return route.fulfill({ json: { transactions: account.id === brokerage.id ? [transaction] : [], transfers: [] } });
        },
      });
      const historyView = page.getByRole("region", { name: "Transaction history" });
      const cachedExpense = historyView.getByText("Previously viewed expense");
      const account = page.getByLabel("Financial account", { exact: true });
      const accessError = historyView.getByRole("alert").filter({ hasText: "Your session no longer has access." });
      await cachedExpense.waitFor();
      denied = true;
      await account.selectOption(bank.id);
      await accessError.waitFor();

      try {
        const request = page.waitForRequest((request) => new URL(request.url()).pathname.endsWith(`/${brokerage.id}/transactions`));
        await account.selectOption(brokerage.id);
        await request;
        assert.equal(await cachedExpense.count(), 0);
        assert.equal(await historyView.getByRole("table").count(), 0);
        await historyView.getByRole("status").filter({ hasText: "Loading transactions" }).waitFor();
      } finally {
        brokerageResponse.resolve();
      }
      await accessError.waitFor();
    });
  }
});

test("requires fresh history after the workspace Accounts request denies access", async (t) => {
  const [bank] = historyAccounts;
  const transaction = {
    id: "50000000-0000-4000-8000-000000000037", accountId: bank.id, type: "expense",
    category: "Food", amount: "12.34", date: "2026-06-02", description: null,
  };
  let accountsStatus = 200;
  let recovering = false;
  const releaseHistory = Promise.withResolvers();
  const page = await openWorkspace(t, {
    path: `/transactions?account=${bank.id}`,
    accounts: [bank],
    accountsStatus: () => accountsStatus,
    readHistory: async (route) => {
      const amount = recovering ? await releaseHistory.promise : transaction.amount;
      return route.fulfill({ json: { transactions: [{ ...transaction, amount }], transfers: [] } });
    },
  });
  const historyView = page.getByRole("region", { name: "Transaction history" });
  const rows = historyView.getByRole("table");
  await rows.getByText("−SGD 12.34", { exact: true }).waitFor();
  try {
    recovering = true;
    accountsStatus = 403;
    await page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
    await page.getByRole("heading", { name: "Access restricted" }).waitFor();

    accountsStatus = 200;
    await page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
    await historyView.waitFor();
    assert.equal(await rows.count(), 0);
  } finally {
    releaseHistory.resolve("34.56");
  }
  await rows.getByText("−SGD 34.56", { exact: true }).waitFor();
});

test("keeps denied history hidden after a failed retry until a fresh read succeeds", async (t) => {
  const [bank] = historyAccounts;
  const transaction = {
    id: "50000000-0000-4000-8000-000000000034", accountId: bank.id, type: "expense",
    category: "Food", amount: "12.34", date: "2026-06-02", description: null,
  };
  for (const [denial, message] of [
    [401, "Your session no longer has access."],
    [403, "Your session no longer has access."],
    [404, "This financial account is no longer available."],
  ]) {
    await t.test(`history returns ${denial} and then 503`, async (t) => {
      let status = 200;
      let amount = transaction.amount;
      const page = await openWorkspace(t, {
        path: `/transactions?account=${bank.id}`,
        accounts: [bank],
        readHistory: (route) => status === 200
          ? route.fulfill({ json: { transactions: [{ ...transaction, amount }], transfers: [] } })
          : route.fulfill({ status, json: {} }),
      });
      const historyView = page.getByRole("region", { name: "Transaction history" });
      const rows = historyView.getByRole("table");
      const alerts = historyView.getByRole("alert");
      await rows.getByText("−SGD 12.34", { exact: true }).waitFor();

      status = denial;
      await page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
      await alerts.filter({ hasText: message }).waitFor();
      assert.equal(await rows.count(), 0);

      status = 503;
      await page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
      await alerts.filter({ hasText: "FinScope couldn’t load the transaction history." }).waitFor();
      assert.equal(await rows.count(), 0);

      status = 200;
      amount = "34.56";
      await historyView.getByRole("button", { name: "Try again" }).press("Enter");
      await rows.getByText("−SGD 34.56", { exact: true }).waitFor();
      assert.equal(await rows.getByText("−SGD 12.34", { exact: true }).count(), 0);
    });
  }
});

test("requires fresh history after a correction or deletion is denied", async (t) => {
  const [bank, brokerage] = historyAccounts;
  const id = "50000000-0000-4000-8000-000000000038";
  for (const kind of ["transaction", "transfer"]) {
    for (const method of ["PATCH", "DELETE"]) {
      await t.test(`${method} ${kind}`, async (t) => {
        const transfer = kind === "transfer";
        let historyUnavailable = false;
        let amount = "12.34";
        const page = await openWorkspace(t, {
          path: `/transactions?account=${bank.id}`,
          accounts: historyAccounts,
          readHistory: (route) => {
            if (historyUnavailable) return route.fulfill({ status: 503, json: {} });
            return route.fulfill({ json: {
              transactions: transfer ? [] : [{
                id, accountId: bank.id, type: "expense", category: "Food", amount,
                date: "2026-06-02", description: null,
              }],
              transfers: transfer ? [{
                id, sourceAccountId: bank.id, destinationAccountId: brokerage.id, amount,
                date: "2026-06-02", direction: "outgoing",
              }] : [],
            } });
          },
          write: (route) => {
            assert.equal(route.request().method(), method);
            assert.equal(new URL(route.request().url()).pathname, `/${kind}s/${id}`);
            historyUnavailable = true;
            return route.fulfill({ status: method === "PATCH" ? 401 : 403, json: {} });
          },
        });
        const historyView = page.getByRole("region", { name: "Transaction history" });
        const oldAmount = page.getByText("−SGD 12.34", { exact: true });
        await oldAmount.waitFor();
        if (method === "PATCH") {
          await historyView.getByRole("button", { name: /^Edit / }).press("Enter");
          const editor = historyView.getByRole("region", { name: `Edit ${kind}` });
          await editor.getByLabel("Amount (SGD)").fill("25.75");
          await editor.getByRole("button", { name: `Save ${kind}` }).press("Enter");
        } else {
          await historyView.getByRole("button", { name: /^Delete / }).press("Enter");
          await page.getByRole("dialog", { name: `Delete ${kind}?` })
            .getByRole("button", { name: `Delete ${kind}`, exact: true }).press("Enter");
        }
        await page.getByText("FinScope couldn’t load the transaction history.", { exact: true }).waitFor();
        assert.equal(await oldAmount.count(), 0);
        const denied = method === "PATCH" ? "save your changes" : "delete this entry";
        await historyView.getByRole("alert").filter({ hasText: `FinScope couldn’t ${denied} because access was denied.` }).waitFor();
        await historyView.getByRole("heading", { name: bank.name }).and(page.locator(":focus")).waitFor();

        historyUnavailable = false;
        amount = "34.56";
        await historyView.getByRole("button", { name: "Try again" }).press("Enter");
        await historyView.getByRole("table").getByText("−SGD 34.56", { exact: true }).waitFor();
      });
    }
  }
});

test("corrects a transfer from the destination and deletes it from the source, refreshing both accounts", async (t) => {
  const [bank, brokerage] = historyAccounts;
  const id = "50000000-0000-4000-8000-000000000024";
  let transfer = {
    id, sourceAccountId: bank.id, destinationAccountId: brokerage.id,
    amount: "10.00", date: "2026-06-02",
  };
  const page = await openWorkspace(t, {
    path: "/accounts",
    accounts: [
      { ...bank, openingBalance: "100.00", balance: "90.00", earliestActivityDate: transfer.date },
      { ...brokerage, balance: "10.00", earliestActivityDate: transfer.date },
    ],
    readHistory: (route, account) => route.fulfill({ json: {
      transactions: [],
      transfers: transfer ? [{ ...transfer, direction: account.id === bank.id ? "outgoing" : "incoming" }] : [],
    } }),
    write: (route, records) => {
      const request = route.request();
      assert.equal(new URL(request.url()).pathname, `/transfers/${id}`);
      if (request.method() === "PATCH") {
        const input = request.postDataJSON();
        assert.deepEqual(input, {
          sourceAccountId: bank.id, destinationAccountId: brokerage.id,
          amount: "25.40", date: "2026-06-05",
        });
        transfer = { ...input, id };
        records[0] = { ...records[0], balance: "74.60", earliestActivityDate: transfer.date };
        records[1] = { ...records[1], balance: "25.40", earliestActivityDate: transfer.date };
        return route.fulfill({ json: transfer });
      }
      assert.equal(request.method(), "DELETE");
      transfer = undefined;
      records[0] = { ...records[0], balance: "100.00", earliestActivityDate: null };
      records[1] = { ...records[1], balance: "0.00", earliestActivityDate: null };
      return route.fulfill({ status: 204 });
    },
  });
  const history = page.getByRole("region", { name: "Transaction history" });
  const accountSelector = page.getByLabel("Financial account", { exact: true });
  const accountsLink = page.getByRole("navigation", { name: "Primary navigation" }).getByRole("link", { name: "Accounts" });
  const bankHistory = page.getByRole("link", { name: `View history for ${bank.name}` });
  const accountRow = (account) => page.getByRole("row").filter({ has: page.getByRole("rowheader", { name: new RegExp(account.name) }) });
  const showBalances = async (bankBalance, brokerageBalance) => {
    await accountRow(bank).getByText(bankBalance, { exact: true }).waitFor();
    await accountRow(brokerage).getByText(brokerageBalance, { exact: true }).waitFor();
  };

  await showBalances("SGD 90.00", "SGD 10.00");
  await bankHistory.click();
  await history.getByText("−SGD 10.00", { exact: true }).waitFor();
  await accountSelector.selectOption(brokerage.id);
  await history.getByText("+SGD 10.00", { exact: true }).waitFor();
  await history.getByRole("button", { name: /^Edit incoming transfer/ }).press("Enter");

  const edit = history.getByRole("region", { name: "Edit transfer" });
  const date = edit.getByLabel("Transfer date");
  const save = edit.getByRole("button", { name: "Save transfer" });
  const sameAccount = edit.getByLabel("Destination financial account").getByRole("option", { name: bank.name });
  await sameAccount.waitFor({ state: "attached" });
  assert.equal(await sameAccount.isDisabled(), true);
  await date.fill("2026-05-31");
  await save.press("Enter");
  await edit.getByText(/Enter a date on or after both accounts/).waitFor();
  await date.fill("2026-06-05");
  await edit.getByLabel("Amount (SGD)").fill("25.40");
  await save.press("Enter");
  await history.getByRole("status").filter({ hasText: "Transfer updated." }).waitFor();
  await history.getByRole("row").filter({ hasText: "5 Jun 2026" }).getByText("+SGD 25.40", { exact: true }).waitFor();

  await accountsLink.click();
  await showBalances("SGD 74.60", "SGD 25.40");
  await bankHistory.click();
  await history.getByRole("row").filter({ hasText: "5 Jun 2026" }).getByText("−SGD 25.40", { exact: true }).waitFor();
  await history.getByRole("button", { name: /^Delete outgoing transfer/ }).press("Enter");
  const confirm = page.getByRole("dialog", { name: "Delete transfer?" });
  await confirm.getByText(/from both histories/).waitFor();
  await confirm.getByRole("button", { name: "Delete transfer", exact: true }).press("Enter");
  const empty = history.getByText("No transactions recorded for this account.");
  await history.getByRole("status").filter({ hasText: "Transfer deleted." }).waitFor();
  await empty.waitFor();
  await accountSelector.selectOption(brokerage.id);
  await history.getByRole("heading", { name: brokerage.name }).waitFor();
  await empty.waitFor();
  await accountsLink.click();
  await showBalances("SGD 100.00", "SGD 0.00");
});

test("corrects a transfer from the source and deletes it from the destination, refreshing both accounts", async (t) => {
  const [bank, brokerage] = historyAccounts;
  const id = "50000000-0000-4000-8000-000000000027";
  let transfer = { id, sourceAccountId: bank.id, destinationAccountId: brokerage.id, amount: "10.00", date: "2026-06-02" };
  const page = await openWorkspace(t, {
    path: "/accounts",
    accounts: [{ ...bank, balance: "90.00" }, { ...brokerage, balance: "10.00" }],
    readHistory: (route, account) => route.fulfill({ json: {
      transactions: [],
      transfers: transfer ? [{ ...transfer, direction: account.id === bank.id ? "outgoing" : "incoming" }] : [],
    } }),
    write: (route, records) => {
      const request = route.request();
      assert.equal(new URL(request.url()).pathname, `/transfers/${id}`);
      if (request.method() === "PATCH") {
        transfer = { ...request.postDataJSON(), id };
        records[0] = { ...records[0], balance: "74.60" };
        records[1] = { ...records[1], balance: "25.40" };
        return route.fulfill({ json: transfer });
      }
      transfer = undefined;
      records[0] = { ...records[0], balance: "100.00" };
      records[1] = { ...records[1], balance: "0.00" };
      return route.fulfill({ status: 204 });
    },
  });
  const history = page.getByRole("region", { name: "Transaction history" });
  const selector = page.getByLabel("Financial account", { exact: true });
  const accountsLink = page.getByRole("navigation", { name: "Primary navigation" }).getByRole("link", { name: "Accounts" });
  const balance = (account, amount) => page.getByRole("row")
    .filter({ has: page.getByRole("rowheader", { name: new RegExp(account.name) }) })
    .getByText(amount, { exact: true }).waitFor();

  await balance(bank, "SGD 90.00");
  await page.getByRole("link", { name: `View history for ${bank.name}` }).click();
  await history.getByRole("button", { name: /^Edit outgoing transfer/ }).press("Enter");
  const edit = history.getByRole("region", { name: "Edit transfer" });
  await edit.getByLabel("Amount (SGD)").fill("25.40");
  await edit.getByRole("button", { name: "Save transfer" }).press("Enter");
  await history.getByText("−SGD 25.40", { exact: true }).waitFor();

  await selector.selectOption(brokerage.id);
  await history.getByText("+SGD 25.40", { exact: true }).waitFor();
  await accountsLink.click();
  await balance(bank, "SGD 74.60");
  await balance(brokerage, "SGD 25.40");

  await page.getByRole("link", { name: `View history for ${brokerage.name}` }).click();
  await history.getByRole("button", { name: /^Delete incoming transfer/ }).press("Enter");
  await page.getByRole("dialog", { name: "Delete transfer?" })
    .getByRole("button", { name: "Delete transfer", exact: true }).press("Enter");
  const empty = history.getByText("No transactions recorded for this account.");
  await empty.waitFor();
  await selector.selectOption(bank.id);
  await history.getByRole("heading", { name: bank.name }).waitFor();
  await empty.waitFor();
  await accountsLink.click();
  await balance(bank, "SGD 100.00");
  await balance(brokerage, "SGD 0.00");
});

test("refreshes the account balance after a transaction is corrected and deleted", async (t) => {
  const [bank] = historyAccounts;
  const id = "50000000-0000-4000-8000-000000000028";
  let transaction = {
    id, accountId: bank.id, type: "income", category: "Other Income",
    amount: "12.34", date: "2026-06-02", description: null,
  };
  const page = await openWorkspace(t, {
    path: "/accounts",
    accounts: [{ ...bank, balance: "12.34" }],
    readHistory: (route) => route.fulfill({ json: {
      transactions: transaction ? [transaction] : [], transfers: [],
    } }),
    write: (route, records) => {
      const request = route.request();
      assert.equal(new URL(request.url()).pathname, `/transactions/${id}`);
      if (request.method() === "PATCH") {
        transaction = { ...transaction, ...request.postDataJSON(), id };
        records[0] = { ...records[0], balance: "15.50" };
        return route.fulfill({ json: transaction });
      }
      transaction = undefined;
      records[0] = { ...records[0], balance: "0.00" };
      return route.fulfill({ status: 204 });
    },
  });
  const history = page.getByRole("region", { name: "Transaction history" });
  const accountsLink = page.getByRole("navigation", { name: "Primary navigation" }).getByRole("link", { name: "Accounts" });
  const historyLink = page.getByRole("link", { name: `View history for ${bank.name}` });
  const balance = (amount) => page.getByRole("row")
    .filter({ has: page.getByRole("rowheader", { name: new RegExp(bank.name) }) })
    .getByText(amount, { exact: true }).waitFor();

  await balance("SGD 12.34");
  await historyLink.click();
  await history.getByRole("button", { name: /^Edit Other Income transaction/ }).press("Enter");
  const edit = history.getByRole("region", { name: "Edit transaction" });
  await edit.getByLabel("Amount (SGD)").fill("15.50");
  await edit.getByRole("button", { name: "Save transaction" }).press("Enter");
  await history.getByText("+SGD 15.50", { exact: true }).waitFor();
  await accountsLink.click();
  await balance("SGD 15.50");

  await historyLink.click();
  await history.getByRole("button", { name: /^Delete Other Income transaction/ }).press("Enter");
  await page.getByRole("dialog", { name: "Delete transaction?" })
    .getByRole("button", { name: "Delete transaction", exact: true }).press("Enter");
  await history.getByText("No transactions recorded for this account.").waitFor();
  await accountsLink.click();
  await balance("SGD 0.00");
});

test("keeps transaction corrections and deletion retryable after validation and request failures", async (t) => {
  const [bank, brokerage] = historyAccounts;
  const id = "50000000-0000-4000-8000-000000000025";
  let transaction = {
    id, accountId: bank.id, type: "income", category: "Other Income",
    amount: "12.34", date: "2026-06-02", description: null,
  };
  let rejectCorrection = true;
  let rejectDeletion = true;
  const correctionError = "Check the transaction amount and try again.";
  const page = await openWorkspace(t, {
    path: `/transactions?account=${bank.id}`,
    accounts: historyAccounts,
    readHistory: (route, account) => route.fulfill({ json: {
      transactions: transaction?.accountId === account.id ? [transaction] : [],
      transfers: [],
    } }),
    write: (route) => {
      const request = route.request();
      assert.equal(new URL(request.url()).pathname, `/transactions/${id}`);
      if (request.method() === "PATCH") {
        const { accountId, amount } = request.postDataJSON();
        assert.deepEqual({ accountId, amount }, { accountId: brokerage.id, amount: "15.50" });
        if (rejectCorrection) {
          rejectCorrection = false;
          return route.fulfill({ status: 400, json: {
            status: "invalid_request", fieldErrors: { amount: correctionError },
          } });
        }
        transaction = { ...transaction, accountId, amount };
        return route.fulfill({ json: transaction });
      }
      assert.equal(request.method(), "DELETE");
      if (rejectDeletion) {
        rejectDeletion = false;
        return route.fulfill({ status: 503, json: { status: "unavailable" } });
      }
      transaction = undefined;
      return route.fulfill({ status: 204 });
    },
  });
  const history = page.getByRole("region", { name: "Transaction history" });
  await history.getByRole("button", { name: /^Edit Other Income transaction/ }).press("Enter");
  const edit = history.getByRole("region", { name: "Edit transaction" });
  const account = edit.getByLabel("Financial account", { exact: true });
  const amount = edit.getByLabel("Amount (SGD)");
  const save = edit.getByRole("button", { name: "Save transaction" });
  await account.selectOption(brokerage.id);
  await amount.fill("0");
  await save.press("Enter");
  await edit.getByText(/Enter a positive SGD amount/).waitFor();
  await amount.fill("15.50");
  await save.click();
  await edit.getByText(correctionError).waitFor();
  assert.equal(await amount.inputValue(), "15.50");
  assert.equal(await account.inputValue(), brokerage.id);
  await history.getByRole("row").getByText("+SGD 12.34", { exact: true }).waitFor();
  await save.click();
  await history.getByRole("status").filter({ hasText: `Transaction moved to ${brokerage.name}.` }).waitFor();
  const empty = history.getByText("No transactions recorded for this account.");
  await empty.waitFor();

  await page.getByLabel("Financial account", { exact: true }).selectOption(brokerage.id);
  const correctedAmount = history.getByText("+SGD 15.50", { exact: true });
  await correctedAmount.waitFor();
  await history.getByRole("button", { name: /^Delete Other Income transaction/ }).press("Enter");
  const confirm = page.getByRole("dialog", { name: "Delete transaction?" });
  const remove = confirm.getByRole("button", { name: "Delete transaction", exact: true });
  await remove.press("Enter");
  await confirm.getByRole("alert").filter({ hasText: "FinScope couldn’t confirm the deletion." }).waitFor();
  await correctedAmount.waitFor();
  await remove.click();
  await confirm.waitFor({ state: "hidden" });
  await history.getByRole("status").filter({ hasText: "Transaction deleted." }).waitFor();
  await empty.waitFor();
});

test("explains a correction that disappeared during save and allows leaving history", async (t) => {
  const [bank] = historyAccounts;
  const transaction = {
    id: "50000000-0000-4000-8000-000000000029", accountId: bank.id, type: "expense",
    category: "Food", amount: "12.34", date: "2026-06-02", description: null,
  };
  let removed = false;
  const page = await openWorkspace(t, {
    path: "/accounts",
    accounts: historyAccounts,
    readHistory: (route) => route.fulfill({ json: {
      transactions: removed ? [] : [transaction], transfers: [],
    } }),
    write: (route) => {
      assert.equal(route.request().method(), "PATCH");
      removed = true;
      return route.fulfill({ status: 404, json: { status: "not_found" } });
    },
  });
  await page.getByRole("link", { name: `View history for ${bank.name}` }).click();
  const historyView = page.getByRole("region", { name: "Transaction history" });
  await historyView.getByRole("button", { name: /^Edit Food transaction/ }).click();
  const draft = historyView.getByRole("region", { name: "Edit transaction" });
  await draft.getByLabel("Amount (SGD)").fill("25.75");
  await draft.getByRole("button", { name: "Save transaction" }).click();
  await historyView.getByRole("alert").filter({ hasText: "This transaction is no longer in this history." }).waitFor({ timeout: 5000 });
  await draft.waitFor({ state: "hidden" });
  await page.evaluate(() => history.back());
  await page.getByRole("heading", { name: "Accounts", exact: true }).waitFor();
});

test("protects a correction draft when history controls would close it", async (t) => {
  const [bank] = historyAccounts;
  const lunch = {
    id: "50000000-0000-4000-8000-000000000030", accountId: bank.id, type: "expense",
    category: "Food", amount: "12.34", date: "2026-06-02", description: null,
  };
  const train = {
    ...lunch, id: "50000000-0000-4000-8000-000000000031", category: "Transport",
    amount: "5.00",
  };
  const page = await openWorkspace(t, {
    path: `/transactions?account=${bank.id}`,
    accounts: [bank],
    readHistory: (route) => route.fulfill({ json: {
      transactions: [lunch, train], transfers: [],
    } }),
  });
  const historyView = page.getByRole("region", { name: "Transaction history" });
  const type = historyView.getByLabel("Filter by type");
  const apply = historyView.getByRole("button", { name: "Apply filters" });
  const clear = historyView.getByRole("button", { name: "Clear filters" });
  const editLunch = historyView.getByRole("button", { name: /^Edit Food transaction/ });
  const editTrain = historyView.getByRole("button", { name: /^Edit Transport transaction/ });
  const draft = historyView.getByRole("region", { name: "Edit transaction" });
  const amount = draft.getByLabel("Amount (SGD)");
  const cancel = draft.getByRole("button", { name: "Cancel" });
  const dialog = page.getByRole("dialog", { name: "Discard unsaved changes?" });
  const keep = dialog.getByRole("button", { name: "Keep editing" });
  const discard = dialog.getByRole("button", { name: "Discard changes" });

  await editLunch.press("Enter");
  await amount.fill("25.75");
  await type.selectOption("expense");
  await apply.press("Enter");
  await keep.and(page.locator(":focus")).press("Enter", { timeout: 5000 });
  await apply.and(page.locator(":focus")).waitFor();
  assert.equal(await amount.inputValue(), "25.75");
  assert.equal(await clear.count(), 0);

  await apply.press("Enter");
  await discard.press("Enter");
  await clear.waitFor();
  await draft.waitFor({ state: "hidden" });
  await editLunch.press("Enter");
  await amount.fill("25.75");

  await clear.press("Enter");
  await keep.press("Enter");
  assert.equal(await type.inputValue(), "expense");
  assert.equal(await amount.inputValue(), "25.75");

  await cancel.press("Enter");
  await keep.press("Enter");
  assert.equal(await amount.inputValue(), "25.75");

  await editTrain.press("Enter");
  await discard.press("Enter");
  assert.equal(await amount.inputValue(), "5.00");
  await cancel.press("Enter");
  await editTrain.and(page.locator(":focus")).waitFor();
});

test("preserves a correction draft when a background account refresh fails", async (t) => {
  const [bank] = historyAccounts;
  const transaction = {
    id: "50000000-0000-4000-8000-000000000035", accountId: bank.id, type: "expense",
    category: "Food", amount: "12.34", date: "2026-06-02", description: null,
  };
  let accountsStatus = 200;
  const page = await openWorkspace(t, {
    path: `/transactions?account=${bank.id}`,
    accounts: historyAccounts,
    accountsStatus: () => accountsStatus,
    readHistory: (route) => route.fulfill({ json: { transactions: [transaction], transfers: [] } }),
  });
  const edit = page.getByRole("button", { name: /^Edit Food transaction/ });
  const amount = page.getByRole("region", { name: "Edit transaction" }).getByLabel("Amount (SGD)");
  await edit.press("Enter");
  await amount.fill("25.75");

  accountsStatus = 503;
  await page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
  const warning = page.getByRole("alert").filter({ hasText: "FinScope couldn’t refresh your financial accounts." });
  await warning.waitFor();
  assert.equal(await amount.inputValue(), "25.75");

  accountsStatus = 200;
  await page.getByRole("button", { name: "Retry account refresh" }).click();
  await warning.waitFor({ state: "hidden" });
  assert.equal(await amount.inputValue(), "25.75");

  accountsStatus = 403;
  await page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
  await page.getByRole("heading", { name: "Access restricted" }).waitFor();
  await amount.waitFor({ state: "hidden" });

  accountsStatus = 503;
  await page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
  await page.getByRole("heading", { name: "Accounts unavailable" }).waitFor();
  assert.equal(await page.getByRole("table", { name: "Transaction history" }).count(), 0);
});

test("allows selecting a replacement account when the edited account disappears during a save", async (t) => {
  const [bank, brokerage] = historyAccounts;
  const transaction = {
    id: "50000000-0000-4000-8000-000000000036", accountId: bank.id, type: "expense",
    category: "Food", amount: "12.34", date: "2026-06-02", description: null,
  };
  let removeAccount = false;
  const saveResponse = Promise.withResolvers();
  const page = await openWorkspace(t, {
    path: `/transactions?account=${bank.id}`,
    accounts: historyAccounts,
    accountsStatus: (records) => {
      if (removeAccount) records.splice(0, records.length, brokerage);
      return 200;
    },
    readHistory: (route, account) => route.fulfill({ json: {
      transactions: account.id === bank.id ? [transaction] : [], transfers: [],
    } }),
    write: async (route) => {
      assert.equal(route.request().method(), "PATCH");
      await saveResponse.promise;
      return route.fulfill({ status: 404, json: {} });
    },
  });
  const draft = page.getByRole("region", { name: "Edit transaction" });
  await page.getByRole("button", { name: /^Edit Food transaction/ }).press("Enter");
  await draft.getByLabel("Amount (SGD)").fill("25.75");
  try {
    await draft.getByRole("button", { name: "Save transaction" }).click();
    await draft.getByRole("button", { name: "Saving changes…" }).waitFor();
    removeAccount = true;
    await page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
    await page.getByRole("alert").filter({ hasText: "This financial account is no longer available." }).waitFor();
    await draft.waitFor({ state: "hidden" });

    await page.getByLabel("Financial account", { exact: true }).selectOption(brokerage.id);
    await page.waitForURL(`**/transactions?account=${brokerage.id}`, { timeout: 5000 });
    await page.getByText("No transactions recorded for this account.").waitFor();
    assert.equal(await page.getByRole("dialog", { name: "Discard unsaved changes?" }).count(), 0);
  } finally {
    saveResponse.resolve();
  }
});

test("keeps a correction draft when cancelling an account switch and discards it on confirmation", async (t) => {
  const [bank, brokerage] = historyAccounts;
  const transaction = {
    id: "50000000-0000-4000-8000-000000000027", accountId: bank.id, type: "expense",
    category: "Food", amount: "12.34", date: "2026-06-02", description: null,
  };
  const page = await openWorkspace(t, {
    path: `/transactions?account=${bank.id}`,
    accounts: historyAccounts,
    readHistory: (route, account) => route.fulfill({ json: {
      transactions: account.id === bank.id ? [transaction] : [], transfers: [],
    } }),
  });
  const history = page.getByRole("region", { name: "Transaction history" });
  const selector = page.getByRole("combobox", { name: "Financial account", exact: true }).first();
  const edit = history.getByRole("button", { name: /^Edit Food transaction/ });
  const draft = history.getByRole("region", { name: "Edit transaction" });
  const amount = draft.getByLabel("Amount (SGD)");
  const confirm = page.getByRole("dialog", { name: "Discard unsaved changes?" });

  await edit.press("Enter");
  await amount.fill("25.75");
  await selector.focus();
  await selector.selectOption(brokerage.id);
  const keepEditing = confirm.getByRole("button", { name: "Keep editing" });
  await keepEditing.and(page.locator(":focus")).waitFor();
  await keepEditing.press("Enter");
  await confirm.waitFor({ state: "hidden" });
  await selector.and(page.locator(":focus")).waitFor();
  assert.equal(new URL(page.url()).searchParams.get("account"), bank.id);
  assert.equal(await selector.inputValue(), bank.id);
  assert.equal(await amount.inputValue(), "25.75");

  await selector.selectOption(brokerage.id);
  await confirm.getByRole("button", { name: "Discard changes" }).press("Enter");
  await page.waitForURL(`**/transactions?account=${brokerage.id}`);
  await history.getByRole("heading", { name: brokerage.name }).waitFor();
  await selector.selectOption(bank.id);
  await edit.press("Enter");
  assert.equal(await amount.inputValue(), "12.34");
});

test("allows Back from a clean transfer editor and protects unsaved edits when leaving Transactions", async (t) => {
  const [bank, brokerage] = historyAccounts;
  const transfer = {
    id: "50000000-0000-4000-8000-000000000028", sourceAccountId: bank.id, destinationAccountId: brokerage.id,
    amount: "10.00", date: "2026-06-02", direction: "outgoing",
  };
  const page = await openWorkspace(t, {
    path: "/accounts",
    accounts: historyAccounts,
    readHistory: (route) => route.fulfill({ json: { transactions: [], transfers: [transfer] } }),
  });
  const accountsHeading = page.getByRole("heading", { name: "Accounts", exact: true });
  const accountsLink = page.getByRole("navigation", { name: "Primary navigation" }).getByRole("link", { name: "Accounts" });
  const bankHistory = page.getByRole("link", { name: `View history for ${bank.name}` });
  const edit = page.getByRole("button", { name: /^Edit outgoing transfer/ });
  const draft = page.getByRole("region", { name: "Edit transfer" });
  const amount = draft.getByLabel("Amount (SGD)");
  const confirm = page.getByRole("dialog", { name: "Discard unsaved changes?" });

  await bankHistory.click();
  await edit.press("Enter");
  await draft.waitFor();
  await page.evaluate(() => history.back());
  await accountsHeading.waitFor();
  assert.equal(await confirm.count(), 0);

  await bankHistory.click();
  await edit.press("Enter");
  await amount.fill("15.55");
  await accountsLink.press("Enter");
  await confirm.waitFor();
  await page.keyboard.press("Escape");
  await confirm.waitFor({ state: "hidden" });
  await accountsLink.and(page.locator(":focus")).waitFor();
  assert.equal(new URL(page.url()).pathname, "/transactions");
  assert.equal(await amount.inputValue(), "15.55");

  await page.evaluate(() => history.back());
  await confirm.getByRole("button", { name: "Discard changes" }).press("Enter");
  await accountsHeading.waitFor();
  await draft.waitFor({ state: "hidden" });
});

test("reloads the same Transactions URL after a workspace download fails", async (t) => {
  const [bank] = historyAccounts;
  const path = `/transactions?account=${bank.id}`;
  let blockDownload = true;
  const page = await openWorkspace(t, {
    path,
    accounts: [bank],
    beforeGoto: (page) => page.route(/\/(assets\/workspace-[^/]+\.js|src\/app\/routes\/workspace\.tsx)(\?.*)?$/,
      (route) => blockDownload ? route.abort() : route.continue()),
  });
  await page.getByRole("alert").filter({ hasText: "FinScope couldn’t load your workspace." }).waitFor();
  assert.equal(new URL(page.url()).pathname + new URL(page.url()).search, path);
  blockDownload = false;
  await page.getByRole("button", { name: "Reload page" }).press("Enter");
  await page.getByRole("heading", { name: bank.name }).waitFor();
  assert.equal(new URL(page.url()).pathname + new URL(page.url()).search, path);
});

test("shows the Google sign-in screen to a signed-out visitor", async (t) => {
  const page = await openWorkspace(t, { path: "/accounts?open=true", signedIn: false });
  await page.getByRole("heading", { name: "Sign in to FinScope" }).waitFor();
  await page.getByRole("button", { name: "Continue with Google" }).waitFor();
  assert.equal(await page.getByRole("navigation", { name: "Primary navigation" }).count(), 0);
});

test("blocks financial workflows when the API refuses workspace access", async (t) => {
  const page = await openWorkspace(t, { accountsStatus: 403 });
  await page.getByRole("heading", { name: "Access restricted" }).waitFor();
  await page.getByRole("alert").filter({ hasText: "designated owner" }).waitFor();
  await page.getByRole("button", { name: "Profile menu" }).press("Enter");
  await page.getByRole("button", { name: "Sign out", exact: true }).waitFor();
  assert.equal(await page.getByRole("button", { name: "Quick actions" }).count(), 0);
  assert.equal(await page.getByRole("heading", { name: "Financial accounts" }).count(), 0);
});

test("offers sign-out when the API rejects an expired session", async (t) => {
  const page = await openWorkspace(t, { accountsStatus: 401 });
  await page.getByRole("alert").filter({ hasText: "Your session could not be verified." }).waitFor();
  await page.getByRole("button", { name: "Profile menu" }).press("Enter");
  await page.getByRole("button", { name: "Sign out", exact: true }).waitFor();
  assert.equal(await page.getByRole("button", { name: "Quick actions" }).count(), 0);
});

const cashAccount = {
  id: "50000000-0000-4000-8000-000000000010",
  name: "Everyday cash", openingDate: "2026-01-01", type: "bank", currency: "SGD",
  openingBalance: "1000.00", balance: "1000.00", earliestActivityDate: null,
};
const brokerageAccount = {
  ...cashAccount, id: "50000000-0000-4000-8000-000000000011", name: "Brokerage", type: "brokerage",
};

test("opens an account from the empty Accounts page and returns to the refreshed list on save", async (t) => {
  let attempts = 0;
  const page = await openWorkspace(t, {
    path: "/accounts",
    write: async (route, records) => {
      assert.equal(route.request().method(), "POST");
      const input = route.request().postDataJSON();
      assert.deepEqual(input, {
        name: "Everyday cash", type: "bank", currency: "SGD", openingDate: "2026-01-01", openingBalance: "1000.00",
      });
      if (++attempts === 1) return route.fulfill({ status: 503, json: { status: "unavailable" } });
      records.push(cashAccount);
      const { balance, earliestActivityDate, ...saved } = cashAccount;
      return route.fulfill({ status: 201, json: saved });
    },
  });

  await page.getByRole("button", { name: "Open your first financial account" }).click();
  const name = page.getByLabel("Account name");
  await name.and(page.locator(":focus")).waitFor();
  await name.fill("Everyday cash");
  await page.getByRole("textbox", { name: "Opening date" }).fill("2026-01-01");
  await page.getByLabel("Opening balance (SGD)").fill("1000.00");
  const submit = page.getByRole("button", { name: "Open account", exact: true });
  await submit.click();
  await page.getByRole("alert").filter({ hasText: "couldn’t confirm" }).waitFor();
  assert.equal(await name.inputValue(), "Everyday cash");
  await submit.click();
  await page.getByRole("status").filter({ hasText: "Everyday cash was opened." }).waitFor();
  await page.getByRole("rowheader", { name: /Everyday cash/ }).waitFor();
  assert.equal(new URL(page.url()).search, "");
});

test("keeps the desktop Overview in place while editing and saving a cash transfer in a dialog", async (t) => {
  const page = await openWorkspace(t, {
    viewport: { width: 1440, height: 900 },
    accounts: [cashAccount, brokerageAccount],
    write: async (route) => {
      const input = route.request().postDataJSON();
      assert.equal(new URL(route.request().url()).pathname, "/transfers");
      assert.equal(input.sourceAccountId, cashAccount.id);
      assert.equal(input.destinationAccountId, brokerageAccount.id);
      assert.equal(input.amount, "5.00");
      return route.fulfill({ status: 201, json: { ...input, id: "50000000-0000-4000-8000-000000000012" } });
    },
  });

  const overviewCard = page.getByRole("region", { name: "Financial accounts" });
  const before = await overviewCard.boundingBox();
  const trigger = page.getByRole("button", { name: "Quick actions" });
  await trigger.press("Enter");
  await page.getByRole("button", { name: "Transfer cash", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Record a transfer" });
  const source = dialog.getByLabel("Source financial account");
  await source.and(page.locator(":focus")).waitFor();
  assert.equal((await overviewCard.boundingBox()).width, before.width);
  assert.ok((await dialog.boundingBox()).width < 1440);
  const close = dialog.getByRole("button", { name: "Close form" });
  await close.press("Shift+Tab");
  await dialog.getByRole("button", { name: "Record transfer", exact: true }).and(page.locator(":focus")).waitFor();
  await page.keyboard.press("Tab");
  await close.and(page.locator(":focus")).waitFor();

  await source.selectOption(cashAccount.id);
  await dialog.getByLabel("Destination financial account").selectOption(brokerageAccount.id);
  const amount = dialog.getByLabel("Amount (SGD)");
  await amount.fill("5.00");
  await page.keyboard.press("Escape");
  const confirm = page.getByRole("dialog", { name: "Discard unsaved changes?" });
  await confirm.getByRole("button", { name: "Keep editing" }).press("Enter");
  await amount.and(page.locator(":focus")).waitFor();
  assert.equal(await amount.inputValue(), "5.00");
  await close.click();
  await confirm.getByRole("button", { name: "Keep editing" }).waitFor();
  await page.keyboard.press("Escape");
  await close.and(page.locator(":focus")).waitFor();
  assert.equal(await amount.inputValue(), "5.00");
  await dialog.getByRole("button", { name: "Record transfer", exact: true }).click();
  await dialog.waitFor({ state: "hidden" });
  await page.getByRole("status").filter({ hasText: "Transfer recorded." }).waitFor();
  await trigger.and(page.locator(":focus")).waitFor();
  assert.equal(new URL(page.url()).pathname, "/");
});

test("shows Quick action forms full-screen on mobile and protects edits during Back navigation", async (t) => {
  const page = await openWorkspace(t, {
    viewport: { width: 390, height: 844 }, accounts: [cashAccount, brokerageAccount],
  });
  await page.getByRole("link", { name: "Manage accounts" }).click();
  await page.getByRole("heading", { name: "Accounts", exact: true }).waitFor();
  const trigger = page.getByRole("button", { name: "Quick actions" });
  await trigger.press("Enter");
  await page.getByRole("button", { name: "Record a transaction", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Record a transaction" });
  await dialog.waitFor();
  assert.deepEqual(await dialog.boundingBox(), { x: 0, y: 0, width: 390, height: 844 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
  const amount = dialog.getByLabel("Amount (SGD)");
  await amount.fill("3.00");
  await page.evaluate(() => history.back());
  const confirm = page.getByRole("dialog", { name: "Discard unsaved changes?" });
  await confirm.getByRole("button", { name: "Keep editing" }).click();
  assert.equal(await amount.inputValue(), "3.00");
  assert.equal(new URL(page.url()).pathname, "/accounts");
  await page.evaluate(() => history.back());
  await confirm.getByRole("button", { name: "Discard changes" }).click();
  await page.getByRole("heading", { name: "Overview", exact: true }).waitFor();
  await dialog.waitFor({ state: "hidden" });
});

test("records a transaction from Accounts and preserves the active destination", async (t) => {
  const page = await openWorkspace(t, {
    path: "/accounts", accounts: [cashAccount],
    write: async (route) => {
      const input = route.request().postDataJSON();
      assert.equal(new URL(route.request().url()).pathname, "/transactions");
      assert.equal(input.accountId, cashAccount.id);
      return route.fulfill({ status: 201, json: {
        ...input, id: "50000000-0000-4000-8000-000000000013", description: null,
      } });
    },
  });
  await page.getByRole("button", { name: "Quick actions" }).press("Enter");
  assert.equal(await page.getByRole("button", { name: "Transfer cash" }).count(), 0);
  assert.equal(await page.getByRole("button", { name: "Record an ETF trade" }).count(), 0);
  await page.getByRole("button", { name: "Record a transaction" }).click();
  const dialog = page.getByRole("dialog", { name: "Record a transaction" });
  await dialog.getByRole("button", { name: "Record transaction", exact: true }).click();
  await dialog.getByLabel("Amount (SGD)").and(page.locator(":focus")).waitFor();
  await dialog.getByLabel("Amount (SGD)").fill("1.00");
  await dialog.getByRole("button", { name: "Record transaction", exact: true }).click();
  await page.getByRole("status").filter({ hasText: "Transaction recorded." }).waitFor();
  assert.equal(new URL(page.url()).pathname, "/accounts");
});

test("records an ETF trade without leaving Overview and links to the saved account's holdings", async (t) => {
  const page = await openWorkspace(t, {
    accounts: [brokerageAccount],
    write: async (route) => {
      const input = route.request().postDataJSON();
      assert.equal(new URL(route.request().url()).pathname, "/etf-trades");
      assert.equal(input.accountId, brokerageAccount.id);
      return route.fulfill({ status: 201, json: {
        ...input, id: "50000000-0000-4000-8000-000000000014",
        fee: "0.00", grossAmount: "20.00", cashMovement: "-20.00", realisedPnl: null,
        canChangeFinancialDetails: true,
      } });
    },
  });
  await page.getByRole("button", { name: "Quick actions" }).press("Enter");
  await page.getByRole("button", { name: "Record an ETF trade" }).click();
  const dialog = page.getByRole("dialog", { name: "Record an ETF trade" });
  await dialog.getByLabel("ETF ticker").fill("EXAMPLE");
  await dialog.getByLabel("Quantity").fill("2");
  await dialog.getByLabel("Execution price per unit (SGD)").fill("10.00");
  await dialog.getByRole("button", { name: "Record trade", exact: true }).click();
  await page.getByRole("status").filter({ hasText: "EXAMPLE buy recorded." }).waitFor();
  assert.equal(new URL(page.url()).pathname, "/");
  await page.getByRole("link", { name: "View brokerage holdings" }).click();
  await page.waitForURL(`**/investments?account=${brokerageAccount.id}`);
  await page.getByRole("region", { name: "Brokerage holdings" })
    .getByRole("heading", { name: brokerageAccount.name, exact: true }).waitFor();
});

for (const viewport of [{ width: 1920, height: 1080 }, { width: 375, height: 667 }]) {
  test(`records an ETF sale at ${viewport.width}px and shows its proceeds, realised profit and shortfall`, async (t) => {
    const security = { ticker: "EXAMPLE", exchange: "", currency: "SGD" };
    const trade = (id, type, quantity, executionPrice, fee, grossAmount, cashMovement, realisedPnl) => ({
      ...security, accountId: brokerageAccount.id, id: `50000000-0000-4000-8000-0000000000${id}`,
      type, date: "2026-11-02", quantity, executionPrice, fee, grossAmount, cashMovement, realisedPnl,
      purpose: "", strategy: "", tags: [], notes: "", canChangeFinancialDetails: true,
    });
    const holding = (units, costBasis, fees, realisedPnl) => ({
      ...security, units, costBasis, averageCost: "55.20", fees, realisedPnl,
      valuation: "awaiting_price", marketPrice: null, marketValue: null, unrealisedPnl: null,
    });
    let ledger = {
      holdings: [holding("20", "1104.00", "4.00", "0.00")],
      trades: [
        trade("21", "buy", "10", "60.00", "2.00", "600.00", "-602.00", null),
        trade("20", "buy", "10", "50.00", "2.00", "500.00", "-502.00", null),
      ],
    };
    const page = await openWorkspace(t, {
      viewport, path: `/investments?account=${brokerageAccount.id}`,
      accounts: [{ ...brokerageAccount, balance: "896.00" }],
      write: async (route, records) => {
        const input = route.request().postDataJSON();
        assert.equal(new URL(route.request().url()).pathname, "/etf-trades");
        assert.equal(input.type, "sell");
        if (input.quantity !== "5") {
          return route.fulfill({ status: 409, json: {
            status: "insufficient_units", shortfall: "5",
            message: `Sale of EXAMPLE on ${input.date} exceeds available units by 5.`,
          } });
        }
        const sale = trade("22", "sell", "5", "65.00", "1.00", "325.00", "324.00", "48.00");
        ledger = { holdings: [holding("15", "828.00", "5.00", "48.00")], trades: [sale, ...ledger.trades] };
        records[0] = { ...records[0], balance: "1220.00" };
        return route.fulfill({ status: 201, json: sale });
      },
      readHoldings: (route) => route.fulfill({ json: ledger }),
    });
    const holdings = page.getByRole("region", { name: "Brokerage holdings" });
    const summary = holdings.locator("article > dl");
    const expectMetrics = async (scope, expected) => {
      for (const [label, value] of expected) await metricValue(scope, label).getByText(value, { exact: true }).waitFor();
    };

    await expectMetrics(summary, [["Units", "20"]]);
    await page.getByRole("button", { name: "Quick actions" }).press("Enter");
    await page.getByRole("button", { name: "Record an ETF trade" }).click();
    const dialog = page.getByRole("dialog", { name: "Record an ETF trade" });
    await dialog.getByLabel("ETF ticker").fill("EXAMPLE");
    await dialog.getByLabel("Trade type").selectOption("sell");
    await dialog.getByLabel("Quantity").fill("25");
    await dialog.getByLabel("Execution price per unit (SGD)").fill("65");
    await dialog.getByLabel("Fee (SGD)").fill("1");
    await dialog.getByRole("button", { name: "Record trade", exact: true }).click();
    await dialog.getByRole("alert").getByText("exceeds available units by 5.").waitFor();
    assert.equal(await fitsViewport(page), true);
    await expectMetrics(summary, [["Units", "20"], ["Remaining cost basis", "SGD 1,104.00"]]);
    await holdings.getByText("SGD 896.00", { exact: true }).waitFor();

    await dialog.getByLabel("Quantity").fill("5");
    await dialog.getByRole("button", { name: "Record trade", exact: true }).click();
    await page.getByRole("status").filter({ hasText: "EXAMPLE sell recorded." }).waitFor();
    await expectMetrics(summary, [
      ["Units", "15"], ["Remaining cost basis", "SGD 828.00"], ["Total fees", "SGD 5.00"],
      ["Realised P&L", "SGD 48.00"],
    ]);
    await holdings.getByText("SGD 1,220.00", { exact: true }).waitFor();
    await holdings.getByText("Trades and cash movements").click();
    const sale = holdings.getByRole("listitem").filter({ hasText: "Sell ·" });
    await expectMetrics(sale, [
      ["Execution price", "SGD 65.00"], ["Gross amount", "SGD 325.00"], ["Fee", "SGD 1.00"],
      ["Brokerage cash movement", "SGD 324.00"], ["Realised P&L", "SGD 48.00"],
    ]);
    assert.equal(await fitsViewport(page), true);
  });
}

test("values a holding from a dated market price and keeps the portfolio partial until every holding is priced", async (t) => {
  for (const viewport of [{ width: 1280, height: 900 }, { width: 320, height: 700 }]) {
    await t.test(`at ${viewport.width}px`, async (t) => {
      const unpriced = {
        exchange: "SGX", currency: "SGD", fees: "4.00", realisedPnl: "0.00",
        valuation: "awaiting_price", marketPrice: null, marketValue: null, unrealisedPnl: null,
      };
      const holdings = [
        { ...unpriced, ticker: "ES3", units: "20", costBasis: "1104.00", averageCost: "55.20" },
        { ...unpriced, ticker: "G3B", units: "4", costBasis: "12.00", averageCost: "3.00" },
      ];
      // API results for the priced holding, taken from the issue's worked example.
      const valuations = {
        62: { marketPrice: { price: "62.00" }, marketValue: "1240.00", unrealisedPnl: "136.00" },
        63: { marketPrice: { price: "63.00" }, marketValue: "1260.00", unrealisedPnl: "156.00" },
      };
      const replies = [];
      const sent = [];
      const page = await openWorkspace(t, {
        viewport, accounts: [brokerageAccount], path: `/investments?account=${brokerageAccount.id}`,
        readHoldings: (route) => route.fulfill({ json: { holdings, trades: [] } }),
        write: async (route) => {
          assert.equal(new URL(route.request().url()).pathname, "/market-prices");
          const input = route.request().postDataJSON();
          sent.push(input);
          const rejected = replies.shift();
          if (rejected) return route.fulfill(rejected);
          const { marketPrice, ...amounts } = valuations[input.price];
          Object.assign(holdings.find(({ ticker }) => ticker === input.ticker), amounts, {
            valuation: "priced", marketPrice: { ...marketPrice, date: input.date },
          });
          return route.fulfill({ json: { ...input, price: marketPrice.price } });
        },
        beforeGoto: async (page) => {
          await page.route(`${apiOrigin}/portfolio`, (route) => route.fulfill({ json: {
            currency: "SGD", knownSubtotal: "2136.00", valuation: "partial",
            unpricedHoldings: holdings.filter(({ valuation }) => valuation === "awaiting_price").length,
          } }));
        },
      });
      const priced = page.getByRole("article").filter({ hasText: "ES3 · SGX" });
      const waiting = page.getByRole("article").filter({ hasText: "G3B · SGX" });
      // Currency formatting separates the code and amount with a non-breaking space.
      const metric = async (card, label) =>
        (await card.locator("dl > div").filter({ has: page.getByText(label, { exact: true }) }).locator("dd").innerText()).replace("\u00a0", " ");
      const date = priced.getByLabel("Quote date");
      const price = priced.getByLabel("Market price per unit (SGD)");
      const save = priced.getByRole("button", { name: "Save price" });
      await priced.getByText("Awaiting price").waitFor();

      await priced.getByRole("button", { name: "Enter price for ES3 · SGX" }).press("Enter");
      await date.and(page.locator(":focus")).waitFor();
      await date.fill("2026-06-10");
      await price.fill("0");
      await price.press("Enter");
      await priced.getByText("Enter a positive SGD price").waitFor();
      await price.fill("62");
      await date.fill("9999-12-31");
      await save.click();
      await priced.getByText("Enter a quote date on or before today.").waitFor();
      assert.deepEqual(sent, []);

      await date.fill("2026-06-10");
      replies.push({ status: 503, json: { status: "unavailable" } });
      await save.click();
      await priced.getByRole("alert").filter({ hasText: "couldn’t confirm the price was saved" }).waitFor();
      const noTrades = "Record a trade in this ETF before entering its price.";
      replies.push({ status: 400, json: { status: "invalid_request", fieldErrors: { ticker: noTrades } } });
      await save.click();
      await priced.getByRole("alert").filter({ hasText: noTrades }).waitFor();
      await save.click();
      await priced.getByRole("status").filter({ hasText: "Saved SGD 62.00 for 10 Jun 2026." }).waitFor();
      await priced.getByRole("button", { name: "Update price for ES3 · SGX" }).and(page.locator(":focus")).waitFor();
      assert.equal(await metric(priced, "Market price per unit"), "SGD 62.00");
      assert.equal(await metric(priced, "Market value"), "SGD 1,240.00");
      assert.equal(await metric(priced, "Unrealised P&L"), "SGD 136.00");
      await priced.getByText("Priced on 10 Jun 2026").waitFor();

      await priced.getByRole("button", { name: "Update price for ES3 · SGX" }).press("Enter");
      await date.fill("2026-06-10");
      await price.fill("63");
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), true);
      await save.click();
      await priced.getByRole("status").filter({ hasText: "Saved SGD 63.00" }).waitFor();
      assert.equal(await metric(priced, "Market value"), "SGD 1,260.00");
      assert.equal(await metric(priced, "Unrealised P&L"), "SGD 156.00");
      assert.equal(await metric(priced, "Units"), "20");
      assert.equal(await metric(priced, "Remaining cost basis"), "SGD 1,104.00");

      await waiting.getByText("Awaiting price").waitFor();
      assert.equal(await metric(waiting, "Units"), "4");
      assert.equal(await metric(waiting, "Remaining cost basis"), "SGD 12.00");
      assert.equal(await metric(waiting, "Market value"), "—");
      assert.deepEqual(sent.at(-1), { ticker: "ES3", exchange: "SGX", currency: "SGD", date: "2026-06-10", price: "63" });

      await page.goto(address);
      const status = page.getByRole("region", { name: "Holdings status" });
      await status.getByText("1 holding awaiting a price", { exact: true }).waitFor();
      assert.equal(await status.getByText(/SGD/).count(), 0);
    });
  }
});

test("requires fresh holdings after a market price save is denied", async (t) => {
  let holdingsStatus = 200;
  const page = await openWorkspace(t, {
    path: `/investments?account=${brokerageAccount.id}`, accounts: [brokerageAccount],
    readHoldings: (route) => holdingsStatus === 200
      ? route.fulfill({ json: { holdings: [openHolding], trades: [] } })
      : route.fulfill({ status: holdingsStatus, json: { status: "unavailable" } }),
    write: (route) => {
      holdingsStatus = 503;
      return route.fulfill({ status: 403, json: { status: "forbidden" } });
    },
  });
  const holdings = page.getByRole("region", { name: "Brokerage holdings" });
  await holdings.getByRole("button", { name: /^Enter price for/ }).click();
  await holdings.getByLabel("Market price per unit (SGD)").fill("62");
  await holdings.getByRole("button", { name: "Save price" }).click();
  await holdings.getByRole("alert").filter({ hasText: "FinScope couldn’t save this price because access was denied." }).waitFor();
  await holdings.getByRole("alert").filter({ hasText: "FinScope couldn’t load these holdings." }).waitFor();
  assert.equal(await holdings.getByRole("article").count(), 0);
  holdingsStatus = 200;
  await holdings.getByRole("button", { name: "Try again" }).press("Enter");
  await holdings.getByRole("article").waitFor();
});

const firstQuickActionField = {
  "Record a transaction": "Financial account",
  "Transfer cash": "Source financial account",
  "Record an ETF trade": "Brokerage account",
};
const secondBank = { ...cashAccount, id: "50000000-0000-4000-8000-000000000015", name: "Savings" };
const destinations = [
  ["Overview", "/"], ["Accounts", "/accounts"],
  ["Transactions", `/transactions?account=${cashAccount.id}`], ["Investments", `/investments?account=${brokerageAccount.id}`],
];

async function openQuickAction(page, name) {
  await page.getByRole("button", { name: "Quick actions" }).press("Enter");
  await page.getByRole("button", { name, exact: true }).and(page.locator(".header-popover-action")).press("Enter");
  const dialog = page.locator(".quick-action-dialog");
  if (firstQuickActionField[name]) await isFocused(dialog.getByLabel(firstQuickActionField[name], { exact: true }));
  return dialog;
}

function isFocused(locator) {
  return locator.and(locator.page().locator(":focus")).waitFor();
}

for (const [title, path] of destinations) {
  test(`opens, protects and dismisses every Quick action form from ${title} at desktop and narrow widths`, async (t) => {
    const page = await openWorkspace(t, {
      viewport: { width: 1440, height: 900 }, path,
      accounts: [{ ...cashAccount, name: `Everyday ${"X".repeat(80)}` }, { ...brokerageAccount, balance: "999999999999.99" }],
    });
    await page.getByRole("heading", { name: title, exact: true, level: 1 }).waitFor();
    const trigger = page.getByRole("button", { name: "Quick actions" });
    const main = page.getByRole("main");
    const confirm = page.getByRole("dialog", { name: "Discard unsaved changes?" });
    for (const width of [1440, 820, 390, 320]) {
      await page.setViewportSize({ width, height: 900 });
      await trigger.waitFor();
      const url = page.url();
      const before = await main.boundingBox();
      for (const [action, edited] of [
        ["Record a transaction", "Amount (SGD)"], ["Transfer cash", "Amount (SGD)"], ["Record an ETF trade", "Quantity"],
      ]) {
        const dialog = await openQuickAction(page, action);
        assert.equal(await page.getByRole("dialog").count(), 1);
        const box = await dialog.boundingBox();
        if (width < 640) assert.deepEqual(box, { x: 0, y: 0, width, height: 900 });
        else assert.ok(box.width < width && box.height <= 900);
        assert.equal((await main.boundingBox()).width, before.width);
        assert.equal(await fitsViewport(page), true);
        assert.equal(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth), true);
        await page.keyboard.press("Escape");
        await dialog.waitFor({ state: "hidden" });
        await isFocused(trigger);

        await openQuickAction(page, action);
        const field = dialog.getByLabel(edited);
        await field.fill("999999999999.99");
        await page.keyboard.press("Escape");
        await isFocused(confirm.getByRole("button", { name: "Keep editing" }));
        await page.keyboard.press("Enter");
        await isFocused(field);
        await page.keyboard.press("Escape");
        await isFocused(confirm.getByRole("button", { name: "Keep editing" }));
        await page.keyboard.press("Escape");
        await isFocused(field);
        await page.keyboard.press("Escape");
        await isFocused(confirm.getByRole("button", { name: "Keep editing" }));
        await page.keyboard.press("Escape");
        await isFocused(field);
        assert.equal(await field.inputValue(), "999999999999.99");
        await dialog.getByRole("button", { name: "Close form" }).press("Enter");
        await confirm.getByRole("button", { name: "Discard changes" }).press("Enter");
        await dialog.waitFor({ state: "hidden" });
        await isFocused(trigger);
        await openQuickAction(page, action);
        assert.equal(await field.inputValue(), "");
        await dialog.getByRole("button", { name: "Close form" }).press("Enter");
        await isFocused(trigger);
        assert.equal(page.url(), url);
      }
    }
    await openQuickAction(page, "Open a financial account");
    await page.waitForURL("**/accounts?open=true");
    await isFocused(page.getByRole("textbox", { name: "Account name" }));
  });
}

test("offers only the Quick actions the owner's accounts can complete", async (t) => {
  const [transaction, transfer, trade] = Object.keys(firstQuickActionField);
  const open = "Open a financial account";
  for (const [accounts, expected] of [
    [[], [open]],
    [[cashAccount], [transaction, open]],
    [[cashAccount, secondBank], [transaction, transfer, open]],
    [[brokerageAccount], [transaction, trade, open]],
    [[cashAccount, brokerageAccount], [transaction, transfer, trade, open]],
  ]) {
    const page = await openWorkspace(t, { accounts, path: "/transactions" });
    await page.getByRole("button", { name: "Quick actions" }).press("Enter");
    assert.deepEqual(await page.locator(".header-popover-action:visible").allTextContents(), expected);
  }
});

test("moves focus to the destination or back to the trigger when navigation closes a Quick action form", async (t) => {
  const page = await openWorkspace(t, {
    path: `/transactions?account=${cashAccount.id}`, accounts: [cashAccount, brokerageAccount],
  });
  const trigger = page.getByRole("button", { name: "Quick actions" });
  const selector = page.getByLabel("Financial account", { exact: true }).and(page.locator("main select"));
  const confirm = page.getByRole("dialog", { name: "Discard unsaved changes?" });
  const selectBrokerage = async () => {
    await selector.selectOption(brokerageAccount.id);
    await page.waitForURL(`**/transactions?account=${brokerageAccount.id}`);
  };

  for (const edit of [false, true]) {
    await selectBrokerage();
    const dialog = await openQuickAction(page, "Record a transaction");
    if (edit) await dialog.getByLabel("Amount (SGD)").fill("3.00");
    await page.evaluate(() => history.back());
    if (edit) await confirm.getByRole("button", { name: "Discard changes" }).press("Enter");
    await page.waitForURL(`**/transactions?account=${cashAccount.id}`);
    await dialog.waitFor({ state: "hidden" });
    await isFocused(trigger);
  }

  for (const edit of [false, true]) {
    await page.getByRole("link", { name: "Investments", exact: true }).click();
    await isFocused(page.getByRole("heading", { name: "Investments", level: 1 }));
    const dialog = await openQuickAction(page, "Record an ETF trade");
    if (edit) await dialog.getByLabel("Quantity").fill("3");
    await page.evaluate(() => history.back());
    if (edit) await confirm.getByRole("button", { name: "Discard changes" }).press("Enter");
    await page.waitForURL("**/transactions?account=*");
    await dialog.waitFor({ state: "hidden" });
    await isFocused(page.getByRole("heading", { name: "Transactions", exact: true, level: 1 }));
  }
});

test("keeps a Quick action draft when a background account refresh fails on Accounts", async (t) => {
  let accountsStatus = 200;
  const page = await openWorkspace(t, {
    path: "/accounts", accounts: [cashAccount], accountsStatus: () => accountsStatus,
  });
  const dialog = await openQuickAction(page, "Record a transaction");
  const amount = dialog.getByLabel("Amount (SGD)");
  await amount.fill("3.00");
  accountsStatus = 503;
  await page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
  await page.getByText("FinScope couldn’t refresh your financial accounts.").waitFor();
  assert.equal(await amount.inputValue(), "3.00");
});

for (const [action, submitName, path, fill] of [
  ["Record a transaction", "Record transaction", "/investments", async (dialog) => {
    await dialog.getByLabel("Financial account").selectOption(cashAccount.id);
    await dialog.getByLabel("Amount (SGD)").fill("3.00");
  }],
  ["Transfer cash", "Record transfer", "/transactions", async (dialog) => {
    await dialog.getByLabel("Source financial account").selectOption(cashAccount.id);
    await dialog.getByLabel("Destination financial account").selectOption(brokerageAccount.id);
    await dialog.getByLabel("Amount (SGD)").fill("3.00");
  }],
  ["Record an ETF trade", "Record trade", "/transactions", async (dialog) => {
    await dialog.getByLabel("ETF ticker").fill("EXAMPLE");
    await dialog.getByLabel("Quantity").fill("3");
    await dialog.getByLabel("Execution price per unit (SGD)").fill("10");
  }],
]) {
  test(`keeps entries and keyboard focus in the form when the API rejects: ${action}`, async (t) => {
    const replies = [
      { status: 503, json: { status: "unavailable" } },
      { status: 400, json: { status: "invalid_request", fieldErrors: { date: "Choose a later date." } } },
    ];
    const page = await openWorkspace(t, {
      path, accounts: [cashAccount, brokerageAccount],
      write: (route) => route.fulfill(replies.shift()),
    });
    const dialog = await openQuickAction(page, action);
    const submit = dialog.getByRole("button", { name: submitName, exact: true });
    await submit.press("Enter");
    await isFocused(dialog.locator("[aria-invalid=true]").first());
    await fill(dialog);
    const entries = () => dialog.locator("input, select, textarea").evaluateAll((fields) => fields.map(({ value }) => value));
    const entered = await entries();
    await submit.press("Enter");
    await dialog.getByRole("alert").filter({ hasText: "couldn’t confirm the save" }).waitFor();
    assert.deepEqual(await entries(), entered);
    await isFocused(submit);
    await submit.press("Enter");
    const date = dialog.locator("input[type=date]");
    await isFocused(date);
    assert.equal(await date.evaluate((field) => document.getElementById(field.getAttribute("aria-describedby")).textContent), "Choose a later date.");
    assert.deepEqual(await entries(), entered);
  });
}

test("records once and stays open when submitted twice or dismissed while a Quick action save is in progress", async (t) => {
  let writes = 0;
  let finishSave;
  const saveHeld = new Promise((resolve) => { finishSave = resolve; });
  const page = await openWorkspace(t, {
    accounts: [cashAccount],
    write: async (route) => {
      writes += 1;
      await saveHeld;
      return route.fulfill({ status: 201, json: {
        ...route.request().postDataJSON(), id: "50000000-0000-4000-8000-000000000060", description: null,
      } });
    },
  });
  await page.getByRole("link", { name: "Transactions", exact: true }).click();
  await page.waitForURL(`**/transactions?account=${cashAccount.id}`);
  const dialog = await openQuickAction(page, "Record a transaction");
  const amount = dialog.getByLabel("Amount (SGD)");
  await amount.fill("3.00");
  await dialog.getByRole("button", { name: "Record transaction", exact: true }).dblclick();
  await dialog.getByRole("button", { name: "Recording transaction…" }).waitFor();
  await isFocused(dialog);
  await page.keyboard.press("Escape");
  await page.evaluate(() => new Promise((resolve) => {
    addEventListener("popstate", () => setTimeout(resolve), { once: true });
    history.back();
  }));
  await page.waitForURL(`**/transactions?account=${cashAccount.id}`);
  assert.equal(await dialog.isVisible(), true);
  assert.equal(await amount.inputValue(), "3.00");
  assert.equal(await page.getByRole("dialog", { name: "Discard unsaved changes?" }).count(), 0);
  finishSave();
  await page.getByRole("status").filter({ hasText: "Transaction recorded." }).waitFor();
  await dialog.waitFor({ state: "hidden" });
  assert.equal(new URL(page.url()).pathname, "/transactions");
  assert.equal(writes, 1);
});

test("announces each Quick action save anew and refreshes the page it was recorded from", async (t) => {
  const saved = [];
  const page = await openWorkspace(t, {
    path: `/transactions?account=${cashAccount.id}`, accounts: [cashAccount, brokerageAccount],
    write: (route, records) => {
      const input = route.request().postDataJSON();
      const id = `50000000-0000-4000-8000-0000000000${40 + saved.length}`;
      records[0] = { ...records[0], balance: "997.00" };
      if (route.request().url().endsWith("/etf-trades")) return route.fulfill({ status: 201, json: {
        ...input, id, fee: "0.00", grossAmount: "20.00", cashMovement: "-20.00", realisedPnl: null, canChangeFinancialDetails: true,
      } });
      saved.push({ ...input, id, description: null });
      return route.fulfill({ status: 201, json: saved.at(-1) });
    },
    readHistory: (route) => route.fulfill({ json: { transactions: saved, transfers: [] } }),
  });
  const notice = page.getByRole("status").filter({ hasText: "Transaction recorded." });
  const rows = page.getByRole("button", { name: /^Edit Food transaction/ });
  let previous;
  for (const count of [1, 2]) {
    const dialog = await openQuickAction(page, "Record a transaction");
    await dialog.getByLabel("Financial account").selectOption(cashAccount.id);
    await dialog.getByLabel("Category").selectOption("Food");
    await dialog.getByLabel("Amount (SGD)").fill("3.00");
    await dialog.getByRole("button", { name: "Record transaction", exact: true }).press("Enter");
    await dialog.waitFor({ state: "hidden" });
    await notice.waitFor();
    await rows.nth(count - 1).waitFor();
    // Screen readers announce inserted status text, so a repeated message needs a new element.
    if (previous) assert.equal(await previous.evaluate((element) => element.isConnected), false);
    previous = await notice.elementHandle();
    await isFocused(page.getByRole("button", { name: "Quick actions" }));
  }
  assert.equal(new URL(page.url()).pathname, "/transactions");

  const dialog = await openQuickAction(page, "Record an ETF trade");
  await dialog.getByLabel("ETF ticker").fill("EXAMPLE");
  await dialog.getByLabel("Quantity").fill("2");
  await dialog.getByLabel("Execution price per unit (SGD)").fill("10.00");
  await dialog.getByRole("button", { name: "Record trade", exact: true }).press("Enter");
  await page.getByRole("status").filter({ hasText: "EXAMPLE buy recorded." }).waitFor();
  assert.equal(new URL(page.url()).pathname, "/transactions");
  await page.getByRole("link", { name: "View brokerage holdings" }).press("Enter");
  await page.waitForURL(`**/investments?account=${brokerageAccount.id}`);
  await isFocused(page.getByRole("heading", { name: "Investments", level: 1 }));
  assert.equal(await page.getByText("EXAMPLE buy recorded.").count(), 0);
});

test("edits and deletes eligible accounts on the Accounts destination", async (t) => {
  const linked = { ...brokerageAccount, earliestActivityDate: "2026-06-01" };
  const page = await openWorkspace(t, {
    path: "/accounts", accounts: [cashAccount, linked],
    write: async (route, records) => {
      assert.equal(new URL(route.request().url()).pathname, `/financial-accounts/${cashAccount.id}`);
      if (route.request().method() === "PATCH") {
        const input = route.request().postDataJSON();
        records[0] = { ...records[0], ...input };
        const { balance, earliestActivityDate, ...saved } = records[0];
        return route.fulfill({ status: 200, json: saved });
      }
      assert.equal(route.request().method(), "DELETE");
      records.shift();
      return route.fulfill({ status: 204 });
    },
  });

  await page.getByRole("button", { name: "Edit Brokerage" }).click();
  assert.equal(await page.getByRole("button", { name: "Delete Brokerage" }).isDisabled(), true);
  await page.getByRole("textbox", { name: "Opening date" }).fill("2026-06-02");
  await page.getByRole("button", { name: "Save changes" }).click();
  await page.getByText(/earliest recorded entry/).waitFor();
  await page.getByRole("button", { name: "Cancel" }).click();

  await page.getByRole("button", { name: "Edit Everyday cash" }).click();
  await page.getByLabel("Account name").fill("Emergency cash");
  await page.getByRole("button", { name: "Save changes" }).click();
  await page.getByRole("status").filter({ hasText: "Emergency cash was updated." }).waitFor();
  const remove = page.getByRole("button", { name: "Delete Emergency cash" });
  await remove.click();
  const confirmation = page.getByRole("dialog", { name: "Delete Emergency cash?" });
  await confirmation.getByRole("button", { name: "Cancel" }).click();
  await remove.and(page.locator(":focus")).waitFor();
  await remove.click();
  await confirmation.getByRole("button", { name: "Delete account", exact: true }).click();
  await remove.waitFor({ state: "detached" });
  await page.getByRole("rowheader", { name: /Brokerage/ }).waitFor();
});

const juneSummary = {
  currency: "SGD", balance: "3000.5012345678901234",
  income: "500.00", expenses: "120.50", netCashflow: "379.50",
  from: "2026-06-01", to: "2026-06-30",
};
const maySummary = { ...juneSummary, income: "80.00", expenses: "200.00", netCashflow: "-120.00", from: "2026-05-02", to: "2026-05-31" };
const awaitingPrices = { currency: "SGD", valuation: "partial", knownSubtotal: "3000.50", unpricedHoldings: 2 };

// Overview reads accounts, a custom period and the portfolio separately. Each reader can be replaced mid-test.
async function openOverview(t, { accounts = [cashAccount, brokerageAccount], beforeGoto, viewport, ...readers } = {}) {
  const reads = {
    current: (route) => route.fulfill({ json: { accounts, summary: juneSummary } }),
    period: (route) => route.fulfill({ json: { accounts, summary: maySummary } }),
    portfolio: (route) => route.fulfill({ json: awaitingPrices }),
    ...readers,
  };
  const page = await openWorkspace(t, {
    accounts, viewport,
    beforeGoto: async (page) => {
      await beforeGoto?.(page);
      await page.route(`${apiOrigin}/financial-accounts?*`, (route) => {
        const query = new URL(route.request().url()).searchParams;
        return query.has("from") ? reads.period(route, query) : reads.current(route);
      });
      await page.route(`${apiOrigin}/portfolio`, (route) => reads.portfolio(route));
    },
  });
  const section = (name) => page.getByRole("region", { name, exact: true });
  return {
    page, reads,
    cash: section("Current cash"), holdings: section("Holdings status"),
    period: section("Period summary"), accounts: section("Financial accounts"),
  };
}

async function applyPeriod(period, from, to) {
  await period.getByLabel("Reporting start date").fill(from);
  await period.getByLabel("Reporting end date").fill(to);
  await period.getByRole("button", { name: "Apply period" }).press("Enter");
}

const unavailable = (route) => route.fulfill({ status: 503, json: { status: "unavailable" } });
const fitsPageWidth = (page) => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);

test("keeps current cash in place while a custom period loads and resets to the current month", async (t) => {
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  const requested = [];
  const { page, cash, period, accounts } = await openOverview(t, {
    period: async (route, query) => {
      requested.push([query.get("from"), query.get("to")]);
      await held;
      return route.fulfill({ json: { accounts: [cashAccount, brokerageAccount], summary: maySummary } });
    },
  });

  await cash.getByText("SGD 3,000.5012345678901234", { exact: true }).waitFor();
  await period.getByText("SGD 379.50", { exact: true }).waitFor();
  await period.getByRole("status").filter({ hasText: "1 Jun 2026 to 30 Jun 2026" }).waitFor();
  assert.equal(await period.getByRole("button", { name: "This month" }).count(), 0);

  await applyPeriod(period, "2026-05-02", "2026-05-31");
  await period.getByRole("status").filter({ hasText: "Loading 2 May 2026 to 31 May 2026" }).waitFor();
  assert.equal(await period.getByText("SGD").count(), 0);
  assert.equal(await period.getByText("Pending", { exact: true }).count(), 3);
  await cash.getByText("SGD 3,000.5012345678901234", { exact: true }).waitFor();
  await accounts.getByText("SGD 1,000.00", { exact: true }).first().waitFor();

  release();
  await period.getByText("-SGD 120.00", { exact: true }).waitFor();
  await period.getByRole("status").filter({ hasText: "2 May 2026 to 31 May 2026" }).waitFor();
  assert.deepEqual(requested, [["2026-05-02", "2026-05-31"]]);
  await cash.getByText("SGD 3,000.5012345678901234", { exact: true }).waitFor();

  await period.getByRole("button", { name: "This month" }).press("Enter");
  await period.getByText("SGD 379.50", { exact: true }).waitFor();
  await period.getByLabel("Reporting start date").and(page.locator(":focus")).waitFor();
  assert.equal(await period.getByRole("button", { name: "This month" }).count(), 0);
});

test("rejects an inverted reporting period without requesting it and accepts a single day", async (t) => {
  const requested = [];
  const { period } = await openOverview(t, {
    period: (route, query) => {
      requested.push([query.get("from"), query.get("to")]);
      return route.fulfill({ json: { accounts: [], summary: { ...maySummary, from: query.get("from"), to: query.get("to") } } });
    },
  });
  await period.getByText("SGD 379.50", { exact: true }).waitFor();

  await applyPeriod(period, "2026-05-31", "2026-05-01");
  await period.getByText("The start date must be on or before the end date.").waitFor();
  assert.equal(await period.getByLabel("Reporting end date").getAttribute("aria-invalid"), "true");
  await period.getByText("SGD 379.50", { exact: true }).waitFor();
  await applyPeriod(period, "2026-05-31", "");
  await period.getByText("Enter a valid reporting date.").waitFor();
  assert.deepEqual(requested, []);

  await applyPeriod(period, "2026-05-31", "2026-05-31");
  await period.getByText("-SGD 120.00", { exact: true }).waitFor();
  assert.deepEqual(requested, [["2026-05-31", "2026-05-31"]]);
});

test("moves the default period to the new month at midnight in Singapore", async (t) => {
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  const { page, reads, cash, period } = await openOverview(t, {
    beforeGoto: (page) => page.clock.install({ time: new Date("2026-06-30T15:59:00Z") }),
  });
  await period.getByRole("status").filter({ hasText: "1 Jun 2026 to 30 Jun 2026" }).waitFor();
  assert.equal(await period.getByLabel("Reporting end date").inputValue(), "2026-06-30");

  const julySummary = { ...juneSummary, income: "0.00", expenses: "0.00", netCashflow: "0.00", from: "2026-07-01", to: "2026-07-31" };
  reads.current = async (route) => {
    await held;
    return route.fulfill({ json: { accounts: [cashAccount], summary: julySummary } });
  };
  await page.clock.runFor(61_000);
  await period.getByRole("status").filter({ hasText: "Loading this month" }).waitFor();
  assert.equal(await period.getByText("Pending", { exact: true }).count(), 3);
  assert.equal(await period.getByText("SGD").count(), 0);
  await cash.getByText("SGD 3,000.5012345678901234", { exact: true }).waitFor();

  release();
  await period.getByRole("status").filter({ hasText: "1 Jul 2026 to 31 Jul 2026" }).waitFor();
  assert.equal(await period.getByLabel("Reporting start date").inputValue(), "2026-07-01");
  assert.equal(await period.getByLabel("Reporting end date").inputValue(), "2026-07-31");
  assert.equal(await period.getByText("SGD 0.00", { exact: true }).count(), 3);
});

test("hides the ended month when its replacement fails and keeps dates being typed", async (t) => {
  const { page, reads, period } = await openOverview(t, {
    beforeGoto: (page) => page.clock.install({ time: new Date("2026-06-30T15:59:00Z") }),
  });
  await period.getByText("SGD 379.50", { exact: true }).waitFor();
  await period.getByLabel("Reporting start date").fill("2026-06-15");

  reads.current = unavailable;
  await page.clock.runFor(61_000);
  await period.getByRole("status").filter({ hasText: "Loading this month" }).waitFor();
  await page.clock.runFor(5_000);
  await period.getByRole("alert").filter({ hasText: "Period summary unavailable for this month." }).waitFor();
  assert.equal(await period.getByText("SGD").count(), 0);
  assert.equal(await period.getByLabel("Reporting start date").inputValue(), "2026-06-15");

  reads.current = (route) => route.fulfill({ json: {
    accounts: [cashAccount], summary: { ...juneSummary, income: "7.00", from: "2026-07-01", to: "2026-07-31" },
  } });
  await period.getByRole("button", { name: "Try again" }).press("Enter");
  await period.getByText("SGD 7.00", { exact: true }).waitFor();
  await period.getByRole("status").filter({ hasText: "1 Jul 2026 to 31 Jul 2026" }).waitFor();
});

test("shows awaiting prices without repeating cash and keeps the complete valuation", async (t) => {
  const { page, reads, holdings } = await openOverview(t);
  await holdings.getByText("2 holdings awaiting prices").waitFor();
  assert.equal(await holdings.getByText("SGD").count(), 0);

  reads.portfolio = (route) => route.fulfill({ json: {
    currency: "SGD", valuation: "complete", knownSubtotal: "3000.5012345678901234", unpricedHoldings: 0,
  } });
  await page.reload();
  await holdings.getByText("SGD 3,000.5012345678901234", { exact: true }).waitFor();
  assert.equal(await holdings.getByText(/awaiting prices?$/).count(), 0);
});

test("contains each Overview request failure to its own section and recovers on retry", async (t) => {
  const { page, reads, cash, holdings, period, accounts } = await openOverview(t, { portfolio: unavailable, period: unavailable });
  const ready = reads.current;

  await holdings.getByRole("alert").filter({ hasText: "Portfolio valuation unavailable." }).waitFor();
  await cash.getByText("SGD 3,000.5012345678901234", { exact: true }).waitFor();
  reads.portfolio = (route) => route.fulfill({ json: { ...awaitingPrices, unpricedHoldings: 1 } });
  await holdings.getByRole("button", { name: "Try again" }).press("Enter");
  await holdings.getByText("1 holding awaiting a price").waitFor();

  await applyPeriod(period, "2026-05-02", "2026-05-31");
  await period.getByRole("alert").filter({ hasText: "2 May 2026 to 31 May 2026" }).waitFor();
  assert.equal(await period.getByText("SGD").count(), 0);
  await cash.getByText("SGD 3,000.5012345678901234", { exact: true }).waitFor();
  reads.period = (route) => route.fulfill({ json: { accounts: [], summary: maySummary } });
  await period.getByRole("button", { name: "Try again" }).press("Enter");
  await period.getByText("-SGD 120.00", { exact: true }).waitFor();

  reads.current = unavailable;
  await page.reload();
  await accounts.getByRole("alert").waitFor();
  await cash.getByRole("alert").waitFor();
  await holdings.getByText("1 holding awaiting a price").waitFor();
  await applyPeriod(period, "2026-05-02", "2026-05-31");
  await period.getByText("-SGD 120.00", { exact: true }).waitFor();
  reads.current = ready;
  await accounts.getByRole("button", { name: "Try again" }).press("Enter");
  await cash.getByText("SGD 3,000.5012345678901234", { exact: true }).waitFor();
  await accounts.getByRole("link", { name: cashAccount.name }).waitFor();
});

test("restricts the workspace when a period request is denied", async (t) => {
  const denied = (route) => route.fulfill({ status: 403, json: { status: "forbidden" } });
  const { page, reads, cash, period } = await openOverview(t);
  await cash.getByText("SGD 3,000.5012345678901234", { exact: true }).waitFor();
  reads.period = denied;
  reads.current = denied;
  await applyPeriod(period, "2026-05-02", "2026-05-31");
  await page.getByRole("heading", { name: "Access restricted" }).waitFor();
  await page.getByRole("link", { name: "Accounts", exact: true }).click();
  await page.getByRole("heading", { name: "Access restricted" }).waitFor();
  assert.equal(await page.getByText("SGD").count(), 0);
});

test("explains empty Overview sections and links to opening an account", async (t) => {
  const noAccounts = await openOverview(t, { accounts: [], portfolio: unavailable });
  await noAccounts.cash.getByText(/^No cash recorded yet/).waitFor();
  assert.equal(await noAccounts.cash.getByText("SGD").count(), 0);
  await noAccounts.holdings.getByText(/^No brokerage accounts yet/).waitFor();
  assert.equal(await noAccounts.holdings.getByRole("alert").count(), 0);
  await noAccounts.accounts.getByText("No financial accounts yet.").waitFor();
  await noAccounts.accounts.getByRole("link", { name: "Open your first financial account" }).press("Enter");
  await noAccounts.page.getByRole("region", { name: "Open a financial account" }).waitFor();

  const bankOnly = await openOverview(t, { accounts: [{ ...cashAccount, balance: "0.00" }] });
  await bankOnly.holdings.getByText(/^No brokerage accounts yet/).waitFor();
  await bankOnly.accounts.getByText("SGD 0.00", { exact: true }).waitFor();
});

test("opens the matching account from each Overview account link", async (t) => {
  const { page, accounts } = await openOverview(t, { viewport: { width: 1024, height: 500 }, accounts: [
    ...Array.from({ length: 12 }, (_, index) => ({
      ...cashAccount, id: `50000000-0000-4000-8000-0000000001${String(index).padStart(2, "0")}`, name: `Savings ${index + 1}`,
    })),
    brokerageAccount,
  ] });

  await accounts.getByRole("link", { name: "Savings 12", exact: true }).press("Enter");
  const row = page.getByRole("heading", { name: "Savings 12", exact: true });
  await row.and(page.locator(":focus")).waitFor();
  assert.equal(new URL(page.url()).pathname, "/accounts");
  await page.waitForFunction((element) => {
    const { top, bottom } = element.getBoundingClientRect();
    return top >= 0 && bottom <= window.innerHeight;
  }, await row.elementHandle());
  await page.goBack();
  await accounts.getByRole("link", { name: brokerageAccount.name, exact: true }).press("Enter");
  await page.getByRole("heading", { name: "Investments", exact: true }).and(page.locator(":focus")).waitFor();
  await page.getByRole("region", { name: "Brokerage holdings" }).waitFor();
  const { pathname, searchParams } = new URL(page.url());
  assert.equal(pathname, "/investments");
  assert.equal(searchParams.get("account"), brokerageAccount.id);
});

test("fits added full-width and paired sections into the Overview grid without moving existing ones", async (t) => {
  const { page, cash, holdings, period, accounts } = await openOverview(t, {
    viewport: { width: 1440, height: 1000 },
    accounts: [{ ...cashAccount, name: "W".repeat(100), balance: "999999999999.9912345678901234" }, brokerageAccount],
  });
  await accounts.getByText("SGD 999,999,999,999.9912345678901234", { exact: true }).waitFor();
  await holdings.getByText("2 holdings awaiting prices").waitFor();
  const sections = [cash, holdings, period, accounts];
  const layout = () => Promise.all(sections.map((section) => section.boundingBox()));
  const before = await layout();
  assert.equal(before[0].y, before[1].y);
  assert.ok(before[0].x + before[0].width < before[1].x);
  assert.equal(before[2].width, before[3].width);

  // The fixture sections use the same public markup as OverviewSection.
  await accounts.evaluate((section) => {
    for (const [name, span] of [["Fixture trend", "full"], ["Fixture spending", "half"], ["Fixture activity", "half"]]) {
      const added = document.createElement("section");
      added.className = section.className;
      added.dataset.span = span;
      added.setAttribute("aria-label", name);
      added.textContent = `${name}: SGD 123.45`;
      section.parentElement.append(added);
    }
  });
  const [trend, spending, activity] = ["Fixture trend", "Fixture spending", "Fixture activity"]
    .map((name) => page.getByRole("region", { name }));
  assert.deepEqual(await layout(), before);
  const [full, left, right] = await Promise.all([trend, spending, activity].map((section) => section.boundingBox()));
  assert.equal(full.width, before[2].width);
  assert.equal(left.y, right.y);
  assert.equal(left.width, right.width);
  assert.equal(new URL(page.url()).pathname, "/");
  await page.getByRole("navigation", { name: "Primary navigation" }).waitFor();

  for (const width of [1440, 1024, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    assert.equal(await fitsPageWidth(page), true, `Page width at ${width}px`);
  }
  const [stackedLeft, stackedRight] = await Promise.all([spending, activity].map((section) => section.boundingBox()));
  assert.equal(stackedLeft.x, stackedRight.x);
  assert.ok(stackedRight.y > stackedLeft.y);
});

test("ignores a superseded period's late figures and keeps an overdrawn cash sign", async (t) => {
  let releaseFirst;
  const firstHeld = new Promise((resolve) => { releaseFirst = resolve; });
  let firstSettled;
  const firstDone = new Promise((resolve) => { firstSettled = resolve; });
  const overdrawn = { ...cashAccount, balance: "-50.25" };
  const { page, cash, period, accounts } = await openOverview(t, {
    current: (route) => route.fulfill({ json: { accounts: [overdrawn], summary: { ...juneSummary, balance: "-50.25" } } }),
    period: async (route, query) => {
      const range = { from: query.get("from"), to: query.get("to") };
      if (range.from === "2026-04-01") {
        await firstHeld;
        // The browser may already have cancelled this request.
        await route.fulfill({ json: { accounts: [], summary: { ...juneSummary, income: "44.44", ...range } } }).catch(() => {});
        return firstSettled();
      }
      return route.fulfill({ json: { accounts: [], summary: { ...maySummary, ...range } } });
    },
  });
  await cash.getByText("-SGD 50.25", { exact: true }).waitFor();
  await accounts.getByText("-SGD 50.25", { exact: true }).waitFor();

  await applyPeriod(period, "2026-04-01", "2026-04-30");
  await period.getByRole("status").filter({ hasText: "Loading 1 Apr 2026 to 30 Apr 2026" }).waitFor();
  await applyPeriod(period, "2026-05-02", "2026-05-31");
  await period.getByText("-SGD 120.00", { exact: true }).waitFor();
  releaseFirst();
  await firstDone;
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await period.getByRole("status").filter({ hasText: "2 May 2026 to 31 May 2026" }).waitFor();
  await period.getByText("-SGD 120.00", { exact: true }).waitFor();
  assert.equal(await period.getByText("SGD 44.44").count(), 0);
  await cash.getByText("-SGD 50.25", { exact: true }).waitFor();
});
