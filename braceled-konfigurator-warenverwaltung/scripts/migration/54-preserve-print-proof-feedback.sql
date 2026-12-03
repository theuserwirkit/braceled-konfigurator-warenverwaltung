CREATE INDEX IF NOT EXISTS idx_quote_print_proofs_quote_created
  ON quote_print_proofs (quote_id, created_at, id);

INSERT INTO quote_print_proof_feedback (proof_id, request_id, action, message, created_at)
SELECT p.id, md5('legacy-proof-feedback:' || p.id::text)::uuid,
  'comment', p.customer_comment, COALESCE(p.commented_at, p.created_at)
FROM quote_print_proofs p
WHERE NULLIF(BTRIM(p.customer_comment), '') IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM quote_print_proof_feedback f
    WHERE f.proof_id = p.id AND f.message = p.customer_comment
  )
ON CONFLICT (proof_id, request_id) DO NOTHING;
