import prisma from '@/lib/db';
import type { DbTx } from './InventoryLedgerService';
import { FIFO_EPSILON, round2, round4 } from './math';

export interface UnifiedBatchSummary {
  id: string;
  batchNumber: string;
  productId: string | null;
  productName: string | null;
  purchaseDate: Date;
  waxInitialQty: number;
  waxRate: number;
  waxStock: number;
  productionCost: number;
  sellingPrice: number;
  producedQty: number;
  soldQty: number; // within-batch sold KG
  excessOversellKg: number; // sales beyond producedQty attributed to this batch
  totalAttributedSalesKg: number; // soldQty + excessOversellKg
  remainingQty: number; // SIGNED: producedQty - totalAttributedSalesKg (NO MAX(0, ...))
  positiveRemainingKg: number; // MAX(0, remainingQty) for physical shelf total
  isNegativeDiscrepancy: boolean;
  status: string;
  isArchived: boolean;
  reconciliationNote: string | null;
  fifoOrders: string;
}

export interface UnifiedInventorySummary {
  batches: UnifiedBatchSummary[];
  totals: {
    totalProducedKg: number;
    totalWithinBatchSoldKg: number;
    totalExcessOversellKg: number;
    totalAttributedSalesKg: number;
    signedNetCandleRemainingKg: number;
    positiveBatchRemainingKg: number;
    negativeBatchDiscrepancyKg: number;
    batchWaxStockKg: number;
    rawMaterialWaxStockKg: number;
    recordedProductionTotalKg: number;
    unverifiedProductionTotalKg: number;
    productionVsBatchGapKg: number;
    finishedGoodsValue: number;
    rawMaterialValue: number;
    totalInventoryValue: number;
    negativeBatchCount: number;
  };
}

export class InventorySummaryService {
  /**
   * Single canonical inventory calculation consumed by Dashboard, Batches, and Inventory Reports.
   * Guarantees zero hidden negative balances (no MAX(0, ...)) and identical totals everywhere.
   */
  static async getSummary(db: DbTx = prisma): Promise<UnifiedInventorySummary> {
    const [batches, salesAllocs, rawMaterials, productions] = await Promise.all([
      db.batch.findMany({
        where: { isArchived: false },
        orderBy: [{ purchaseDate: 'asc' }, { createdAt: 'asc' }, { batchNumber: 'asc' }],
        include: {
          product: { select: { name: true } },
          salesOrderItems: {
            select: { order: { select: { orderNumber: true, status: true } } },
          },
        },
      }),
      db.salesOrderBatchAllocation.findMany({
        select: {
          batchId: true,
          intendedBatchId: true,
          allocationStatus: true,
          allocatedWeightKg: true,
          restoredWeightKg: true,
          salesOrder: { select: { orderNumber: true, status: true } },
        },
      }),
      db.rawMaterial.findMany({
        orderBy: { name: 'asc' },
        select: { id: true, name: true, currentStock: true, unit: true, unitCost: true, reorderLevel: true },
      }),
      db.production.findMany({
        select: { quantityProduced: true, physicalOutputStatus: true },
      }),
    ]);

    const withinByBatch = new Map<string, number>();
    const excessByBatch = new Map<string, number>();
    const ordersByBatch = new Map<string, Set<string>>();

    for (const a of salesAllocs) {
      const net = round4(Number(a.allocatedWeightKg) - Number(a.restoredWeightKg));
      if (net <= FIFO_EPSILON) continue;

      if (a.allocationStatus === 'MATCHED_WITHIN_CAPACITY' && a.batchId) {
        withinByBatch.set(a.batchId, round4((withinByBatch.get(a.batchId) ?? 0) + net));
        if (a.salesOrder?.orderNumber) {
          if (!ordersByBatch.has(a.batchId)) ordersByBatch.set(a.batchId, new Set());
          ordersByBatch.get(a.batchId)!.add(a.salesOrder.orderNumber);
        }
      } else if (a.allocationStatus === 'EXCESS_OVERSELL_UNVERIFIED' && a.intendedBatchId) {
        excessByBatch.set(a.intendedBatchId, round4((excessByBatch.get(a.intendedBatchId) ?? 0) + net));
        if (a.salesOrder?.orderNumber) {
          if (!ordersByBatch.has(a.intendedBatchId)) ordersByBatch.set(a.intendedBatchId, new Set());
          ordersByBatch.get(a.intendedBatchId)!.add(a.salesOrder.orderNumber);
        }
      }
    }

    let totalProducedKg = 0;
    let totalWithinBatchSoldKg = 0;
    let totalExcessOversellKg = 0;
    let totalAttributedSalesKg = 0;
    let signedNetCandleRemainingKg = 0;
    let positiveBatchRemainingKg = 0;
    let negativeBatchDiscrepancyKg = 0;
    let batchWaxStockKg = 0;
    let finishedGoodsValue = 0;
    let rawMaterialValue = 0;
    let negativeBatchCount = 0;

    const batchSummaries: UnifiedBatchSummary[] = batches.map((b: any) => {
      const producedQty = round4(b.producedQty);
      const within = withinByBatch.has(b.id) ? withinByBatch.get(b.id)! : round4(b.soldQty);
      const excess = excessByBatch.get(b.id) ?? 0;
      const totalAttributed = round4(within + excess);
      const signedRem = round4(producedQty - totalAttributed);
      const positiveRem = signedRem > 0 ? signedRem : 0;
      const isNegative = signedRem < -FIFO_EPSILON;
      const waxStock = round4(b.waxStock);
      const waxRate = Number(b.waxRate || 0);

      totalProducedKg = round4(totalProducedKg + producedQty);
      totalWithinBatchSoldKg = round4(totalWithinBatchSoldKg + within);
      totalExcessOversellKg = round4(totalExcessOversellKg + excess);
      totalAttributedSalesKg = round4(totalAttributedSalesKg + totalAttributed);
      signedNetCandleRemainingKg = round4(signedNetCandleRemainingKg + signedRem);
      positiveBatchRemainingKg = round4(positiveBatchRemainingKg + positiveRem);
      if (isNegative) {
        negativeBatchDiscrepancyKg = round4(negativeBatchDiscrepancyKg + signedRem);
        negativeBatchCount++;
      }
      batchWaxStockKg = round4(batchWaxStockKg + waxStock);

      // Value physical stock on hand without distorting valuation with negative offsets
      const usedWaxValue = round2((Number(b.waxInitialQty || 0) - waxStock) * waxRate);
      const perKgCost = producedQty > 0 ? usedWaxValue / producedQty : waxRate;
      rawMaterialValue = round2(rawMaterialValue + waxStock * waxRate);
      finishedGoodsValue = round2(finishedGoodsValue + positiveRem * perKgCost);

      const orderSet = new Set<string>(ordersByBatch.get(b.id) || []);
      for (const soi of b.salesOrderItems || []) {
        if (soi.order?.orderNumber) orderSet.add(soi.order.orderNumber);
      }
      const uniqueOrders = [...orderSet].sort();

      return {
        id: b.id,
        batchNumber: b.batchNumber,
        productId: b.productId,
        productName: b.product?.name ?? null,
        purchaseDate: b.purchaseDate,
        waxInitialQty: round4(b.waxInitialQty),
        waxRate,
        waxStock,
        productionCost: Number(b.productionCost || 0),
        sellingPrice: Number(b.sellingPrice || 0),
        producedQty,
        soldQty: within,
        excessOversellKg: excess,
        totalAttributedSalesKg: totalAttributed,
        remainingQty: signedRem,
        positiveRemainingKg: positiveRem,
        isNegativeDiscrepancy: isNegative,
        status: b.status,
        isArchived: Boolean(b.isArchived),
        reconciliationNote: b.reconciliationNote ?? null,
        fifoOrders: uniqueOrders.length > 0 ? uniqueOrders.join(', ') : '-',
      };
    });

    const waxRm = rawMaterials.find((r: any) => String(r.name || '').toLowerCase().includes('wax'));
    const rawMaterialWaxStockKg = round4(waxRm?.currentStock || 0);

    const recordedProductionTotalKg = round4(
      productions.reduce((s: number, p: any) => s + Number(p.quantityProduced || 0), 0)
    );
    const unverifiedProductionTotalKg = round4(
      productions
        .filter((p: any) => p.physicalOutputStatus === 'UNVERIFIED')
        .reduce((s: number, p: any) => s + Number(p.quantityProduced || 0), 0)
    );

    return {
      batches: batchSummaries,
      totals: {
        totalProducedKg,
        totalWithinBatchSoldKg,
        totalExcessOversellKg,
        totalAttributedSalesKg,
        signedNetCandleRemainingKg,
        positiveBatchRemainingKg,
        negativeBatchDiscrepancyKg,
        batchWaxStockKg,
        rawMaterialWaxStockKg,
        recordedProductionTotalKg,
        unverifiedProductionTotalKg,
        productionVsBatchGapKg: round4(recordedProductionTotalKg - totalProducedKg),
        finishedGoodsValue,
        rawMaterialValue,
        totalInventoryValue: round2(finishedGoodsValue + rawMaterialValue),
        negativeBatchCount,
      },
    };
  }
}
