-- Deux monnaies : le franc congolais (CDF, sans centimes) et le dollar américain (USD, compté en cents).
-- Tous les montants existants sont en francs : ils gardent leur valeur et reçoivent la monnaie CDF.
-- Les colonnes « _fc » sont renommées pour qu'un nombre de cents ne soit jamais lu comme des francs.

ALTER TABLE fees RENAME COLUMN amount_fc TO amount;
ALTER TABLE fees ADD COLUMN currency text NOT NULL DEFAULT 'CDF' CHECK (currency IN ('CDF', 'USD'));
ALTER TABLE fees ALTER COLUMN currency DROP DEFAULT;
ALTER TABLE fees ADD CHECK (currency <> 'USD' OR amount <= 10000000);
ALTER TABLE fees ADD UNIQUE (school_id, id, currency);

ALTER TABLE invoices RENAME COLUMN amount_fc TO amount;
ALTER TABLE invoices RENAME COLUMN discount_fc TO discount;
ALTER TABLE invoices ADD COLUMN currency text NOT NULL DEFAULT 'CDF' CHECK (currency IN ('CDF', 'USD'));
ALTER TABLE invoices ALTER COLUMN currency DROP DEFAULT;
ALTER TABLE invoices ADD UNIQUE (school_id, id, currency);
ALTER TABLE invoices ADD FOREIGN KEY (school_id, fee_id, currency) REFERENCES fees (school_id, id, currency);

-- amount et currency : ce qui a été reçu. credited_* : ce qui est porté au compte de l'élève.
-- rate : francs pour 1 dollar au moment du paiement, figé ensuite.
ALTER TABLE payments RENAME COLUMN amount_fc TO amount;
ALTER TABLE payments ADD COLUMN currency text NOT NULL DEFAULT 'CDF' CHECK (currency IN ('CDF', 'USD'));
ALTER TABLE payments ADD COLUMN credited_currency text NOT NULL DEFAULT 'CDF' CHECK (credited_currency IN ('CDF', 'USD'));
ALTER TABLE payments ADD COLUMN credited_amount bigint CHECK (credited_amount > 0);
ALTER TABLE payments ADD COLUMN rate integer CHECK (rate BETWEEN 500 AND 20000);
UPDATE payments SET credited_amount = amount;
ALTER TABLE payments ALTER COLUMN credited_amount SET NOT NULL;
ALTER TABLE payments ALTER COLUMN currency DROP DEFAULT;
ALTER TABLE payments ALTER COLUMN credited_currency DROP DEFAULT;
ALTER TABLE payments ADD CONSTRAINT payments_conversion CHECK (
  CASE WHEN currency = credited_currency THEN rate IS NULL AND credited_amount = amount
       ELSE rate IS NOT NULL AND credited_amount = CASE currency WHEN 'CDF' THEN round(amount * 100.0 / rate) ELSE round(amount * rate / 100.0) END
  END);
ALTER TABLE payments ADD UNIQUE (school_id, id, credited_currency);

-- Un paiement ne peut régler qu'une facture de la monnaie portée au compte.
ALTER TABLE payment_allocations RENAME COLUMN amount_fc TO amount;
ALTER TABLE payment_allocations ADD COLUMN currency text NOT NULL DEFAULT 'CDF';
ALTER TABLE payment_allocations ALTER COLUMN currency DROP DEFAULT;
ALTER TABLE payment_allocations ADD FOREIGN KEY (school_id, payment_id, currency) REFERENCES payments (school_id, id, credited_currency);
ALTER TABLE payment_allocations ADD FOREIGN KEY (school_id, invoice_id, currency) REFERENCES invoices (school_id, id, currency);

-- Taux fixé par chaque école. L'historique ne se modifie pas : on ajoute une ligne, la dernière s'applique.
CREATE TABLE exchange_rates (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  school_id  uuid NOT NULL,
  rate       integer NOT NULL CHECK (rate BETWEEN 500 AND 20000), -- francs pour 1 dollar
  set_by     uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (school_id, set_by) REFERENCES users (school_id, id)
);
CREATE INDEX exchange_rates_latest ON exchange_rates (school_id, id DESC);
REVOKE ALL ON exchange_rates FROM PUBLIC;
ALTER TABLE exchange_rates ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON exchange_rates USING (school_id = current_school()) WITH CHECK (school_id = current_school());
GRANT SELECT, INSERT ON exchange_rates TO edumanage_app;
