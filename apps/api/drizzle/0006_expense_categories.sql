ALTER TABLE finscope_private.transactions DROP CONSTRAINT transactions_check;
--> statement-breakpoint
ALTER TABLE finscope_private.transactions ADD COLUMN need_or_want text;
--> statement-breakpoint
UPDATE finscope_private.transactions SET
  category = CASE WHEN category IN ('Bills', 'Other Expense') THEN 'Others' ELSE category END,
  -- Every old category maps to one whose default is Need.
  need_or_want = 'Need'
WHERE type = 'expense';
--> statement-breakpoint
ALTER TABLE finscope_private.transactions ADD CONSTRAINT transactions_check CHECK (
  (type = 'income' AND category IN ('Salary', 'Other Income') AND need_or_want IS NULL) OR
  (type = 'expense' AND need_or_want IS NOT NULL AND need_or_want IN ('Need', 'Want') AND category IN (
    'Transport', 'Food', 'Shopping', 'Personal Care', 'Entertainment', 'Insurance', 'Health', 'Gifts', 'Home',
    'Travel', 'Others'
  ))
);
