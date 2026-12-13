-- 0163_utopia_doc_push_order_seq: one order for the pushes of a document across every lore-api process.
--
-- A document's edge set is written under its write lock, and the lock records the order key of the
-- push that writes it (specs/utopia-graph-mirror FR22.10): a push called earlier that reaches the
-- lock later writes no set over it. Pods that overlap during a rollout cannot compare their own
-- clocks and counters, so each push draws its key from this sequence at its start
-- (apps/lore-api/src/outbound/utopia/doc-push-order.ts). A sequence hands out each number once and
-- in order without locking a table.
--
-- Locking: CREATE SEQUENCE locks nothing that exists. Idempotent: IF NOT EXISTS, and a GRANT that is
-- already held changes nothing. The GRANT lets `lore`, the role lore-api connects as, draw from it
-- even where the migration ran as another role (README, "Adding a migration"). A push whose read
-- fails goes unordered (no key, never held back), so a missing grant stops no push; it shows as
-- lore_utopia_push_order_fallbacks_total and a `[utopia-push-order]` log line.
-- Rollback: drop it with a later migration once nothing draws from it.

CREATE SEQUENCE IF NOT EXISTS lore.utopia_doc_push_order;
GRANT USAGE, SELECT ON SEQUENCE lore.utopia_doc_push_order TO lore;
