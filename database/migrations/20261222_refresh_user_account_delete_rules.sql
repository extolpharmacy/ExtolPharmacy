-- ExtolPharmacy: refresh account-deletion rules after later migrations add user references.
-- Keeps business/audit rows and clears only the link to the deleted login account.
-- Safe to run more than once.
BEGIN;

ALTER TABLE sales ADD COLUMN IF NOT EXISTS cashier_name TEXT;

UPDATE sales s
   SET cashier_name = u.full_name
  FROM users u
 WHERE s.cashier_id = u.id
   AND s.cashier_name IS NULL;

DO $$
DECLARE
  fk RECORD;
  local_column TEXT;
  referenced_column TEXT;
  column_is_not_null BOOLEAN;
BEGIN
  FOR fk IN
    SELECT c.conname, c.conrelid, c.confrelid, c.conkey, c.confkey,
           c.confdeltype,
           ns.nspname AS local_schema, rel.relname AS local_table,
           rns.nspname AS referenced_schema, rrel.relname AS referenced_table
      FROM pg_constraint c
      JOIN pg_class rel ON rel.oid = c.conrelid
      JOIN pg_namespace ns ON ns.oid = rel.relnamespace
      JOIN pg_class rrel ON rrel.oid = c.confrelid
      JOIN pg_namespace rns ON rns.oid = rrel.relnamespace
     WHERE c.contype = 'f'
       AND c.confrelid = 'public.users'::regclass
  LOOP
    IF array_length(fk.conkey, 1) <> 1 OR array_length(fk.confkey, 1) <> 1 THEN
      RAISE EXCEPTION 'Cannot safely convert composite foreign key % on %.%', fk.conname, fk.local_schema, fk.local_table;
    END IF;

    SELECT a.attname, a.attnotnull
      INTO local_column, column_is_not_null
      FROM pg_attribute a
     WHERE a.attrelid = fk.conrelid
       AND a.attnum = fk.conkey[1]
       AND NOT a.attisdropped;

    SELECT a.attname
      INTO referenced_column
      FROM pg_attribute a
     WHERE a.attrelid = fk.confrelid
       AND a.attnum = fk.confkey[1]
       AND NOT a.attisdropped;

    -- confdeltype 'n' means ON DELETE SET NULL.
    IF fk.confdeltype <> 'n' OR column_is_not_null THEN
      EXECUTE format('ALTER TABLE %I.%I ALTER COLUMN %I DROP NOT NULL',
                     fk.local_schema, fk.local_table, local_column);
      EXECUTE format('ALTER TABLE %I.%I DROP CONSTRAINT %I',
                     fk.local_schema, fk.local_table, fk.conname);
      EXECUTE format(
        'ALTER TABLE %I.%I ADD CONSTRAINT %I FOREIGN KEY (%I) REFERENCES %I.%I (%I) ON UPDATE CASCADE ON DELETE SET NULL',
        fk.local_schema, fk.local_table, fk.conname, local_column,
        fk.referenced_schema, fk.referenced_table, referenced_column
      );
    END IF;
  END LOOP;
END $$;

COMMIT;
