-- ============================================================================
-- 020 — tenant_id sin DEFAULT + reparación de filas hijas mal asignadas
-- ============================================================================
-- Contexto: la migración 013 puso DEFAULT '00000000-0000-4000-a000-000000000001' (tenant de
-- Visión 20/20) en tenant_id "por conveniencia para seed/dev". Las filas creadas por escrituras
-- ANIDADAS de Prisma (sale_items y payments dentro de sales.create) no pasaban por el extension
-- de TenantPrismaService y tomaban ese DEFAULT aunque la venta fuera de otra óptica.
-- El backend ya inyecta tenant_id también en escrituras anidadas (tenant-nested-writes.ts).
--
-- 1) Repara las filas hijas: heredan el tenant_id de su venta.
-- 2) Elimina todos los DEFAULT de tenant_id: una fila sin tenant explícito falla con NOT NULL
--    en lugar de quedar asignada en silencio a otro tenant.
--
-- Idempotente: se puede correr más de una vez.
-- ============================================================================

BEGIN;

UPDATE sale_items si
SET tenant_id = s.tenant_id
FROM sales s
WHERE si.sale_id = s.id AND si.tenant_id IS DISTINCT FROM s.tenant_id;

UPDATE payments p
SET tenant_id = s.tenant_id
FROM sales s
WHERE p.sale_id = s.id AND p.tenant_id IS DISTINCT FROM s.tenant_id;

DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT table_name FROM information_schema.columns
           WHERE column_name = 'tenant_id' AND table_schema = 'public' AND column_default IS NOT NULL
  LOOP
    EXECUTE format('ALTER TABLE %I ALTER COLUMN tenant_id DROP DEFAULT', r.table_name);
  END LOOP;
END $$;

COMMIT;
