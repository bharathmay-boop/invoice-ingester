-- Which of a rate's dates came from the period typed at confirmation rather
-- than from the document, so reopening a contract can ask for them again (#317).
ALTER TABLE contract_rate
  ADD COLUMN IF NOT EXISTS from_period_start boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS from_period_end boolean NOT NULL DEFAULT false;
