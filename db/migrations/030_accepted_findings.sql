-- Accepting a contract finding (#314). The acceptance is of one answer: if a
-- later re-check gives a different tag or amount, the line is open again. One
-- generated column says so, and every query reads it.
ALTER TABLE line_item
  ADD COLUMN accepted_tag text,
  ADD COLUMN accepted_impact numeric(14,2),
  ADD COLUMN accepted_at timestamptz;

ALTER TABLE line_item
  ADD COLUMN finding_open boolean GENERATED ALWAYS AS (
    variance_tag IS NOT NULL
    AND variance_tag <> 'matches_contract'
    AND NOT (accepted_tag IS NOT DISTINCT FROM variance_tag
             AND accepted_impact IS NOT DISTINCT FROM variance_impact)
  ) STORED;
