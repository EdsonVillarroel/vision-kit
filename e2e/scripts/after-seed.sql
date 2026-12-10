-- Suscripción activa al plan más completo (sin cuotas que interfieran) + un super_admin de prueba
\set tenant '00000000-0000-4000-a000-000000000001'

INSERT INTO subscriptions (id, tenant_id, plan_id, status, updated_at)
SELECT gen_random_uuid(), :'tenant', id, 'active', now()
FROM subscription_plans ORDER BY price DESC LIMIT 1;

UPDATE profiles SET role = 'super_admin' WHERE email = 'gerente@visionkit.com';

-- Red de seguridad: ninguna columna tenant_id debe tener DEFAULT (si no, una fila sin tenant
-- explícito quedaría asignada en silencio a otro tenant). Falla la preparación si aparece alguno.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns
             WHERE column_name = 'tenant_id' AND table_schema = 'public' AND column_default IS NOT NULL) THEN
    RAISE EXCEPTION 'Hay columnas tenant_id con DEFAULT: deben eliminarse (ver migración 020)';
  END IF;
END $$;
