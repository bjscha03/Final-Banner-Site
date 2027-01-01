import fs from 'node:fs/promises';
// Only isolated PGlite fixtures call this; production uses the existing tables.
export async function installPromoFixture(db) {
  await db.exec(`
    CREATE TABLE orders(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),status text DEFAULT 'pending',
      email text,user_id uuid,checkout_idempotency_key text,abandoned_cart_id uuid,is_test_order boolean DEFAULT false,
      discount_code text,applied_discount_type text,applied_discount_cents integer,
      payment_reconciliation_status text,updated_at timestamptz DEFAULT now());
    CREATE TABLE abandoned_carts(id uuid PRIMARY KEY,recovery_status text);
    CREATE TABLE trade_show_promo_codes(code text,trade_show_slug text,discount_percentage integer,is_active boolean);
    CREATE TABLE discount_codes(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),code text UNIQUE NOT NULL,
      discount_percentage integer NOT NULL,discount_amount_cents integer,cart_id uuid,order_id uuid,
      single_use boolean DEFAULT true,used boolean DEFAULT false,used_at timestamptz,used_by_user_id uuid,
      expires_at timestamptz NOT NULL,created_at timestamptz DEFAULT now(),updated_at timestamptz DEFAULT now(),
      used_by_email text[] DEFAULT ARRAY[]::text[],max_uses_per_customer integer DEFAULT 1,max_total_uses integer,
      email text,campaign text,discount_scope text DEFAULT 'order',eligible_cart_item_ids jsonb,
      max_discount_amount_cents integer,activated_at timestamptz,
      CONSTRAINT discount_codes_discount_scope_check CHECK (discount_scope IN ('order', 'recovery_qualifying_banner_lines')));
  `);
  await db.exec(await fs.readFile(new URL('../../../migrations/049_outreach_business_codes.sql',import.meta.url),'utf8'));
  const schoolSchema=await fs.readFile(new URL('../../../migrations/051_school_season_codes.sql',import.meta.url),'utf8');
  await db.exec(schoolSchema.replace(/\bnow\s*\(\s*\)/gi,'daniel_test.clock_now()'));
  await db.exec(await fs.readFile(new URL('../../../migrations/052_school_discount_scope.sql',import.meta.url),'utf8'));
}
