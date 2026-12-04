-- Checkout is the authority for Daniel's issued business offers. Daniel keeps
-- the returned record on its message; no code is sent before this commits.
CREATE TABLE IF NOT EXISTS outreach_business_codes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL UNIQUE,
  contact_id uuid NOT NULL,
  business_name text NOT NULL,
  code text NOT NULL UNIQUE REFERENCES discount_codes(code),
  issued_at timestamptz NOT NULL DEFAULT now(),
  redeemed_order_id uuid REFERENCES orders(id),
  redeemed_at timestamptz,
  status text NOT NULL DEFAULT 'issued' CHECK (status IN ('issued','redeemed','revoked'))
);

CREATE OR REPLACE FUNCTION issue_outreach_business_code(p_account uuid, p_contact uuid, p_business text)
RETURNS SETOF outreach_business_codes LANGUAGE plpgsql AS $$
DECLARE
  base text;
  candidate text;
  suffix integer := 1;
  offer outreach_business_codes%ROWTYPE;
BEGIN
  IF p_account IS NULL OR p_contact IS NULL OR nullif(btrim(p_business),'') IS NULL THEN
    RAISE EXCEPTION 'Business and contact references are required';
  END IF;
  base := regexp_replace(upper(p_business), '[^A-Z0-9]', '', 'g');
  IF base = '' THEN RAISE EXCEPTION 'Business name needs at least one letter A-Z or digit'; END IF;
  -- Serialize issuance (not checkout) so concurrent retries and name collisions
  -- always return one durable code per business, including across contacts.
  PERFORM pg_advisory_xact_lock(250412, 25);
  SELECT * INTO offer FROM outreach_business_codes WHERE account_id=p_account;
  IF FOUND THEN RETURN NEXT offer; RETURN; END IF;
  base := base || '25';
  LOOP
    candidate := base || CASE WHEN suffix=1 THEN '' ELSE suffix::text END;
    IF candidate NOT IN ('POSTCARD25','TRIXIE25','BIG25')
       AND NOT EXISTS (SELECT 1 FROM discount_codes WHERE upper(code)=candidate)
       AND NOT EXISTS (SELECT 1 FROM trade_show_promo_codes WHERE upper(code)=candidate) THEN
      BEGIN
        INSERT INTO discount_codes(code,discount_percentage,expires_at,single_use,max_total_uses,
          max_uses_per_customer,campaign,discount_scope)
        VALUES(candidate,25,'2099-12-31T23:59:59Z',true,1,1,'daniel-business-25-v1','order');
        EXIT;
      EXCEPTION WHEN unique_violation THEN
        -- Another coupon issuer may have used the same name concurrently.
      END;
    END IF;
    suffix := suffix+1;
  END LOOP;
  INSERT INTO outreach_business_codes(account_id,contact_id,business_name,code)
  VALUES(p_account,p_contact,btrim(p_business),candidate) RETURNING * INTO offer;
  RETURN NEXT offer;
END;
$$;
