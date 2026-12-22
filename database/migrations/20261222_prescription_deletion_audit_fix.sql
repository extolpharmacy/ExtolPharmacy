-- Preserve the identity of a prescription verifier when their login account is deleted.
BEGIN;

ALTER TABLE prescriptions
  ADD COLUMN IF NOT EXISTS verified_by_name TEXT;

UPDATE prescriptions p
   SET verified_by_name = u.full_name
  FROM users u
 WHERE p.verified_by = u.id
   AND p.verified_by_name IS NULL;

ALTER TABLE prescriptions
  DROP CONSTRAINT IF EXISTS prescriptions_check;

ALTER TABLE prescriptions
  ADD CONSTRAINT prescriptions_check
  CHECK (
    status = 'pending'
    OR verified_by IS NOT NULL
    OR verified_by_name IS NOT NULL
  );

-- Capture the staff name before FK ON DELETE SET NULL clears the user reference.
CREATE OR REPLACE FUNCTION preserve_user_audit_names_before_delete()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  UPDATE prescriptions
     SET verified_by_name = COALESCE(verified_by_name, OLD.full_name)
   WHERE verified_by = OLD.id;

  UPDATE sales
     SET cashier_name = COALESCE(cashier_name, OLD.full_name)
   WHERE cashier_id = OLD.id;

  RETURN OLD;
END;
$$;

DROP TRIGGER IF EXISTS trg_preserve_user_audit_names_before_delete ON users;
CREATE TRIGGER trg_preserve_user_audit_names_before_delete
BEFORE DELETE ON users
FOR EACH ROW
EXECUTE FUNCTION preserve_user_audit_names_before_delete();

COMMIT;
