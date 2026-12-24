-- A paid reading is kept on the upload until its drafts are stored, so a save
-- that fails is retried without paying again (#320, #299).
ALTER TABLE upload
  ADD COLUMN IF NOT EXISTS claimed_at timestamptz,
  ADD COLUMN IF NOT EXISTS answer jsonb;
