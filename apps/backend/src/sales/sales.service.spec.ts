import { ConflictException, NotFoundException } from '@nestjs/common';
import { SalesService } from './sales.service';

type ProductRow = { id: string; name: string; sku: string; category: string; stock: number; minStock: number };

describe('SalesService', () => {
  const build = (opts: { saleStatus?: string; cancelCount?: number } = {}) => {
    const stock: Record<string, ProductRow> = {
      frame: { id: 'frame', name: 'Montura', sku: 'MON-1', category: 'frames', stock: 5, minStock: 1 },
      lens: { id: 'lens', name: 'MR8', sku: 'LEN-1', category: 'lens_options', stock: 0, minStock: 0 },
    };

    const client: any = {
      product: {
        findFirst: jest.fn(async ({ where }) => (stock[where.id] ? { ...stock[where.id] } : null)),
        findMany: jest.fn(async ({ where }) => where.id.in.map((id: string) => ({ ...stock[id] }))),
        // Simula el UPDATE atómico: aplica increment/decrement o el valor absoluto
        update: jest.fn(async ({ where, data }) => {
          const p = stock[where.id];
          if (typeof data.stock === 'object') p.stock += data.stock.increment ?? -data.stock.decrement;
          else if (typeof data.stock === 'number') p.stock = data.stock;
          return { ...p };
        }),
      },
      stockMovement: { create: jest.fn() },
      patient: { update: jest.fn() },
      sale: {
        create: jest.fn(async ({ data }) => ({ id: 'sale', saleNumber: data.saleNumber })),
        update: jest.fn(),
        updateMany: jest.fn(async () => ({ count: opts.cancelCount ?? 1 })),
        findFirst: jest.fn(async () => ({
          id: 'sale',
          status: opts.saleStatus ?? 'completed',
          patientId: 'p',
          total: 400,
          saleNumber: 'VTA-1',
          items: [
            { productId: 'frame', quantity: 1 },
            { productId: 'lens', quantity: 1 },
          ],
        })),
      },
    };
    // La transacción ejecuta el callback con el mismo cliente (los tests verifican la lógica, no Postgres)
    client.$transaction = jest.fn(async (fn: (tx: unknown) => unknown) => fn(client));

    return { client, stock, service: new SalesService({ client } as never) };
  };

  const baseDto = { patientId: 'p', date: '2026-10-31', tax: 0, paymentMethod: 'cash' };

  it('todo ocurre dentro de una transacción', async () => {
    const { client, service } = build();
    await service.create({ ...baseDto, items: [{ productId: 'frame', quantity: 1, unitPrice: 100 }] } as never, 'seller');
    expect(client.$transaction).toHaveBeenCalledTimes(1);
  });

  it('cobra el lente en la venta pero solo descuenta stock de la montura', async () => {
    const { client, stock, service } = build();

    await service.create(
      {
        ...baseDto,
        items: [
          { productId: 'frame', quantity: 1, unitPrice: 100 },
          { productId: 'lens', quantity: 1, unitPrice: 300 },
        ],
      } as never,
      'seller',
    );

    const { data } = client.sale.create.mock.calls[0][0];
    expect(data.total).toBe(400);
    expect(data.items.create).toHaveLength(2);
    expect(stock.frame.stock).toBe(4);
    expect(stock.lens.stock).toBe(0);
    expect(client.product.update.mock.calls.every(([a]: any) => a.where.id === 'frame')).toBe(true);
    expect(client.stockMovement.create).toHaveBeenCalledTimes(1);
  });

  it('descuenta con decrement atómico y suma líneas repetidas del mismo producto', async () => {
    const { client, stock, service } = build();

    await service.create(
      {
        ...baseDto,
        items: [
          { productId: 'frame', quantity: 1, unitPrice: 100 },
          { productId: 'frame', quantity: 2, unitPrice: 100 },
        ],
      } as never,
      'seller',
    );

    expect(client.product.update.mock.calls[0][0].data.stock).toEqual({ increment: -3 });
    expect(stock.frame.stock).toBe(2);
    const movement = client.stockMovement.create.mock.calls[0][0].data;
    expect(movement).toMatchObject({ type: 'out', quantity: 3, previousStock: 5, newStock: 2 });
  });

  it('el stock nunca queda negativo', async () => {
    const { stock, service } = build();
    await service.create({ ...baseDto, items: [{ productId: 'frame', quantity: 9, unitPrice: 100 }] } as never, 'seller');
    expect(stock.frame.stock).toBe(0);
  });

  it('producto inexistente → 404 y no crea la venta', async () => {
    const { client, service } = build();
    await expect(
      service.create({ ...baseDto, items: [{ productId: 'nope', quantity: 1, unitPrice: 1 }] } as never, 'seller'),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(client.sale.create).not.toHaveBeenCalled();
  });

  it('calcula el total con descuento por línea, descuento global e IVA', async () => {
    const { client, service } = build();

    await service.create(
      {
        ...baseDto,
        tax: 0.13,
        discount: 10,
        items: [
          { productId: 'frame', quantity: 1, unitPrice: 100, discount: 50 },
          { productId: 'lens', quantity: 1, unitPrice: 300 },
        ],
      } as never,
      'seller',
    );

    // 400 - 50 (línea) - 40 (global 10% del subtotal) = 310; IVA 13% = 40.30
    const { data } = client.sale.create.mock.calls[0][0];
    expect(data.subtotal).toBe(400);
    expect(data.tax).toBeCloseTo(40.3);
    expect(data.total).toBeCloseTo(350.3);
  });

  it('al cancelar solo repone el stock de la montura', async () => {
    const { client, stock, service } = build();

    await service.updateStatus('sale', 'cancelled', 'seller');

    expect(client.sale.updateMany.mock.calls[0][0].where).toEqual({ id: 'sale', status: { in: ['pending', 'completed'] } });
    expect(stock.frame.stock).toBe(6);
    expect(stock.lens.stock).toBe(0);
    expect(client.patient.update).toHaveBeenCalledTimes(1);
  });

  it('cancelación concurrente: si otra petición ya cambió el estado → 409 y no repone stock', async () => {
    const { client, stock, service } = build({ cancelCount: 0 });

    await expect(service.updateStatus('sale', 'cancelled', 'seller')).rejects.toBeInstanceOf(ConflictException);
    expect(stock.frame.stock).toBe(5);
    expect(client.patient.update).not.toHaveBeenCalled();
  });

  it('cancelar una venta ya cancelada no vuelve a reponer stock', async () => {
    const { client, stock, service } = build({ saleStatus: 'cancelled' });

    await service.updateStatus('sale', 'cancelled', 'seller');

    expect(client.sale.updateMany).not.toHaveBeenCalled();
    expect(client.sale.update).toHaveBeenCalledTimes(1);
    expect(stock.frame.stock).toBe(5);
  });
});
