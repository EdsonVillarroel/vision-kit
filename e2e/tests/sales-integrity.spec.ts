import { expect, test, type APIRequestContext } from '@playwright/test';
import { API_URL } from '../playwright.config';
import { apiGet, apiToken, USERS } from './helpers';

interface Product { id: string; sku: string; stock: number }
interface Sale { id: string; saleNumber: string; items: unknown[]; payments: { amount: string }[] }

const auth = (token: string) => ({ authorization: `Bearer ${token}` });

async function newSale(request: APIRequestContext, token: string, productId: string, patientId: string) {
  return request.post(`${API_URL}/sales`, {
    headers: auth(token),
    data: {
      patientId,
      date: '2026-12-01',
      tax: 0.13,
      paymentMethod: 'cash',
      items: [{ productId, quantity: 1, unitPrice: 100 }],
      // Pago anidado: también debe recibir el tenant_id correcto (ya no hay DEFAULT en la base)
      payments: [{ method: 'cash', amount: 113 }],
    },
  });
}

test.describe.serial('integridad de ventas (transacciones)', () => {
  let token: string;
  let frame: Product;
  let patientId: string;

  test.beforeAll(async ({ request }) => {
    token = (await apiToken(request, USERS.admin)).token!;
    frame = (await apiGet<Product[]>(request, token, '/inventory')).find((p) => p.sku === 'ARZ-OAK-001')!;
    patientId = (await apiGet<{ id: string }[]>(request, token, '/patients'))[0].id;
  });

  test('5 ventas simultáneas del mismo producto descuentan exactamente 5 del stock', async ({ request }) => {
    const before = frame.stock;
    const responses = await Promise.all(Array.from({ length: 5 }, () => newSale(request, token, frame.id, patientId)));
    for (const r of responses) expect(r.status(), await r.text()).toBe(201);

    const sale = (await responses[0].json()) as Sale;
    expect(sale.items).toHaveLength(1);
    expect(Number(sale.payments[0].amount)).toBe(113);

    const after = (await apiGet<Product[]>(request, token, '/inventory')).find((p) => p.id === frame.id)!;
    expect(after.stock).toBe(Math.max(0, before - 5));
  });

  test('cancelar la misma venta dos veces a la vez repone el stock una sola vez', async ({ request }) => {
    const sale = (await (await newSale(request, token, frame.id, patientId)).json()) as Sale;
    const mid = (await apiGet<Product[]>(request, token, '/inventory')).find((p) => p.id === frame.id)!.stock;

    const cancel = () =>
      request.patch(`${API_URL}/sales/${sale.id}/status`, {
        headers: auth(token),
        data: { status: 'cancelled', reason: 'prueba E2E' },
      });
    const statuses = (await Promise.all([cancel(), cancel()])).map((r) => r.status()).sort();
    // Una gana (200). La otra: 409 si chocó en la transacción, o 200 sin reponer si llegó después.
    expect(statuses[0]).toBe(200);
    expect([200, 409]).toContain(statuses[1]);

    const after = (await apiGet<Product[]>(request, token, '/inventory')).find((p) => p.id === frame.id)!.stock;
    expect(after).toBe(mid + 1);
  });
});
