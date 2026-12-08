import { deriveBatchStatus, FIFO_EPSILON, round4 } from './math';
import type { DbTx } from './InventoryLedgerService';

export interface LockedBatchRow {
  id: string;
  batchNumber: string;
  productId: string | null;
  purchaseDate: Date;
  createdAt: Date;
  waxInitialQty: number;
  waxRate: number;
  waxStock: number;
  producedQty: number;
  soldQty: number;
  remainingQty: number;
  status: string;
  isArchived: boolean;
}

/**
 * Lock rows in canonical `id ASC` order to prevent PostgreSQL lock-order deadlocks,
 * then sort in memory by deterministic FIFO order: purchaseDate ASC, createdAt ASC, id ASC.
 */
function sortByFifo<T extends { id: string; purchaseDate: Date | string; createdAt: Date | string }>(
  rows: T[],
  preferredBatchIds?: string[]
): T[] {
  const preferredOrder = new Map<string, number>();
  (preferredBatchIds || []).forEach((id, idx) => {
    if (id && !preferredOrder.has(id)) preferredOrder.set(id, idx);
  });

  return [...rows].sort((a, b) => {
    const prefA = preferredOrder.has(a.id) ? preferredOrder.get(a.id)! : Number.MAX_SAFE_INTEGER;
    const prefB = preferredOrder.has(b.id) ? preferredOrder.get(b.id)! : Number.MAX_SAFE_INTEGER;
    if (prefA !== prefB) return prefA - prefB;

    const pDiff = new Date(a.purchaseDate).getTime() - new Date(b.purchaseDate).getTime();
    if (pDiff !== 0) return pDiff;
    const cDiff = new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
    if (cDiff !== 0) return cDiff;
    return a.id.localeCompare(b.id);
  });
}

export class BatchFifoAllocator {
  /**
   * Lock active batches by id ASC for update, returning FIFO-sorted batches with remaining finished candle stock > 0.
   */
  static async lockEligibleCandleBatches(
    tx: DbTx,
    options?: { preferredBatchIds?: string[]; productId?: string | null }
  ): Promise<LockedBatchRow[]> {
    const rows: LockedBatchRow[] = await tx.$queryRaw`
      SELECT id, "batchNumber", "productId", "purchaseDate", "createdAt",
             "waxInitialQty", "waxRate", "waxStock", "producedQty", "soldQty", "remainingQty",
             status::text as status, "isArchived"
      FROM "batches"
      WHERE "isArchived" = false
      ORDER BY "id" ASC
      FOR UPDATE
    `;

    const eligible = rows.filter((b) => {
      const productOk =
        !options?.productId || b.productId === options.productId || b.productId === null;
      return productOk && round4(b.remainingQty) > FIFO_EPSILON;
    });

    return sortByFifo(eligible, options?.preferredBatchIds);
  }

  /**
   * Lock specific batches (for return/cancel/edit/production reversal) in canonical id ASC order.
   */
  static async lockBatchesByIds(tx: DbTx, ids: string[]): Promise<Map<string, LockedBatchRow>> {
    const uniqueIds = [...new Set(ids.filter(Boolean))].sort();
    if (uniqueIds.length === 0) return new Map();

    const rows: LockedBatchRow[] = await tx.$queryRaw`
      SELECT id, "batchNumber", "productId", "purchaseDate", "createdAt",
             "waxInitialQty", "waxRate", "waxStock", "producedQty", "soldQty", "remainingQty",
             status::text as status, "isArchived"
      FROM "batches"
      WHERE "id" = ANY(${uniqueIds}::text[])
      ORDER BY "id" ASC
      FOR UPDATE
    `;

    return new Map(rows.map((r) => [r.id, r]));
  }

  /**
   * Lock non-archived batches by id ASC, returning FIFO-sorted batches with waxStock > 0.
   * Canonical FIFO sort: purchaseDate ASC, createdAt ASC, id ASC (NOT lexicographic batchNumber!).
   */
  static async lockEligibleWaxBatches(
    tx: DbTx,
    preferredBatchId?: string | null
  ): Promise<LockedBatchRow[]> {
    const rows: LockedBatchRow[] = await tx.$queryRaw`
      SELECT id, "batchNumber", "productId", "purchaseDate", "createdAt",
             "waxInitialQty", "waxRate", "waxStock", "producedQty", "soldQty", "remainingQty",
             status::text as status, "isArchived"
      FROM "batches"
      WHERE "isArchived" = false
      ORDER BY "id" ASC
      FOR UPDATE
    `;

    const eligible = rows.filter((b) => round4(b.waxStock) > FIFO_EPSILON);
    return sortByFifo(eligible, preferredBatchId ? [preferredBatchId] : undefined);
  }

  /**
   * Recompute exact Batch soldQty, signed remainingQty, and status from active SalesOrderBatchAllocation rows.
   * Never uses MAX(0, ...): negative discrepancies stay explicitly represented.
   */
  static async recomputeCandleProjection(tx: DbTx, batchId: string) {
    const batch = await tx.batch.findUnique({ where: { id: batchId } });
    if (!batch) return null;

    const allocs = await tx.salesOrderBatchAllocation.findMany({
      where: {
        OR: [{ batchId }, { intendedBatchId: batchId }],
      },
      select: {
        batchId: true,
        intendedBatchId: true,
        allocationStatus: true,
        allocatedWeightKg: true,
        restoredWeightKg: true,
      },
    });

    let within = 0;
    let excess = 0;
    for (const a of allocs) {
      const net = round4(Number(a.allocatedWeightKg) - Number(a.restoredWeightKg));
      if (net <= FIFO_EPSILON) continue;
      if (a.batchId === batchId && a.allocationStatus === 'MATCHED_WITHIN_CAPACITY') {
        within = round4(within + net);
      } else if (a.intendedBatchId === batchId && a.allocationStatus === 'EXCESS_OVERSELL_UNVERIFIED') {
        excess = round4(excess + net);
      }
    }

    const derived = deriveBatchStatus({
      producedQty: batch.producedQty,
      withinBatchSoldKg: within,
      excessOversellKg: excess,
      waxStock: batch.waxStock,
      currentStatus: batch.status,
    });

    return tx.batch.update({
      where: { id: batchId },
      data: {
        soldQty: within,
        remainingQty: derived.signedRemainingKg,
        status: derived.status,
        version: { increment: 1 },
      },
    });
  }
}
