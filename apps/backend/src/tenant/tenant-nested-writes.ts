import { Prisma } from '@prisma/client';
import { TENANT_SCOPED_MODELS } from './tenant.constants';

/**
 * Inyección de tenantId en escrituras ANIDADAS.
 *
 * El query extension de TenantPrismaService solo intercepta la operación de primer nivel
 * (p. ej. `sale.create`). Las filas creadas por escrituras anidadas (`items: { create: [...] }`)
 * no pasan por el extension: sin esto, Postgres les asigna el DEFAULT de `tenant_id` (el tenant
 * de Visión 20/20, migración 013) aunque la venta sea de otra óptica → fuga entre tenants.
 *
 * Se recorre el árbol de `data` usando el DMMF de Prisma para saber a qué modelo apunta cada
 * relación, y se agrega `tenantId` a cada payload de creación de un modelo scoped que tenga esa
 * columna. Los payloads de update NO reciben tenantId (no se reasigna el dueño de una fila),
 * solo se recorren para alcanzar creaciones anidadas dentro de ellos.
 */

type Data = Record<string, unknown>;

const MODELS = new Map(Prisma.dmmf.datamodel.models.map((m) => [m.name, m]));

const hasTenantColumn = (model: string) =>
  TENANT_SCOPED_MODELS.has(model) && !!MODELS.get(model)?.fields.some((f) => f.name === 'tenantId');

const isObject = (v: unknown): v is Data => typeof v === 'object' && v !== null && !Array.isArray(v);

const mapOneOrMany = (value: unknown, fn: (v: unknown) => unknown): unknown =>
  Array.isArray(value) ? value.map(fn) : fn(value);

/** Recorre las relaciones de `data` (de `model`) y procesa sus escrituras anidadas. */
function walkRelations(model: string, data: Data, tenantId: string): Data {
  const meta = MODELS.get(model);
  if (!meta) return data;

  let out = data;
  for (const field of meta.fields) {
    if (field.kind !== 'object') continue;
    const ops = data[field.name];
    if (!isObject(ops)) continue;
    if (out === data) out = { ...data };
    out[field.name] = nestedOps(field.type, ops, tenantId);
  }
  return out;
}

/** Payload de creación: agrega tenantId (si el modelo lo tiene) y sigue bajando. */
export function forCreate(model: string, data: unknown, tenantId: string): unknown {
  if (!isObject(data)) return data;
  const withTenant =
    hasTenantColumn(model) && data.tenantId === undefined && data.tenant === undefined
      ? { ...data, tenantId }
      : data;
  return walkRelations(model, withTenant, tenantId);
}

/** Payload de actualización: no toca el tenantId propio, solo las creaciones anidadas. */
export function forUpdate(model: string, data: unknown, tenantId: string): unknown {
  return isObject(data) ? walkRelations(model, data, tenantId) : data;
}

function nestedOps(model: string, ops: Data, tenantId: string): Data {
  const out: Data = { ...ops };

  if (out.create !== undefined) {
    out.create = mapOneOrMany(out.create, (d) => forCreate(model, d, tenantId));
  }
  if (isObject(out.createMany) && out.createMany.data !== undefined) {
    out.createMany = {
      ...out.createMany,
      data: mapOneOrMany(out.createMany.data, (d) => forCreate(model, d, tenantId)),
    };
  }
  if (out.connectOrCreate !== undefined) {
    out.connectOrCreate = mapOneOrMany(out.connectOrCreate, (c) =>
      isObject(c) ? { ...c, create: forCreate(model, c.create, tenantId) } : c,
    );
  }
  if (out.upsert !== undefined) {
    out.upsert = mapOneOrMany(out.upsert, (u) =>
      isObject(u)
        ? { ...u, create: forCreate(model, u.create, tenantId), update: forUpdate(model, u.update, tenantId) }
        : u,
    );
  }
  if (out.update !== undefined) {
    // to-one: { update: data } · to-many: { update: [{ where, data }] }
    out.update = mapOneOrMany(out.update, (u) =>
      isObject(u) && 'where' in u && 'data' in u
        ? { ...u, data: forUpdate(model, u.data, tenantId) }
        : forUpdate(model, u, tenantId),
    );
  }
  return out;
}
