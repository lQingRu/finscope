CREATE TABLE finscope_private.market_prices (
  owner_user_id uuid NOT NULL,
  ticker text NOT NULL CHECK (ticker ~ '^[A-Z0-9][A-Z0-9._/-]{0,23}$'),
  exchange text NOT NULL DEFAULT '' CHECK (exchange ~ '^[A-Z0-9._-]{0,20}$'),
  date date NOT NULL CHECK (date BETWEEN DATE '0001-01-01' AND DATE '9999-12-31'),
  price numeric(20, 8) NOT NULL CHECK (price > 0 AND price <> 'NaN'::numeric),
  PRIMARY KEY (owner_user_id, ticker, exchange, date)
);
--> statement-breakpoint
REVOKE ALL ON TABLE finscope_private.market_prices FROM PUBLIC;
--> statement-breakpoint
ALTER TABLE finscope_private.market_prices ENABLE ROW LEVEL SECURITY;
