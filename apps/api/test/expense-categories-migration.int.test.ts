import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Pool } from "pg";
import { test } from "vitest";
import { migrateDatabase } from "../src/infrastructure/postgres.ts";

const databaseUrl = process.env.FINSCOPE_TEST_DATABASE_URL;

test(
  "the sheet categories migration converts expenses saved with the old categories",
  {
    skip: !databaseUrl,
  },
  async ({ onTestFinished }) => {
    // A separate database, because the other integration tests migrate the shared one to the latest schema.
    const name = `migration_${randomUUID().replaceAll("-", "")}`;
    const admin = new Pool({ connectionString: databaseUrl });
    await admin.query(`CREATE DATABASE ${name}`);
    const url = new URL(databaseUrl!);
    url.pathname = `/${name}`;
    const pool = new Pool({ connectionString: url.href });
    const folder = await mkdtemp(join(tmpdir(), "finscope-migrations-"));
    onTestFinished(async () => {
      await pool.end();
      await admin.query(`DROP DATABASE ${name}`);
      await admin.end();
      await rm(folder, { recursive: true, force: true });
    });

    await cp(fileURLToPath(new URL("../drizzle", import.meta.url)), folder, { recursive: true });
    const journalPath = join(folder, "meta/_journal.json");
    const journal = JSON.parse(await readFile(journalPath, "utf8"));
    const cut = journal.entries.findIndex(({ tag }: { tag: string }) =>
      tag.endsWith("_expense_categories"),
    );
    assert.notEqual(cut, -1);
    await writeFile(
      journalPath,
      JSON.stringify({ ...journal, entries: journal.entries.slice(0, cut) }),
    );
    await migrate(drizzle(pool), {
      migrationsFolder: folder,
      migrationsSchema: "finscope_private",
    });

    const owner = randomUUID();
    const account = randomUUID();
    await pool.query(
      `INSERT INTO finscope_private.financial_accounts
    (id, owner_user_id, name, type, opening_date, opening_balance) VALUES ($1, $2, 'Savings', 'bank', '2026-01-01', 0)`,
      [account, owner],
    );
    for (const [type, category] of [
      ["expense", "Food"],
      ["expense", "Transport"],
      ["expense", "Shopping"],
      ["expense", "Bills"],
      ["expense", "Other Expense"],
      ["income", "Salary"],
      ["income", "Other Income"],
    ]) {
      await pool.query(
        `INSERT INTO finscope_private.transactions
      (owner_user_id, account_id, type, amount, date, category) VALUES ($1, $2, $3, 1, '2026-02-01', $4)`,
        [owner, account, type, category],
      );
    }

    await migrateDatabase(pool);

    const { rows } =
      await pool.query(`SELECT type, category, need_or_want FROM finscope_private.transactions
    ORDER BY type, category`);
    assert.deepEqual(
      rows.map((row) => [row.type, row.category, row.need_or_want]),
      [
        ["expense", "Food", "Need"],
        ["expense", "Others", "Need"],
        ["expense", "Others", "Need"],
        ["expense", "Shopping", "Need"],
        ["expense", "Transport", "Need"],
        ["income", "Other Income", null],
        ["income", "Salary", null],
      ],
    );
  },
);
