-- What happens to an invoice after it is saved (#313). "Ready to pay" and "on
-- hold over a contract finding" are not stored: they are worked out from these
-- columns and the line tags, so they cannot go stale.
ALTER TABLE invoice
  ADD COLUMN accepted_at timestamptz,
  ADD COLUMN hold_reason text,
  ADD COLUMN paid_on date,
  -- What a voided invoice goes back to when it is restored.
  ADD COLUMN voided_from text;

-- 'void' keeps the record and takes it out of spend: every total already asks
-- for 'confirmed'.
ALTER TABLE invoice DROP CONSTRAINT invoice_status_check;
ALTER TABLE invoice ADD CONSTRAINT invoice_status_check
  CHECK (status IN ('pending', 'needs_review', 'confirmed', 'void'));
