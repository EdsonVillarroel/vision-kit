import { randomBytes } from 'crypto';

/**
 * Identificador legible y único por tenant (VTA-, APT-, EXM-, SIN-ID-).
 * Solo con Date.now() dos altas en el mismo milisegundo chocaban con el @@unique del modelo
 * y la segunda fallaba con 409. El sufijo aleatorio (65 536 combinaciones por ms) lo evita.
 */
export const uniqueNumber = (prefix: string) =>
  `${prefix}-${Date.now()}-${randomBytes(2).toString('hex').toUpperCase()}`;
