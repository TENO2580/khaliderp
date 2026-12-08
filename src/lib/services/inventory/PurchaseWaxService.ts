import { BatchFifoAllocator } from './BatchFifoAllocator';
import { ConflictError, InsufficientStockError, InventoryError } from './errors';
import { DbTx, InventoryLedgerService } from './InventoryLedgerService';
import { deriveBatchStatus, FIFO_EPSILON, round2, round4 } from './math';

export class PurchaseWaxService {
  private static async lockWaxMaterial(tx: DbTx) {
    const rows: any[] = await tx.$queryRaw`
      SELECT id, name, "currentStock"
      FROM "raw_materials"
      WHERE category::text = 'WAX' OR name ILIKE '%Wax%'
      ORDER BY id ASC
      LIMIT 1
      FOR UPDATE
    `;
    return rows[0] || null;
  }

  /**
   * Receive a PurchaseOrder safely once. Guards probable historical batch matches against double entry
   * and enforces one-time stock posting via stockPostedAt + InventoryLedger unique idempotencyKey.
   */
  static async receivePurchaseOrder(
    tx: DbTx,
    params: {
      poId: string;
      userId?: string | null;
      confirmAlreadyInBatch?: boolean;
      confirmAdditionalDelivery?: boolean;
    }
  ) {
    await tx.$queryRaw`SELECT id FROM "purchase_orders" WHERE id = ${params.poId} FOR UPDATE`;

    const po = await tx.purchaseOrder.findUnique({
      where: { id: params.poId },
      include: { items: { include: { rawMaterial: true } }, supplier: true },
    });
    if (!po) throw new InventoryError('Purchase Order not found', 404);

    if (po.stockPostedAt) {
      return { alreadyPosted: true, po };
    }

    if (po.procurementMatchStatus === 'PROBABLE_BATCH_MATCH_UNRECEIPTED') {
      if (!params.confirmAlreadyInBatch && !params.confirmAdditionalDelivery) {
        throw new ConflictError(
          `${po.poNumber} matches historical batch stock already in the system. Confirm whether it was already included in the batch (confirmAlreadyInBatch=true) or is a separate new delivery (confirmAdditionalDelivery=true).`
        );
      }
      if (params.confirmAlreadyInBatch) {
        const updated = await tx.purchaseOrder.update({
          where: { id: po.id },
          data: {
            status: 'RECEIVED',
            stockPostedAt: new Date(),
            procurementMatchStatus: 'VERIFIED_RECEIPTED',
            reconciliationNote: `${po.reconciliationNote || ''} Marked RECEIVED without adding duplicate wax stock (already accounted in matched batch).`.trim(),
          },
          include: { items: true },
        });
        await InventoryLedgerService.writeAuditLog(tx, {
          userId: params.userId ?? null,
          action: 'VERIFY_PO_WITHOUT_DUPLICATE_STOCK',
          entity: 'PurchaseOrder',
          entityId: po.id,
          oldData: { status: po.status, procurementMatchStatus: po.procurementMatchStatus },
          newData: { status: 'RECEIVED', procurementMatchStatus: 'VERIFIED_RECEIPTED', addedStockKg: 0 },
        });
        return { alreadyPosted: false, verifiedWithoutDuplicateStock: true, po: updated };
      }
    }

    // Lock referenced RawMaterial rows in ascending id order
    const rmIds = [...new Set(po.items.map((it: any) => it.rawMaterialId).filter(Boolean))].sort();
    const lockedRms: any[] =
      rmIds.length > 0
        ? await tx.$queryRaw`
            SELECT id, name, "currentStock"
            FROM "raw_materials"
            WHERE id = ANY(${rmIds}::text[])
            ORDER BY id ASC
            FOR UPDATE
          `
        : [];
    const rmMap = new Map(lockedRms.map((r) => [r.id, r]));

    for (const item of po.items) {
      const qty = round4(item.quantity);
      if (qty <= 0) continue;

      const rm = rmMap.get(item.rawMaterialId);
      if (!rm) continue;

      const beforeQty = round4(rm.currentStock);
      const afterQty = round4(beforeQty + qty);
      rm.currentStock = afterQty;

      await tx.rawMaterial.update({
        where: { id: rm.id },
        data: { currentStock: afterQty, unitCost: item.unitPrice || undefined },
      });

      await tx.purchaseItem.update({
        where: { id: item.id },
        data: { receivedQty: qty },
      });

      await InventoryLedgerService.append(tx, {
        idempotencyKey: `WAX_IN:PO:${po.id}:ITEM:${item.id}`,
        itemType: 'RAW_WAX',
        eventType: 'WAX_PURCHASE_IN',
        direction: 'IN',
        quantity: qty,
        beforeQty,
        afterQty,
        rawMaterialId: rm.id,
        purchaseOrderId: po.id,
        createdBy: params.userId ?? null,
        notes: `Purchase receipt ${po.poNumber} (${rm.name})`,
      });
    }

    const updatedPo = await tx.purchaseOrder.update({
      where: { id: po.id },
      data: {
        status: 'RECEIVED',
        stockPostedAt: new Date(),
        procurementMatchStatus: 'STOCK_POSTED',
      },
      include: { items: true },
    });

    await InventoryLedgerService.writeAuditLog(tx, {
      userId: params.userId ?? null,
      action: 'RECEIVE_PO_STOCK',
      entity: 'PurchaseOrder',
      entityId: po.id,
      oldData: { status: po.status, stockPostedAt: null },
      newData: { status: 'RECEIVED', stockPostedAt: updatedPo.stockPostedAt },
    });

    return { alreadyPosted: false, po: updatedPo };
  }

  /**
   * Create a Batch without double-counting wax purchases.
   * - If purchaseOrderId is provided, consumes/receives from that PO once and links matchedPurchaseOrderId.
   * - If allocateFromWarehousePool is true, reserves from unallocated RawMaterial Paraffin Wax without adding wax twice.
   * - Otherwise posts ONE WAX_PURCHASE_IN ledger entry for direct batch wax acquisition + baseline candle output if any.
   */
  static async createBatch(
    tx: DbTx,
    params: {
      batchNumber?: string;
      productId?: string | null;
      purchaseOrderId?: string | null;
      allocateFromWarehousePool?: boolean;
      purchaseDate?: Date;
      waxInitialQty?: number;
      waxRate?: number;
      waxStock?: number;
      producedQty?: number;
      sellingPrice?: number;
      userId?: string | null;
    }
  ) {
    const initialWaxQty = round4(params.waxInitialQty || 0);
    const initialWaxStock =
      params.waxStock !== undefined && params.waxStock !== null ? round4(params.waxStock) : initialWaxQty;
    const producedQty = round4(params.producedQty || 0);
    const waxRate = Number(params.waxRate || 0);
    const sellingPrice = Number(params.sellingPrice || 0);

    if (initialWaxQty < 0 || initialWaxStock < 0 || producedQty < 0 || waxRate < 0 || sellingPrice < 0) {
      throw new InventoryError('Negative values are not allowed', 400);
    }

    const count = await tx.batch.count();
    const batchNumber = (params.batchNumber || `BATCH-${String(count).padStart(3, '0')}`).trim();

    let matchedPoId: string | null = null;
    const waxMaterial = await this.lockWaxMaterial(tx);

    if (params.purchaseOrderId) {
      const existingPo = await tx.purchaseOrder.findUnique({ where: { id: params.purchaseOrderId } });
      if (!existingPo) throw new InventoryError('Referenced Purchase Order not found', 404);
      matchedPoId = existingPo.id;
      if (!existingPo.stockPostedAt) {
        await this.receivePurchaseOrder(tx, {
          poId: existingPo.id,
          userId: params.userId,
          confirmAdditionalDelivery: true,
        });
      }
    } else if (params.allocateFromWarehousePool && initialWaxQty > FIFO_EPSILON && waxMaterial) {
      // Check unallocated warehouse pool (RawMaterial stock minus wax already reserved in batches)
      const batchWaxAgg: any[] = await tx.$queryRaw`
        SELECT COALESCE(SUM("waxStock"), 0) as total_batch_wax FROM "batches" WHERE "isArchived" = false
      `;
      const reservedInBatches = round4(batchWaxAgg[0]?.total_batch_wax || 0);
      const unallocatedPool = round4(Number(waxMaterial.currentStock || 0) - reservedInBatches);
      if (unallocatedPool < initialWaxQty - FIFO_EPSILON) {
        throw new InsufficientStockError(
          `Insufficient unallocated warehouse wax (${unallocatedPool} KG available, ${initialWaxQty} KG requested)`
        );
      }
    }

    const derived = deriveBatchStatus({
      producedQty,
      withinBatchSoldKg: 0,
      excessOversellKg: 0,
      waxStock: initialWaxStock,
      currentStatus: producedQty > 0 ? 'COMPLETED' : 'IN_PRODUCTION',
    });

    const batch = await tx.batch.create({
      data: {
        batchNumber,
        productId: params.productId || null,
        matchedPurchaseOrderId: matchedPoId,
        purchaseDate: params.purchaseDate ?? new Date(),
        waxInitialQty: initialWaxQty,
        waxRate,
        waxStock: initialWaxStock,
        producedQty,
        soldQty: 0,
        remainingQty: derived.signedRemainingKg,
        productionCost: round2(initialWaxQty * waxRate),
        sellingPrice,
        status: derived.status,
      },
      include: { product: true },
    });

    if (initialWaxStock > FIFO_EPSILON && !params.purchaseOrderId && !params.allocateFromWarehousePool) {
      // Direct batch wax entry (no existing PO): add ONCE to RawMaterial & InventoryLedger
      if (waxMaterial) {
        const beforeRm = round4(waxMaterial.currentStock);
        const afterRm = round4(beforeRm + initialWaxStock);
        await tx.rawMaterial.update({
          where: { id: waxMaterial.id },
          data: { currentStock: afterRm },
        });
        await InventoryLedgerService.append(tx, {
          idempotencyKey: `WAX_IN:BATCH_DIRECT:${batch.id}`,
          itemType: 'RAW_WAX',
          eventType: 'WAX_PURCHASE_IN',
          direction: 'IN',
          quantity: initialWaxStock,
          beforeQty: beforeRm,
          afterQty: afterRm,
          batchId: batch.id,
          rawMaterialId: waxMaterial.id,
          createdBy: params.userId ?? null,
          notes: `Direct wax acquisition for ${batch.batchNumber} (single-entry ledger)`,
        });
      }
    } else if (initialWaxStock > FIFO_EPSILON && params.purchaseOrderId) {
      // Record batch allocation tag only without crediting RawMaterial twice
      await InventoryLedgerService.append(tx, {
        idempotencyKey: `WAX_ALLOC:PO:${params.purchaseOrderId}:BATCH:${batch.id}`,
        itemType: 'RAW_WAX',
        eventType: 'BASELINE_WAX_BATCH',
        direction: 'IN',
        quantity: initialWaxStock,
        beforeQty: 0,
        afterQty: initialWaxStock,
        batchId: batch.id,
        purchaseOrderId: params.purchaseOrderId,
        createdBy: params.userId ?? null,
        notes: `Batch wax allocated from PO ${params.purchaseOrderId} (PO already credited warehouse pool once)`,
      });
    }

    if (producedQty > FIFO_EPSILON) {
      await InventoryLedgerService.append(tx, {
        idempotencyKey: `CANDLE_INIT:BATCH:${batch.id}`,
        itemType: 'FINISHED_CANDLE',
        eventType: 'CANDLE_PRODUCTION_IN',
        direction: 'IN',
        quantity: producedQty,
        beforeQty: 0,
        afterQty: producedQty,
        batchId: batch.id,
        createdBy: params.userId ?? null,
        notes: `Initial finished candles recorded on ${batch.batchNumber}`,
      });
    }

    if (waxRate > 0) {
      const defaultProfile = await tx.costingProfile.findFirst({ orderBy: { updatedAt: 'desc' } });
      if (defaultProfile) {
        await tx.costingProfile.update({
          where: { id: defaultProfile.id },
          data: { waxCost: waxRate },
        });
      }
    }

    await InventoryLedgerService.writeAuditLog(tx, {
      userId: params.userId ?? null,
      action: 'CREATE_BATCH',
      entity: 'Batch',
      entityId: batch.id,
      newData: {
        batchNumber: batch.batchNumber,
        waxInitialQty: batch.waxInitialQty,
        waxStock: batch.waxStock,
        producedQty: batch.producedQty,
        matchedPurchaseOrderId: matchedPoId,
      },
    });

    return batch;
  }

  /**
   * Delete batch ONLY if zero historical Production, Sales, Allocation, or Ledger rows reference it.
   */
  static async deleteBatchGuarded(tx: DbTx, batchId: string, userId?: string | null) {
    const locked = await BatchFifoAllocator.lockBatchesByIds(tx, [batchId]);
    const batch = locked.get(batchId);
    if (!batch) throw new InventoryError('Batch not found', 404);

    const [prodCount, prodAllocCount, soiCount, salesAllocCount, ledgerCount] = await Promise.all([
      tx.production.count({ where: { batchId } }),
      tx.productionBatchAllocation.count({ where: { batchId } }),
      tx.salesOrderItem.count({ where: { batchId } }),
      tx.salesOrderBatchAllocation.count({
        where: { OR: [{ batchId }, { intendedBatchId: batchId }] },
      }),
      tx.inventoryLedger.count({
        where: { OR: [{ batchId }, { intendedBatchId: batchId }] },
      }),
    ]);

    const totalRefs = prodCount + prodAllocCount + soiCount + salesAllocCount + ledgerCount;
    if (totalRefs > 0) {
      throw new ConflictError(
        `Cannot delete batch ${batch.batchNumber}: referenced by ${totalRefs} historical record(s) (productions=${prodCount + prodAllocCount}, sales=${soiCount + salesAllocCount}, ledger=${ledgerCount}). Historical batches are protected to preserve inventory traceability.`,
        'BATCH_IN_USE'
      );
    }

    await InventoryLedgerService.writeAuditLog(tx, {
      userId: userId ?? null,
      action: 'DELETE_BATCH',
      entity: 'Batch',
      entityId: batch.id,
      oldData: { batchNumber: batch.batchNumber, waxStock: batch.waxStock, producedQty: batch.producedQty },
      newData: null,
    });

    await tx.batch.delete({ where: { id: batchId } });
    return { deletedId: batchId, batchNumber: batch.batchNumber };
  }
}
