-- Remove the technologist role from ExtolPharmacy.
-- Existing technologist accounts are retained and converted to pharmacist.
BEGIN;

UPDATE users
   SET role = 'pharmacist',
       updated_at = now()
 WHERE role = 'technologist';

ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
ALTER TABLE users
  ADD CONSTRAINT users_role_check
  CHECK (role IN ('administrator', 'pharmacist', 'cashier', 'accountant'));

COMMIT;
