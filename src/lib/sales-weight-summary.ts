import { round2, round4 } from '@/lib/services/inventory/math';

export interface SalesWeightItemInput {
  quantity: number;
  returnedQty?: number | null;
  weightPerUnit?: number | null;
  totalWeightKg?: number | null;
  product?: {
    name?: string | null;
    weightKg?: number | null;
  } | null;
}

export interface SalesWeightOrderInput {
  status: string;
  totalAmount?: number | null;
  paidAmount?: number | null;
  outstanding?: number | null;
  items: SalesWeightItemInput[];
}

const EXCLUDED_STATUSES = new Set(['CANCELLED', 'RETURNED']);

export function isExcludedSalesStatus(status: string | null | undefined): boolean {
  return EXCLUDED_STATUSES.has(String(status || '').toUpperCase());
}

/**
 * Computes net sold weight (KG) for a single sales order line item, subtracting any returnedQty.
 */
export function getItemNetWeightKg(item: SalesWeightItemInput): number {
  const qty = Number(item.quantity || 0);
  const returned = Number(item.returnedQty || 0);
  const netQty = Math.max(0, qty - returned);
  if (qty <= 0 || netQty <= 0) return 0;

  const fallbackWpu =
    item.weightPerUnit && Number(item.weightPerUnit) > 0
      ? Number(item.weightPerUnit)
      : item.product?.weightKg && Number(item.product.weightKg) > 0
        ? Number(item.product.weightKg)
        : 1;

  const grossKg =
    item.totalWeightKg != null && Number(item.totalWeightKg) >= 0
      ? Number(item.totalWeightKg)
      : qty * fallbackWpu;

  return round4(grossKg * (netQty / qty));
}

/**
 * Computes net sold weight (KG) for a sales order (returns 0 if status is CANCELLED or RETURNED).
 */
export function getOrderNetWeightKg(order: SalesWeightOrderInput): number {
  if (isExcludedSalesStatus(order.status)) return 0;
  let sum = 0;
  for (const item of order.items || []) {
    sum += getItemNetWeightKg(item);
  }
  return round4(sum);
}

/**
 * Aggregates revenue, collections, net sold KG, and product-wise sold KG across sales orders.
 */
export function summarizeSalesOrdersWeight(orders: SalesWeightOrderInput[]): {
  totalOrders: number;
  activeOrders: number;
  cancelledOrReturnedOrders: number;
  totalSoldKg: number;
  totalRevenue: number;
  totalPaid: number;
  totalOutstanding: number;
  productBreakdown: Array<{ product: string; soldKg: number }>;
} {
  let activeOrders = 0;
  let cancelledOrReturnedOrders = 0;
  let totalSoldKg = 0;
  let totalRevenue = 0;
  let totalPaid = 0;
  let totalOutstanding = 0;
  const byProduct = new Map<string, number>();

  for (const o of orders) {
    if (isExcludedSalesStatus(o.status)) {
      cancelledOrReturnedOrders++;
      continue;
    }

    activeOrders++;
    totalRevenue = round2(totalRevenue + Number(o.totalAmount || 0));
    totalPaid = round2(totalPaid + Number(o.paidAmount || 0));
    totalOutstanding = round2(totalOutstanding + Number(o.outstanding || 0));

    for (const item of o.items || []) {
      const kg = getItemNetWeightKg(item);
      if (kg <= 0) continue;
      totalSoldKg = round4(totalSoldKg + kg);
      const pName = (item.product?.name || 'Other').trim();
      byProduct.set(pName, round4((byProduct.get(pName) || 0) + kg));
    }
  }

  const productBreakdown = Array.from(byProduct.entries())
    .map(([product, soldKg]) => ({ product, soldKg: round2(soldKg) }))
    .sort((a, b) => b.soldKg - a.soldKg);

  return {
    totalOrders: orders.length,
    activeOrders,
    cancelledOrReturnedOrders,
    totalSoldKg: round2(totalSoldKg),
    totalRevenue: round2(totalRevenue),
    totalPaid: round2(totalPaid),
    totalOutstanding: round2(totalOutstanding),
    productBreakdown,
  };
}
