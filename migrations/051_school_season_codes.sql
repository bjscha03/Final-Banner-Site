-- School-specific reuse. Existing non-school codes retain their single-use terms.
ALTER TABLE outreach_business_codes ADD COLUMN IF NOT EXISTS offer_type text NOT NULL DEFAULT 'business';
ALTER TABLE outreach_business_codes ADD COLUMN IF NOT EXISTS expires_at timestamptz;
CREATE TABLE IF NOT EXISTS outreach_school_redemptions (
  order_id uuid PRIMARY KEY REFERENCES orders(id),
  code text NOT NULL REFERENCES outreach_business_codes(code),
  redeemed_at timestamptz NOT NULL DEFAULT now()
);
CREATE OR REPLACE FUNCTION issue_outreach_school_code(p_account uuid,p_contact uuid,p_school text)
RETURNS SETOF outreach_business_codes LANGUAGE plpgsql AS $$
DECLARE offer outreach_business_codes%ROWTYPE;
BEGIN
  IF now()>='2027-07-01T04:00:00Z'::timestamptz THEN RAISE EXCEPTION 'School season has ended'; END IF;
  -- Caller verifies Education + schools-2027 in Daniel's separate database.
  SELECT * INTO offer FROM issue_outreach_business_code(p_account,p_contact,p_school);
  IF offer.status='revoked' THEN RETURN NEXT offer; RETURN; END IF;
  UPDATE discount_codes SET campaign='daniel-schools-25-2027',discount_percentage=25,
    discount_scope='banner_lines',single_use=false,max_total_uses=NULL,max_uses_per_customer=NULL,
    expires_at='2027-07-01T04:00:00Z',used=false,order_id=NULL,used_by_user_id=NULL,
    updated_at=now()
  WHERE code=offer.code AND campaign IN ('daniel-business-25-v1','daniel-schools-25-2027');
  IF NOT FOUND THEN RAISE EXCEPTION 'School coupon policy conflict'; END IF;
  UPDATE outreach_business_codes SET offer_type='school',expires_at='2027-07-01T04:00:00Z',status='issued'
  WHERE id=offer.id RETURNING * INTO offer;
  RETURN NEXT offer;
END $$;
