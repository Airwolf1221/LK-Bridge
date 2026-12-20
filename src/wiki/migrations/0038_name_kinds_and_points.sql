-- Classification is explicit and independent of role and spelling. Leave every old name unset.
ALTER TABLE facts ADD COLUMN name_kind TEXT
  CHECK (name_kind IS NULL OR (property = 'name' AND name_kind IN ('personal','regnal','title','assumed')));

-- A narrowing can change just the words. Keep the revision even when no point_items changed.
ALTER TABLE points ADD COLUMN narrowed_rev INTEGER REFERENCES revisions(id);
WITH narrowed AS (
  SELECT json_extract(op.value,'$.point') AS uid, MAX(r.id) AS rev
  FROM revisions r, json_each(r.ops) op
  WHERE r.state IN ('applied','verified') AND r.ops LIKE '%narrow_point%'
    AND json_extract(op.value,'$.op') = 'narrow_point'
    AND NOT EXISTS (SELECT 1 FROM revisions u WHERE u.reverts = r.id AND u.state IN ('applied','verified'))
    AND NOT EXISTS (SELECT 1 FROM revert_targets t JOIN revisions u ON u.id = t.revision_id
                    WHERE t.target_id = r.id AND u.state IN ('applied','verified'))
  GROUP BY uid
)
UPDATE points SET narrowed_rev = n.rev FROM narrowed n WHERE points.uid = n.uid;

-- Withdrawal is recorded by deletion and by Revert of a recording. Index the existing
-- journal so historical points and a later Revert of a Revert use the actual acting revision.
CREATE INDEX point_withdrawals ON side_effects(json_extract(do_stmt,'$.params[0]'),revision_id DESC)
  WHERE json_extract(do_stmt,'$.sql') = 'UPDATE points SET state = ''withdrawn'' WHERE id = ?';
