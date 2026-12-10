-- Prepara una base Postgres vacía (creada con `prisma db push`) para correr las pruebas E2E.
-- Solo crea el tenant por defecto. NO se ponen DEFAULT en tenant_id (igual que Supabase tras la
-- migración 020): el seed y el backend deben inyectarlo siempre, incluidas las escrituras anidadas.
\set tenant '00000000-0000-4000-a000-000000000001'

INSERT INTO tenants (id, name, slug, updated_at)
VALUES (:'tenant', 'Visión 20/20 HD', 'vision-2020-hd', now())
ON CONFLICT (id) DO NOTHING;
