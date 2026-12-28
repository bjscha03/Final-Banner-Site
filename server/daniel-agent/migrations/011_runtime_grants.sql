-- 011: Runtime-role grants for objects installed outside the numbered
-- migrations' grant coverage (root-cause fix, Dec 25, 2026).
--
-- What broke: holiday-2026.sql was a one-time, opt-in install applied outside
-- MIGRATION_FILES and, unlike 009, it carried no grant block. Its tables,
-- views and functions are owned by the installing role, so the restricted
-- runtime role (daniel_production_runtime) had no privileges on them. The
-- worker reads daniel_sales.holiday_2026_control at the top of every cycle,
-- so every scheduled cycle from Dec 21, 2026 (the first cycle after the
-- holiday branch engaged) until this fix died with:
--   permission denied for table holiday_2026_control
-- Migration 010's tables shipped with the same gap; they are covered here in
-- the same migrate() pass that first applies them.
--
-- Pattern: exactly the role-conditional DO-block 009 established (grant only
-- to the known runtime roles, only when they already hold schema USAGE).
-- Every object grant is existence-guarded so the full migration sequence
-- stays runnable on fresh and test databases where these one-time objects
-- do not exist. The closing block adds default privileges for the schema
-- owner so a future one-time install cannot silently recreate this outage:
-- objects the owner creates in daniel_sales inherit the runtime grants the
-- original provisioning step established.
DO $$
DECLARE runtime_role text;
BEGIN
  FOR runtime_role IN SELECT rolname FROM pg_roles
    WHERE rolname IN ('daniel_production_runtime','daniel_preview_app')
      AND has_schema_privilege(rolname,'daniel_sales','USAGE')
  LOOP
    -- Holiday 2026 (holiday-2026.sql): the worker selects the control row
    -- directly; holiday_2026_open/close update it as the invoker; dispatch
    -- reads the roster directly and claims through claim_holiday_2026;
    -- the due view feeds candidate selection and the final send check.
    IF to_regclass('daniel_sales.holiday_2026_control') IS NOT NULL THEN
      EXECUTE format('GRANT SELECT,UPDATE ON daniel_sales.holiday_2026_control TO %I',runtime_role);
    END IF;
    IF to_regclass('daniel_sales.holiday_2026_roster') IS NOT NULL THEN
      EXECUTE format('GRANT SELECT ON daniel_sales.holiday_2026_roster TO %I',runtime_role);
    END IF;
    IF to_regclass('daniel_sales.holiday_2026_reviewed') IS NOT NULL THEN
      EXECUTE format('GRANT SELECT ON daniel_sales.holiday_2026_reviewed TO %I',runtime_role);
    END IF;
    IF to_regclass('daniel_sales.holiday_2026_gate') IS NOT NULL THEN
      EXECUTE format('GRANT SELECT ON daniel_sales.holiday_2026_gate TO %I',runtime_role);
    END IF;
    IF to_regclass('daniel_sales.holiday_2026_due') IS NOT NULL THEN
      EXECUTE format('GRANT SELECT ON daniel_sales.holiday_2026_due TO %I',runtime_role);
    END IF;
    IF to_regprocedure('daniel_sales.holiday_2026_open(text)') IS NOT NULL THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION daniel_sales.holiday_2026_open(text), daniel_sales.holiday_2026_close(text), daniel_sales.claim_holiday_2026(uuid,text) TO %I',runtime_role);
    END IF;
    -- Indiana Wave 2 roster (operator-installed, not in any migration file):
    -- today it is read only through the holiday_2026_gate view; the grant is
    -- defense-in-depth so no invoker-context query can ever trip on it.
    IF to_regclass('daniel_sales.wave2_roster') IS NOT NULL THEN
      EXECUTE format('GRANT SELECT ON daniel_sales.wave2_roster TO %I',runtime_role);
    END IF;
    -- Demand calendar (010, applied earlier in this same migrate pass):
    -- the dashboard reads demand_events; the opening feed writes records;
    -- the expansion log is append-only.
    IF to_regclass('daniel_sales.demand_events') IS NOT NULL THEN
      EXECUTE format('GRANT SELECT,INSERT,UPDATE ON daniel_sales.demand_events TO %I',runtime_role);
    END IF;
    IF to_regclass('daniel_sales.opening_records') IS NOT NULL THEN
      EXECUTE format('GRANT SELECT,INSERT,UPDATE ON daniel_sales.opening_records TO %I',runtime_role);
    END IF;
    IF to_regclass('daniel_sales.expansion_log') IS NOT NULL THEN
      EXECUTE format('GRANT SELECT,INSERT ON daniel_sales.expansion_log TO %I',runtime_role);
    END IF;
  END LOOP;
END $$;

-- Guardrail: objects the schema owner creates in daniel_sales from now on
-- carry the runtime grants automatically, mirroring the original
-- post-migration provisioning (SELECT/INSERT/UPDATE on tables, EXECUTE on
-- functions, USAGE/SELECT on sequences). DELETE is deliberately not
-- defaulted; a future table that needs it gets an explicit grant, and the
-- audit_events / knowledge carve-outs from provisioning are unaffected
-- because they are explicit REVOKEs on existing objects.
DO $$
DECLARE runtime_role text;
DECLARE owner_role text;
BEGIN
  SELECT tableowner INTO owner_role FROM pg_tables
    WHERE schemaname='daniel_sales' AND tablename='settings';
  IF owner_role IS NULL THEN RETURN; END IF;
  FOR runtime_role IN SELECT rolname FROM pg_roles
    WHERE rolname IN ('daniel_production_runtime','daniel_preview_app')
      AND has_schema_privilege(rolname,'daniel_sales','USAGE')
  LOOP
    EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA daniel_sales GRANT SELECT,INSERT,UPDATE ON TABLES TO %I',owner_role,runtime_role);
    EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA daniel_sales GRANT EXECUTE ON FUNCTIONS TO %I',owner_role,runtime_role);
    EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA daniel_sales GRANT USAGE,SELECT ON SEQUENCES TO %I',owner_role,runtime_role);
  END LOOP;
END $$;
