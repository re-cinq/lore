-- 0158_api_tokens_handed_to_person: a repository's CI token is revoked only after a newer one has been used (#4342).
--
-- `handed_to_person` is true for a CI token lore-api minted at a person's direct request and handed
-- to that person. False, the default, means that a repository's Actions secret may hold the token:
-- a mint a person asks for does not revoke it, and when it authenticates a request lore-api revokes
-- the repository's CI tokens minted before it that are a day old and a day idle
-- (apps/lore-api/src/transport/http/ci-token-superseded.ts).
--
-- False is the safe value, and it is what every row gets that does not say otherwise: every token
-- that exists when the column is added, and every token a lore-api of an earlier release writes
-- afterwards (during the rollout, or after a rollback), since its INSERT leaves the column out. So
-- there is no backfill, and no token a secret may hold is ever left unprotected by the order in
-- which lore-api and the schema are replaced. Only a lore-api of this release writes true.
--
-- Locking: adding the column takes the table's ACCESS EXCLUSIVE lock, which holds every read and
-- write of the table, so every request that authenticates with a stored token. The default is a
-- constant, so the table is not rewritten and nothing else runs in this file: the lock is held for
-- the catalog change alone and released when the file's transaction ends. The index this change
-- needs is built by the next file, 0159, in a transaction of its own, so this lock is not held
-- through a build. The catalog is read first, so a database that already has the column takes no
-- lock on the table at all (ADD COLUMN IF NOT EXISTS would lock it before it looks). `lock_timeout`
-- makes the migration fail, and the deploy with it, when it cannot get the lock within 10 seconds
-- (a long transaction on the table is in its way), instead of queueing every request behind it;
-- deploy again once that transaction has ended.
--
-- Idempotent: a second run finds the column and does nothing. `lore` owns the table.
-- Rollback: an older lore-api ignores the column; take it back only with a later migration.

SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '2min';

DO $$
DECLARE
  has_column BOOLEAN;
BEGIN
  SELECT EXISTS (
    SELECT 1
      FROM pg_catalog.pg_attribute a
      JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'pipeline' AND c.relname = 'api_tokens'
       AND a.attname = 'handed_to_person' AND NOT a.attisdropped
  ) INTO has_column;

  IF NOT has_column THEN
    ALTER TABLE pipeline.api_tokens ADD COLUMN handed_to_person BOOLEAN NOT NULL DEFAULT false;
  END IF;
END
$$;
