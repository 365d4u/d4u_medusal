-- Import only ID-bound digests and independent random Medusa tokens. Never log order keys.
CREATE TABLE IF NOT EXISTS d4u_woo_payment_link (
  order_number integer PRIMARY KEY,
  key_hash text NOT NULL,
  alias_hash text,
  token text NOT NULL,
  amount numeric(18,2) NOT NULL,
  paypal_order text,
  created_at timestamptz DEFAULT now(),
  deferred_ref text,
  deferred_id text
);
CREATE INDEX IF NOT EXISTS d4u_woo_paypal_order ON d4u_woo_payment_link(paypal_order)
  WHERE paypal_order IS NOT NULL;
CREATE TABLE IF NOT EXISTS d4u_woo_receipt (
  order_number integer NOT NULL REFERENCES d4u_woo_payment_link(order_number),
  method text NOT NULL,
  transaction_id text NOT NULL,
  state text NOT NULL,
  amount numeric(18,2) NOT NULL,
  created_at timestamptz DEFAULT now(),
  seen_at timestamptz DEFAULT now(),
  PRIMARY KEY (method,transaction_id,state)
);
