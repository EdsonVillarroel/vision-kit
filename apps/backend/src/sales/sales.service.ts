import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { uniqueNumber } from '../common/unique-number';
import { Prisma, Product, SaleStatus } from '@prisma/client';
import { TenantPrismaService } from '../tenant/tenant-prisma.service';
import { CreateSaleDto } from './dto/create-sale.dto';
import { SalesMetricsQueryDto } from './dto/sales-metrics-query.dto';
import { LENS_OPTIONS_CATEGORY } from '../inventory/inventory.constants';

const SALE_INCLUDE = {
  patient: { select: { id: true, firstName: true, lastName: true } },
  soldBy: { select: { id: true, name: true } },
  items: true,
  payments: true,
};

// Las ventas tocan varias tablas; margen amplio para la latencia al pooler de Supabase
const TX_OPTIONS = { maxWait: 10_000, timeout: 20_000 };

const stockStatus = (stock: number, minStock: number) =>
  stock === 0 ? 'out_of_stock' : stock <= minStock ? 'low_stock' : 'in_stock';

@Injectable()
export class SalesService {
  constructor(private tenantPrisma: TenantPrismaService) {}

  private generateNumber() {
    return uniqueNumber('VTA');
  }

  async findAll(status?: SaleStatus, patientId?: string, from?: string, to?: string) {
    return this.tenantPrisma.client.sale.findMany({
      where: {
        status,
        patientId,
        date: {
          gte: from ? new Date(from) : undefined,
          lte: to ? new Date(to) : undefined,
        },
      },
      include: SALE_INCLUDE,
      orderBy: { date: 'desc' },
    });
  }

  async findOne(id: string) {
    const sale = await this.tenantPrisma.client.sale.findFirst({
      where: { id },
      include: SALE_INCLUDE,
    });
    if (!sale) throw new NotFoundException(`Venta ${id} no encontrada`);
    return sale;
  }

  /**
   * Crea la venta, descuenta stock y actualiza al paciente en UNA transacción:
   * si algo falla no queda una venta sin descuento de stock (ni al revés).
   * El stock se descuenta con `decrement` (UPDATE atómico que bloquea la fila hasta el commit):
   * dos ventas simultáneas del mismo producto ya no se pisan.
   */
  async create(dto: CreateSaleDto, soldById: string) {
    return this.tenantPrisma.client.$transaction(async (tx) => {
      const products: Product[] = [];
      for (const item of dto.items) {
        const product = await tx.product.findFirst({ where: { id: item.productId } });
        if (!product) throw new NotFoundException(`Producto ${item.productId} no encontrado`);
        products.push(product);
      }

      const saleItems = dto.items.map((item, i) => {
        const product = products[i];
        const subtotal = item.unitPrice * item.quantity;
        const discountAmt = subtotal * ((item.discount ?? 0) / 100);
        return {
          productId: item.productId,
          productName: product.name,
          productSku: product.sku,
          quantity: item.quantity,
          unitPrice: item.unitPrice,
          discount: item.discount ?? 0,
          subtotal,
          total: subtotal - discountAmt,
        };
      });

      const subtotal = saleItems.reduce((s, i) => s + i.subtotal, 0);
      const itemsTotal = saleItems.reduce((s, i) => s + i.total, 0);
      const discountAmt = subtotal * ((dto.discount ?? 0) / 100);
      const taxableBase = itemsTotal - discountAmt;
      const total = taxableBase + taxableBase * dto.tax;

      const sale = await tx.sale.create({
        data: {
          saleNumber: this.generateNumber(),
          patientId: dto.patientId,
          soldById,
          medicalRecordId: dto.medicalRecordId,
          date: new Date(dto.date),
          subtotal,
          discount: dto.discount ?? 0,
          tax: taxableBase * dto.tax,
          total,
          paymentMethod: dto.paymentMethod,
          prescriptionRequired: dto.prescriptionRequired ?? false,
          notes: dto.notes,
          warrantyExpiryDate: dto.warrantyExpiryDate ? new Date(dto.warrantyExpiryDate) : null,
          warrantyTerms: dto.warrantyTerms,
          items: { create: saleItems },
          payments: dto.payments ? { create: dto.payments } : undefined,
        },
        include: SALE_INCLUDE,
      });

      // Descontar stock (los lentes y materiales no tienen stock). Se agrupa por producto
      // por si el mismo producto viene en más de una línea.
      for (const [productId, quantity] of this.quantitiesByProduct(dto.items, products)) {
        await this.moveStock(tx, productId, -quantity, {
          performedById: soldById,
          type: 'out',
          reason: 'Venta',
          reference: sale.saleNumber,
        });
      }

      await tx.patient.update({
        where: { id: dto.patientId },
        data: { visitCount: { increment: 1 }, totalSpent: { increment: total } },
      });

      return sale;
    }, TX_OPTIONS);
  }

  /**
   * Cambia el estado de la venta. Al cancelar/reembolsar una venta pending o completed,
   * repone el stock en la misma transacción. El cambio de estado es condicional
   * (`updateMany` con el estado previo en el where): dos cancelaciones simultáneas
   * no pueden reponer el stock dos veces.
   */
  async updateStatus(id: string, status: SaleStatus, performedById: string, reason?: string) {
    return this.tenantPrisma.client.$transaction(async (tx) => {
      const sale = await tx.sale.findFirst({ where: { id }, include: { items: true } });
      if (!sale) throw new NotFoundException(`Venta ${id} no encontrada`);

      const data = {
        status,
        cancellationReason: reason,
        completedAt: status === 'completed' ? new Date() : undefined,
        cancelledAt: status === 'cancelled' ? new Date() : undefined,
        refundedAt: status === 'refunded' ? new Date() : undefined,
      };

      const reverts =
        (status === 'cancelled' || status === 'refunded') &&
        (sale.status === 'pending' || sale.status === 'completed');

      if (reverts) {
        const { count } = await tx.sale.updateMany({
          where: { id, status: { in: ['pending', 'completed'] } },
          data,
        });
        if (count === 0) throw new ConflictException('La venta ya cambió de estado; recarga e intenta de nuevo');

        const products = await tx.product.findMany({
          where: { id: { in: sale.items.map((i) => i.productId) } },
        });
        for (const [productId, quantity] of this.quantitiesByProduct(sale.items, products)) {
          await this.moveStock(tx, productId, quantity, {
            performedById,
            type: 'in',
            reason: status === 'cancelled' ? 'Cancelación de venta' : 'Reembolso de venta',
            reference: sale.saleNumber,
          });
        }

        await tx.patient.update({
          where: { id: sale.patientId },
          data: { visitCount: { decrement: 1 }, totalSpent: { decrement: Number(sale.total) } },
        });
      } else {
        await tx.sale.update({ where: { id }, data });
      }

      return tx.sale.findFirst({ where: { id }, include: SALE_INCLUDE });
    }, TX_OPTIONS);
  }

  /** Suma cantidades por producto, ignorando los que no llevan stock (lentes y materiales). */
  private quantitiesByProduct(items: { productId: string; quantity: number }[], products: Product[]) {
    const stocked = new Set(products.filter((p) => p.category !== LENS_OPTIONS_CATEGORY).map((p) => p.id));
    const totals = new Map<string, number>();
    for (const item of items) {
      if (stocked.has(item.productId)) totals.set(item.productId, (totals.get(item.productId) ?? 0) + item.quantity);
    }
    return totals;
  }

  /**
   * Mueve stock de forma atómica (delta negativo = salida) y registra el movimiento.
   * Igual que antes, el stock nunca queda negativo: se vende aunque no esté registrado.
   */
  private async moveStock(
    tx: Prisma.TransactionClient,
    productId: string,
    delta: number,
    movement: { performedById: string; type: 'in' | 'out'; reason: string; reference: string },
  ) {
    const after = await tx.product.update({
      where: { id: productId },
      data: { stock: { increment: delta } },
    });
    const previousStock = after.stock - delta;
    const newStock = Math.max(0, after.stock);
    await tx.product.update({
      where: { id: productId },
      data: { stock: newStock, status: stockStatus(newStock, after.minStock) },
    });
    await tx.stockMovement.create({
      data: {
        productId,
        performedById: movement.performedById,
        type: movement.type,
        quantity: Math.abs(delta),
        previousStock: Math.max(0, previousStock),
        newStock,
        reason: movement.reason,
        reference: movement.reference,
        date: new Date(),
      },
    });
  }

  async getSummary(from: string, to: string) {
    const sales = await this.tenantPrisma.client.sale.findMany({
      where: {
        status: 'completed',
        date: { gte: new Date(from), lte: new Date(to) },
      },
      include: { items: true, payments: true },
    });

    const totalRevenue = sales.reduce((s, sale) => s + Number(sale.total), 0);

    // Top products by quantity sold
    const productMap = new Map<string, { productId: string; productName: string; quantitySold: number; revenue: number }>();
    for (const sale of sales) {
      for (const item of sale.items) {
        const existing = productMap.get(item.productId);
        if (existing) {
          existing.quantitySold += item.quantity;
          existing.revenue += Number(item.total);
        } else {
          productMap.set(item.productId, {
            productId: item.productId,
            productName: item.productName,
            quantitySold: item.quantity,
            revenue: Number(item.total),
          });
        }
      }
    }
    const topProducts = Array.from(productMap.values())
      .sort((a, b) => b.quantitySold - a.quantitySold)
      .slice(0, 5);

    // Sales by payment method
    const methodMap = new Map<string, { method: string; count: number; amount: number }>();
    for (const sale of sales) {
      const method = sale.paymentMethod;
      const existing = methodMap.get(method);
      if (existing) {
        existing.count += 1;
        existing.amount += Number(sale.total);
      } else {
        methodMap.set(method, { method, count: 1, amount: Number(sale.total) });
      }
    }
    const salesByMethod = Array.from(methodMap.values());

    // Sales by day
    const dayMap = new Map<string, { date: string; count: number; amount: number }>();
    for (const sale of sales) {
      const date = sale.date instanceof Date
        ? sale.date.toISOString().split('T')[0]
        : String(sale.date).split('T')[0];
      const existing = dayMap.get(date);
      if (existing) {
        existing.count += 1;
        existing.amount += Number(sale.total);
      } else {
        dayMap.set(date, { date, count: 1, amount: Number(sale.total) });
      }
    }
    const salesByDay = Array.from(dayMap.values()).sort((a, b) => a.date.localeCompare(b.date));

    return {
      totalSales: sales.length,
      totalRevenue,
      averageTicket: sales.length ? totalRevenue / sales.length : 0,
      topProducts,
      salesByMethod,
      salesByDay,
    };
  }

  async getMetrics(query: SalesMetricsQueryDto) {
    // ── Rango por defecto: últimos 30 días ───────────────────────────────────
    const today = new Date();
    today.setHours(23, 59, 59, 999);

    const defaultFrom = new Date(today);
    defaultFrom.setDate(defaultFrom.getDate() - 30);
    defaultFrom.setHours(0, 0, 0, 0);

    const fromDate = query.from ? new Date(query.from) : defaultFrom;
    const toDate = query.to ? new Date(query.to) : today;

    // Normalizar extremos del rango para incluir días completos
    if (query.from) fromDate.setHours(0, 0, 0, 0);
    if (query.to) toDate.setHours(23, 59, 59, 999);

    const fromStr = fromDate.toISOString().split('T')[0];
    const toStr = toDate.toISOString().split('T')[0];

    const dateRange = { gte: fromDate, lte: toDate };

    // ── Ventas completadas en el rango ───────────────────────────────────────
    const completedSales = await this.tenantPrisma.client.sale.findMany({
      where: { status: 'completed', date: dateRange },
      select: { id: true, date: true, total: true, paymentMethod: true, soldById: true },
    });

    // Refunded count para calcular tasa de reembolsos
    const refundedCount = await this.tenantPrisma.client.sale.count({
      where: { status: 'refunded', date: dateRange },
    });

    const completedCount = completedSales.length;
    const grossRevenue = completedSales.reduce((s, sale) => s + Number(sale.total), 0);
    const avgTicket = completedCount ? grossRevenue / completedCount : 0;
    const totalWithRefunds = completedCount + refundedCount;
    const refundRate = totalWithRefunds ? (refundedCount / totalWithRefunds) * 100 : 0;

    // ── byDay: agrupar en memoria por YYYY-MM-DD ─────────────────────────────
    const dayMap = new Map<string, { date: string; total: number; count: number }>();
    for (const sale of completedSales) {
      const dateKey =
        sale.date instanceof Date
          ? sale.date.toISOString().split('T')[0]
          : String(sale.date).split('T')[0];
      const existing = dayMap.get(dateKey);
      if (existing) {
        existing.total += Number(sale.total);
        existing.count += 1;
      } else {
        dayMap.set(dateKey, { date: dateKey, total: Number(sale.total), count: 1 });
      }
    }
    const byDay = Array.from(dayMap.values()).sort((a, b) => a.date.localeCompare(b.date));

    // ── byPaymentMethod: groupBy con _sum + _count ──────────────────────────
    const paymentGroups = await this.tenantPrisma.client.sale.groupBy({
      by: ['paymentMethod'],
      where: { status: 'completed', date: dateRange },
      _sum: { total: true },
      _count: { _all: true },
    });
    const byPaymentMethod = paymentGroups.map(
      (g: { paymentMethod: string; _sum: { total: unknown }; _count: { _all: number } }) => ({
        method: g.paymentMethod,
        total: Number(g._sum.total ?? 0),
        count: g._count._all,
      }),
    );

    // ── topSellers: groupBy por soldById + lookup de nombres ────────────────
    const sellerGroups = await this.tenantPrisma.client.sale.groupBy({
      by: ['soldById'],
      where: { status: 'completed', date: dateRange },
      _sum: { total: true },
      _count: { _all: true },
    });
    const sellerIds = sellerGroups.map((g: { soldById: string }) => g.soldById);
    const sellers = sellerIds.length
      ? await this.tenantPrisma.client.user.findMany({
          where: { id: { in: sellerIds } },
          select: { id: true, name: true },
        })
      : [];
    const sellerNameMap = new Map<string, string>(
      sellers.map((u: { id: string; name: string }) => [u.id, u.name]),
    );
    const topSellers = sellerGroups
      .map(
        (g: { soldById: string; _sum: { total: unknown }; _count: { _all: number } }) => ({
          userId: g.soldById,
          name: sellerNameMap.get(g.soldById) ?? 'Usuario',
          total: Number(g._sum.total ?? 0),
          count: g._count._all,
        }),
      )
      .sort((a: { total: number }, b: { total: number }) => b.total - a.total)
      .slice(0, 5);

    // ── byCategory: agregar desde sale_items + product.category ─────────────
    const saleItems = await this.tenantPrisma.client.saleItem.findMany({
      where: {
        sale: { status: 'completed', date: dateRange },
      },
      select: {
        total: true,
        saleId: true,
        product: { select: { category: true } },
      },
    });
    const categoryMap = new Map<string, { category: string; total: number; saleIds: Set<string> }>();
    for (const item of saleItems) {
      const category = item.product?.category ?? 'uncategorized';
      const existing = categoryMap.get(category);
      if (existing) {
        existing.total += Number(item.total);
        existing.saleIds.add(item.saleId);
      } else {
        categoryMap.set(category, {
          category,
          total: Number(item.total),
          saleIds: new Set([item.saleId]),
        });
      }
    }
    const byCategory = Array.from(categoryMap.values())
      .map((c) => ({ category: c.category, total: c.total, count: c.saleIds.size }))
      .sort((a, b) => b.total - a.total);

    return {
      range: { from: fromStr, to: toStr },
      totals: {
        salesCount: completedCount,
        grossRevenue,
        avgTicket,
        refundRate,
      },
      byDay,
      byPaymentMethod,
      topSellers,
      byCategory,
    };
  }
}
