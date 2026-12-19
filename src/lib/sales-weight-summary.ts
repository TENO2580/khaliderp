import { round2, round4 } from '@/lib/services/inventory/math';

export interface SalesWeightItemInput {
  quantity: number;
  returnedQty?: number | null;
  weightPerUnit?: number | null;
  totalWeightKg?: number | null;
  product?: {
    name?: string | null;
    weightKg?: number | null;
    totalProdCost?: number | null;
  } | null;
}

export interface SalesWeightOrderInput {
  status: string;
  totalAmount?: number | null;
  paidAmount?: number | null;
  outstanding?: number | null;
  notes?: string | null;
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

/**
 * Computes Profit & Margin from active sales orders' recorded COGS / profit margin
 * (matching Dashboard profit logic) rather than total factory production spend (which
 * includes unsold stock and unverified historical production runs).
 */
export function summarizeProfitAndMargin(
  orders: SalesWeightOrderInput[],
  totalExpenses: number,
  factoryProductionSpend = 0
): {
  revenue: number;
  costOfGoodsSold: number;
  grossProfit: number;
  expenses: number;
  netProfit: number;
  grossMargin: number;
  netMargin: number;
  factoryProductionSpend: number;
  activeOrders: number;
} {
  let revenue = 0;
  let grossProfit = 0;
  let activeOrders = 0;

  for (const o of orders) {
    if (isExcludedSalesStatus(o.status)) continue;
    activeOrders++;

    const orderRev = Number(o.totalAmount || 0);
    revenue = round2(revenue + orderRev);

    let parsedNotes: any = null;
    if (o.notes) {
      try {
        parsedNotes = JSON.parse(o.notes);
      } catch {
        parsedNotes = null;
      }
    }

    // Scale order profit if an active order is partially returned
    let totalQty = 0;
    let netQty = 0;
    let fallbackCogs = 0;
    for (const item of o.items || []) {
      const q = Number(item.quantity || 0);
      const r = Number(item.returnedQty || 0);
      const nq = Math.max(0, q - r);
      totalQty += q;
      netQty += nq;
      if (item.product?.totalProdCost != null) {
        fallbackCogs += nq * Number(item.product.totalProdCost || 0);
      }
    }

    const retainRatio =
      String(o.status || '').toUpperCase() === 'PARTIALLY_RETURNED' && totalQty > 0
        ? Math.max(0, Math.min(1, netQty / totalQty))
        : 1;

    if (parsedNotes && parsedNotes.profitAmt != null && Number.isFinite(Number(parsedNotes.profitAmt))) {
      grossProfit = round2(grossProfit + Number(parsedNotes.profitAmt) * retainRatio);
    } else {
      grossProfit = round2(grossProfit + (orderRev - fallbackCogs));
    }
  }

  const costOfGoodsSold = round2(revenue - grossProfit);
  const expenses = round2(Number(totalExpenses || 0));
  const netProfit = round2(grossProfit - expenses);
  const grossMargin = revenue > 0 ? round2((grossProfit / revenue) * 100) : 0;
  const netMargin = revenue > 0 ? round2((netProfit / revenue) * 100) : 0;

  return {
    revenue,
    costOfGoodsSold,
    grossProfit,
    expenses,
    netProfit,
    grossMargin,
    netMargin,
    factoryProductionSpend: round2(Number(factoryProductionSpend || 0)),
    activeOrders,
  };
}
