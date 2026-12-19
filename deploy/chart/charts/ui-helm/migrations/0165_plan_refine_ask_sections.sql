-- 0165_plan_refine_ask_sections: a Refine ask names a LIST of sections, so
-- "Refine all" can refine every section with settled input in one run.
-- `sections` holds [{slot, title, baseHash, inputs, uses}]. The old
-- slot/title/base_hash columns stay and carry the FIRST section, so pods of
-- the previous version keep reading the ask during a rollout; they are
-- nullable now because a new row need not name one.

ALTER TABLE lore.plan_refine_asks ADD COLUMN IF NOT EXISTS sections jsonb;

UPDATE lore.plan_refine_asks
   SET sections = jsonb_build_array(
         jsonb_build_object(
           'slot', slot,
           'title', title,
           'baseHash', base_hash,
           'inputs', inputs,
           'uses', uses))
 WHERE sections IS NULL AND slot IS NOT NULL;

ALTER TABLE lore.plan_refine_asks ALTER COLUMN slot DROP NOT NULL;
ALTER TABLE lore.plan_refine_asks ALTER COLUMN title DROP NOT NULL;
ALTER TABLE lore.plan_refine_asks ALTER COLUMN base_hash DROP NOT NULL;
