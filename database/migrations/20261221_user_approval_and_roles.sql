-- ExtolPharmacy Stage 6: staff approval and role-based access.
-- Existing accounts remain approved. The named owner account becomes the first administrator.
BEGIN;

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'approved',
  ADD COLUMN IF NOT EXISTS approved_by UUID REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS approved_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();

ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
ALTER TABLE users
  ADD CONSTRAINT users_role_check
  CHECK (role IN ('administrator', 'pharmacist', 'technologist', 'cashier', 'accountant'));

ALTER TABLE users DROP CONSTRAINT IF EXISTS users_status_check;
ALTER TABLE users
  ADD CONSTRAINT users_status_check
  CHECK (status IN ('pending', 'approved', 'rejected', 'suspended'));

-- Preserve access for all accounts that existed before this migration.
UPDATE users
   SET status = 'approved',
       approved_at = COALESCE(approved_at, created_at)
 WHERE status IS NULL OR status = 'approved';

DO $$
DECLARE
  matching_accounts INTEGER;
BEGIN
  SELECT COUNT(*) INTO matching_accounts
    FROM users
   WHERE lower(email) = lower('extolpharmacy@gmail.com');

  IF matching_accounts <> 1 THEN
    RAISE EXCEPTION
      'Administrator setup stopped: expected exactly one existing account for extolpharmacy@gmail.com, found %.',
      matching_accounts;
  END IF;

  UPDATE users
     SET role = 'administrator',
         status = 'approved',
         approved_at = COALESCE(approved_at, now()),
         updated_at = now()
   WHERE lower(email) = lower('extolpharmacy@gmail.com');
END $$;

CREATE INDEX IF NOT EXISTS idx_users_status_created ON users(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_users_role_status ON users(role, status);

COMMIT;
