-- 041 limits discount_scope to two older values. 051 issues banner_lines.
-- Keep the existing scopes and only allow the new one on school season codes.
-- The null-safe comparison prevents a NULL campaign passing the CHECK.
ALTER TABLE public.discount_codes
  DROP CONSTRAINT IF EXISTS discount_codes_discount_scope_check,
  ADD CONSTRAINT discount_codes_discount_scope_check CHECK (
    discount_scope IN ('order', 'recovery_qualifying_banner_lines')
    OR (
      discount_scope = 'banner_lines'
      AND campaign IS NOT DISTINCT FROM 'daniel-schools-25-2027'
    )
  );
