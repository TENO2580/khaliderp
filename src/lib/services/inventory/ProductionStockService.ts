import { BatchFifoAllocator } from './BatchFifoAllocator';
import { ConflictError, InsufficientStockError, InventoryError } from './errors';
import { DbTx, InventoryLedgerService } from './InventoryLedgerService';
import { allocateFifoSlices, deriveBatchStatus, FIFO_EPSILON, round2, round4, splitProportional } from './math';

export interface CreateProductionInput {
  productionNumber: string;
  date?: Date;
  preferredBatchId?: string | null;
  operatorId: string;
  shift?: string;
  waxUsed: number;
  quantityProduced: number;
  sellingPrice?: number;
  notes?: string | null;
  requestId?: string | null;
}

export class ProductionStockService {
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
   * Create a multi-batch FIFO production run atomically with exact ProductionBatchAllocation rows
   * and InventoryLedger entries for both wax consumption and candle output.
   */
  static async createProductionRun(tx: DbTx, input: CreateProductionInput) {
    if (input.requestId) {
      const existingByReq = await tx.production.findUnique({
        where: { requestId: input.requestId },
        include: { batch: true, operator: true, batchAllocations: true },
      });
      if (existingByReq) {
        return { deduplicated: true, production: existingByReq };
      }
    }

    const waxNum = round4(input.waxUsed);
    const outputQty = round4(input.quantityProduced);
    if (waxNum <= 0 || outputQty < 0) {
      throw new InventoryError('waxUsed must be positive and quantityProduced cannot be negative', 400);
    }

    const preferredId =
      input.preferredBatchId && input.preferredBatchId !== 'FIFO' ? input.preferredBatchId : null;

    const lockedWaxBatches = await BatchFifoAllocator.lockEligibleWaxBatches(tx, preferredId);
    const { slices: waxSlices, shortfallQty } = allocateFifoSlices(
      lockedWaxBatches.map((b) => ({
        id: b.id,
        batchNumber: b.batchNumber,
        availableQty: round4(b.waxStock),
        purchaseDate: b.purchaseDate,
        createdAt: b.createdAt,
      })),
      waxNum
    );

    if (shortfallQty > FIFO_EPSILON || waxSlices.length === 0) {
      const availTotal = round4(lockedWaxBatches.reduce((s, b) => s + round4(b.waxStock), 0));
      throw new InsufficientStockError(
        `Insufficient wax stock. Trying to use ${waxNum} KG but only ${availTotal} KG available across active batches.`
      );
    }

    const waxMaterial = await this.lockWaxMaterial(tx);
    const producedShares = splitProportional(
      waxSlices.map((s) => s.takeQty),
      outputQty
    );

    const primaryBatchId = waxSlices[0].batchId;
    const batchById = new Map(lockedWaxBatches.map((b) => [b.id, b]));
    const primaryBatch = batchById.get(primaryBatchId)!;

    // Calculate weighted actual wax cost across consumed batches
    const weightedWaxCost = round2(
      waxSlices.reduce((sum, s) => {
        const rate = Number(batchById.get(s.batchId)?.waxRate || primaryBatch.waxRate || 85);
        return sum + s.takeQty * rate;
      }, 0)
    );
    const costPerKg = waxNum > 0 ? round2(weightedWaxCost / waxNum) : 0;
    const sellingPrice = Number(input.sellingPrice || 0);
    const totalRevenue = round2(outputQty * sellingPrice);
    const profit = round2(totalRevenue - weightedWaxCost);
    const margin = totalRevenue > 0 ? (profit / totalRevenue) * 100 : 0;

    const production = await tx.production.create({
      data: {
        productionNumber: input.productionNumber,
        date: input.date ?? new Date(),
        batchId: primaryBatchId,
        operatorId: input.operatorId,
        shift: input.shift === 'NIGHT' ? 'NIGHT' : 'DAY',
        verificationStatus: 'VERIFIED_EXACT',
        physicalOutputStatus: 'VERIFIED',
        requestId: input.requestId ?? null,
        stockVersion: 1,
        waxUsed: waxNum,
        totalCost: weightedWaxCost,
        quantityProduced: outputQty,
        costPerKg,
        sellingPrice,
        profit,
        margin,
        notes:
          input.notes ||
          (waxSlices.length > 1
            ? `Wax deducted & candles added across ${waxSlices.length} FIFO batches`
            : undefined),
      },
    });

    for (let i = 0; i < waxSlices.length; i++) {
      const slice = waxSlices[i];
      const producedShare = producedShares[i];
      const batch = batchById.get(slice.batchId)!;

      const beforeWax = round4(batch.waxStock);
      const afterWax = round4(beforeWax - slice.takeQty);
      const nextProduced = round4(batch.producedQty + producedShare);
      const nextDerived = deriveBatchStatus({
        producedQty: nextProduced,
        withinBatchSoldKg: batch.soldQty,
        excessOversellKg: 0, // computed accurately if any below via recompute
        waxStock: afterWax,
        currentStatus: batch.status,
      });

      await tx.productionBatchAllocation.create({
        data: {
          productionId: production.id,
          batchId: slice.batchId,
          allocationMode: 'EXACT',
          waxUsedKg: slice.takeQty,
          qtyProducedKg: producedShare,
          isExactSplit: true,
          evidenceNote: `FIFO wax slice (${slice.takeQty} KG wax -> ${producedShare} KG candles)`,
        },
      });

      await tx.batch.update({
        where: { id: slice.batchId },
        data: {
          waxStock: afterWax,
          producedQty: nextProduced,
          remainingQty: nextDerived.signedRemainingKg,
          status: nextDerived.status,
          version: { increment: 1 },
        },
      });

      // Re-run full signed candle projection in case batch had prior excess oversell discrepancies
      await BatchFifoAllocator.recomputeCandleProjection(tx, slice.batchId);

      await InventoryLedgerService.append(tx, {
        idempotencyKey: `WAX_OUT:PROD:${production.id}:B:${slice.batchId}:v1`,
        itemType: 'RAW_WAX',
        eventType: 'WAX_PRODUCTION_OUT',
        direction: 'OUT',
        quantity: slice.takeQty,
        beforeQty: beforeWax,
        afterQty: afterWax,
        batchId: slice.batchId,
        productionId: production.id,
        referenceProdNumber: production.productionNumber,
        createdBy: input.operatorId,
        notes: `FIFO wax deducted for ${production.productionNumber}`,
      });

      if (producedShare > FIFO_EPSILON) {
        await InventoryLedgerService.append(tx, {
          idempotencyKey: `CANDLE_IN:PROD:${production.id}:B:${slice.batchId}:v1`,
          itemType: 'FINISHED_CANDLE',
          eventType: 'CANDLE_PRODUCTION_IN',
          direction: 'IN',
          quantity: producedShare,
          beforeQty: round4(batch.producedQty),
          afterQty: nextProduced,
          batchId: slice.batchId,
          productionId: production.id,
          referenceProdNumber: production.productionNumber,
          createdBy: input.operatorId,
          notes: `Candles produced in ${production.productionNumber}`,
        });
      }
    }

    if (waxMaterial) {
      const beforeRm = round4(waxMaterial.currentStock);
      const afterRm = round4(beforeRm - waxNum);
      await tx.rawMaterial.update({
        where: { id: waxMaterial.id },
        data: { currentStock: afterRm },
      });
      await InventoryLedgerService.append(tx, {
        idempotencyKey: `WAX_RM_OUT:PROD:${production.id}:v1`,
        itemType: 'RAW_WAX',
        eventType: 'WAX_PRODUCTION_OUT',
        direction: 'OUT',
        quantity: waxNum,
        beforeQty: beforeRm,
        afterQty: afterRm,
        rawMaterialId: waxMaterial.id,
        productionId: production.id,
        referenceProdNumber: production.productionNumber,
        createdBy: input.operatorId,
        notes: `Raw wax pool decremented once for ${production.productionNumber}`,
      });
    }

    await InventoryLedgerService.writeAuditLog(tx, {
      userId: input.operatorId,
      action: 'CREATE_PRODUCTION',
      entity: 'Production',
      entityId: production.id,
      newData: {
        productionNumber: production.productionNumber,
        waxUsed: waxNum,
        quantityProduced: outputQty,
        slices: waxSlices.map((s, idx) => ({
          batchId: s.batchId,
          batchNumber: s.batchNumber,
          waxUsedKg: s.takeQty,
          qtyProducedKg: producedShares[idx],
        })),
      },
    });

    const fullProd = await tx.production.findUnique({
      where: { id: production.id },
      include: { batch: true, operator: true, batchAllocations: true },
    });

    return { deduplicated: false, production: fullProd };
  }

  /**
   * Reverse all multi-batch slices of a production run atomically before deletion or full re-allocation.
   * Blocks removal if any batch's produced candles have already been sold (prevents producedQty < soldQty).
   */
  static async deleteProductionRun(tx: DbTx, productionId: string, userId?: string | null) {
    await tx.$queryRaw`SELECT id FROM "productions" WHERE id = ${productionId} FOR UPDATE`;

    const existing = await tx.production.findUnique({
      where: { id: productionId },
      include: { batchAllocations: true },
    });
    if (!existing) {
      throw new InventoryError('Production run not found', 404, 'PRODUCTION_NOT_FOUND');
    }

    const batchIds = [
      ...new Set(
        [existing.batchId, ...existing.batchAllocations.map((a: any) => a.batchId)].filter(Boolean)
      ),
    ] as string[];
    const lockedBatches = await BatchFifoAllocator.lockBatchesByIds(tx, batchIds);
    const waxMaterial = await this.lockWaxMaterial(tx);

    // Determine exact slices to revert: exact slices in ProductionBatchAllocation or primary batch fallback
    const exactAllocs = existing.batchAllocations.filter(
      (a: any) => a.isExactSplit && a.batchId && (a.waxUsedKg !== null || a.qtyProducedKg !== null)
    );

    const revertSlices: { batchId: string; waxKg: number; producedKg: number }[] =
      exactAllocs.length > 0
        ? exactAllocs.map((a: any) => ({
            batchId: a.batchId,
            waxKg: round4(a.waxUsedKg ?? 0),
            producedKg: round4(a.qtyProducedKg ?? 0),
          }))
        : existing.batchId
        ? [{ batchId: existing.batchId, waxKg: round4(existing.waxUsed), producedKg: round4(existing.quantityProduced) }]
        : [];

    const nextVersion = existing.stockVersion + 1;

    // Sold-candles guard: prevent shrinking producedQty below soldQty on ANY batch
    for (const s of revertSlices) {
      const b = lockedBatches.get(s.batchId);
      if (!b) continue;
      if (round4(b.producedQty - s.producedKg) < round4(b.soldQty) - FIFO_EPSILON) {
        throw new ConflictError(
          `Cannot revert ${existing.productionNumber}: ${b.batchNumber} would drop below already-sold candles (produced after revert=${round4(b.producedQty - s.producedKg)} KG < sold=${b.soldQty} KG).`
        );
      }
    }

    for (const s of revertSlices) {
      const b = lockedBatches.get(s.batchId);
      if (!b) continue;
      const beforeWax = round4(b.waxStock);
      const afterWax = round4(beforeWax + s.waxKg);
      const nextProduced = Math.max(0, round4(b.producedQty - s.producedKg));

      await tx.batch.update({
        where: { id: b.id },
        data: {
          waxStock: afterWax,
          producedQty: nextProduced,
          version: { increment: 1 },
        },
      });
      await BatchFifoAllocator.recomputeCandleProjection(tx, b.id);

      if (s.waxKg > FIFO_EPSILON) {
        await InventoryLedgerService.append(tx, {
          idempotencyKey: `PROD_REVERT_WAX:${existing.id}:B:${b.id}:v${nextVersion}`,
          itemType: 'RAW_WAX',
          eventType: 'PRODUCTION_REVERT_IN',
          direction: 'IN',
          quantity: s.waxKg,
          beforeQty: beforeWax,
          afterQty: afterWax,
          batchId: b.id,
          productionId: existing.id,
          referenceProdNumber: existing.productionNumber,
          createdBy: userId ?? null,
          notes: `Wax restored on deletion of ${existing.productionNumber}`,
        });
      }

      if (s.producedKg > FIFO_EPSILON) {
        await InventoryLedgerService.append(tx, {
          idempotencyKey: `PROD_REVERT_CANDLE:${existing.id}:B:${b.id}:v${nextVersion}`,
          itemType: 'FINISHED_CANDLE',
          eventType: 'PRODUCTION_REVERT_OUT',
          direction: 'OUT',
          quantity: s.producedKg,
          beforeQty: round4(b.producedQty),
          afterQty: nextProduced,
          batchId: b.id,
          productionId: existing.id,
          referenceProdNumber: existing.productionNumber,
          createdBy: userId ?? null,
          notes: `Candle output removed on deletion of ${existing.productionNumber}`,
        });
      }
    }

    if (waxMaterial && existing.waxUsed > FIFO_EPSILON) {
      const beforeRm = round4(waxMaterial.currentStock);
      const afterRm = round4(beforeRm + existing.waxUsed);
      await tx.rawMaterial.update({
        where: { id: waxMaterial.id },
        data: { currentStock: afterRm },
      });
      await InventoryLedgerService.append(tx, {
        idempotencyKey: `PROD_REVERT_RM_WAX:${existing.id}:v${nextVersion}`,
        itemType: 'RAW_WAX',
        eventType: 'PRODUCTION_REVERT_IN',
        direction: 'IN',
        quantity: round4(existing.waxUsed),
        beforeQty: beforeRm,
        afterQty: afterRm,
        rawMaterialId: waxMaterial.id,
        productionId: existing.id,
        referenceProdNumber: existing.productionNumber,
        createdBy: userId ?? null,
        notes: `Raw wax pool restored on deletion of ${existing.productionNumber}`,
      });
    }

    await InventoryLedgerService.writeAuditLog(tx, {
      userId: userId ?? null,
      action: 'DELETE_PRODUCTION',
      entity: 'Production',
      entityId: existing.id,
      oldData: {
        productionNumber: existing.productionNumber,
        waxUsed: existing.waxUsed,
        quantityProduced: existing.quantityProduced,
        revertedSlices: revertSlices,
      },
      newData: null,
    });

    await tx.production.delete({ where: { id: productionId } });
    return { deletedId: productionId, revertedSlices: revertSlices };
  }

  /**
   * Update a Production run atomically by computing exact delta or re-allocating multi-batch slices.
   * Respects actual batch waxRate and sold-candle constraints.
   */
  static async updateProductionRun(
    tx: DbTx,
    params: {
      productionId: string;
      userId?: string | null;
      date?: Date;
      shift?: string;
      waxUsed?: number;
      quantityProduced?: number;
      sellingPrice?: number;
      notes?: string | null;
    }
  ) {
    await tx.$queryRaw`SELECT id FROM "productions" WHERE id = ${params.productionId} FOR UPDATE`;
    const existing = await tx.production.findUnique({
      where: { id: params.productionId },
      include: { batchAllocations: true },
    });
    if (!existing) throw new InventoryError('Production run not found', 404);

    if (existing.verificationStatus === 'HISTORICAL_RECORDED_UNVERIFIED' && (params.waxUsed !== undefined || params.quantityProduced !== undefined)) {
      throw new ConflictError(
        `${existing.productionNumber} is marked HISTORICAL_RECORDED_UNVERIFIED without an exact per-batch split. Post an explicit adjustment instead of mutating unverified historical quantities.`
      );
    }

    const newWax = params.waxUsed !== undefined ? round4(params.waxUsed) : round4(existing.waxUsed);
    const newOut =
      params.quantityProduced !== undefined ? round4(params.quantityProduced) : round4(existing.quantityProduced);
    if (newWax < 0 || newOut < 0) throw new InventoryError('Negative values are not allowed', 400);

    const nextVersion = existing.stockVersion + 1;
    const exactAllocs = existing.batchAllocations.filter((a: any) => a.isExactSplit && a.batchId);

    const deltaWax = round4(newWax - existing.waxUsed);
    const deltaOut = round4(newOut - existing.quantityProduced);

    if (Math.abs(deltaWax) > FIFO_EPSILON || Math.abs(deltaOut) > FIFO_EPSILON) {
      const targetBatchIds = exactAllocs.map((a: any) => a.batchId);
      if (targetBatchIds.length === 0 && existing.batchId) targetBatchIds.push(existing.batchId);
      const lockedBatches = await BatchFifoAllocator.lockBatchesByIds(tx, targetBatchIds);
      const waxMaterial = await this.lockWaxMaterial(tx);

      if (exactAllocs.length === 1 || (exactAllocs.length === 0 && existing.batchId)) {
        const bId = exactAllocs[0]?.batchId || existing.batchId!;
        const b = lockedBatches.get(bId);
        if (!b) throw new InventoryError('Linked batch not found', 404);

        if (deltaWax > 0 && round4(b.waxStock) < deltaWax - FIFO_EPSILON) {
          throw new InsufficientStockError(
            `Insufficient wax on ${b.batchNumber} for edit increase (+${deltaWax} KG needed, ${b.waxStock} KG available)`
          );
        }
        const nextProduced = round4(b.producedQty + deltaOut);
        if (nextProduced < round4(b.soldQty) - FIFO_EPSILON) {
          throw new ConflictError(
            `Cannot reduce output on ${b.batchNumber} below already sold (${b.soldQty} KG).`
          );
        }

        const nextWax = round4(b.waxStock - deltaWax);
        await tx.batch.update({
          where: { id: b.id },
          data: {
            waxStock: nextWax,
            producedQty: nextProduced,
            version: { increment: 1 },
          },
        });
        await BatchFifoAllocator.recomputeCandleProjection(tx, b.id);

        if (exactAllocs[0]) {
          await tx.productionBatchAllocation.update({
            where: { id: exactAllocs[0].id },
            data: { waxUsedKg: newWax, qtyProducedKg: newOut },
          });
        }

        if (Math.abs(deltaWax) > FIFO_EPSILON) {
          await InventoryLedgerService.append(tx, {
            idempotencyKey: `PROD_EDIT_WAX:${existing.id}:B:${b.id}:v${nextVersion}`,
            itemType: 'RAW_WAX',
            eventType: deltaWax > 0 ? 'WAX_PRODUCTION_OUT' : 'PRODUCTION_REVERT_IN',
            direction: deltaWax > 0 ? 'OUT' : 'IN',
            quantity: Math.abs(deltaWax),
            beforeQty: round4(b.waxStock),
            afterQty: nextWax,
            batchId: b.id,
            productionId: existing.id,
            referenceProdNumber: existing.productionNumber,
            createdBy: params.userId ?? null,
          });
        }
        if (Math.abs(deltaOut) > FIFO_EPSILON) {
          await InventoryLedgerService.append(tx, {
            idempotencyKey: `PROD_EDIT_CANDLE:${existing.id}:B:${b.id}:v${nextVersion}`,
            itemType: 'FINISHED_CANDLE',
            eventType: deltaOut > 0 ? 'CANDLE_PRODUCTION_IN' : 'PRODUCTION_REVERT_OUT',
            direction: deltaOut > 0 ? 'IN' : 'OUT',
            quantity: Math.abs(deltaOut),
            beforeQty: round4(b.producedQty),
            afterQty: nextProduced,
            batchId: b.id,
            productionId: existing.id,
            referenceProdNumber: existing.productionNumber,
            createdBy: params.userId ?? null,
          });
        }
      } else if (exactAllocs.length > 1) {
        // Proportionally adjust across existing slices on multi-batch run
        const allocWaxDeltas = splitProportional(
          exactAllocs.map((a: any) => Number(a.waxUsedKg || 0)),
          deltaWax
        );
        const allocOutDeltas = splitProportional(
          exactAllocs.map((a: any) => Number(a.qtyProducedKg || 0)),
          deltaOut
        );

        for (let i = 0; i < exactAllocs.length; i++) {
          const alloc = exactAllocs[i];
          const b = lockedBatches.get(alloc.batchId)!;
          const dw = allocWaxDeltas[i];
          const dout = allocOutDeltas[i];
          if (dw > 0 && round4(b.waxStock) < dw - FIFO_EPSILON) {
            throw new InsufficientStockError(`Insufficient wax on ${b.batchNumber} for edit increase`);
          }
          const nextProduced = round4(b.producedQty + dout);
          if (nextProduced < round4(b.soldQty) - FIFO_EPSILON) {
            throw new ConflictError(`Cannot reduce ${b.batchNumber} output below sold quantity`);
          }
          const nextWax = round4(b.waxStock - dw);
          await tx.batch.update({
            where: { id: b.id },
            data: { waxStock: nextWax, producedQty: nextProduced, version: { increment: 1 } },
          });
          await BatchFifoAllocator.recomputeCandleProjection(tx, b.id);
          await tx.productionBatchAllocation.update({
            where: { id: alloc.id },
            data: {
              waxUsedKg: round4(Number(alloc.waxUsedKg || 0) + dw),
              qtyProducedKg: round4(Number(alloc.qtyProducedKg || 0) + dout),
            },
          });
        }
      }

      if (waxMaterial && Math.abs(deltaWax) > FIFO_EPSILON) {
        const beforeRm = round4(waxMaterial.currentStock);
        const afterRm = round4(beforeRm - deltaWax);
        await tx.rawMaterial.update({ where: { id: waxMaterial.id }, data: { currentStock: afterRm } });
        await InventoryLedgerService.append(tx, {
          idempotencyKey: `PROD_EDIT_RM:${existing.id}:v${nextVersion}`,
          itemType: 'RAW_WAX',
          eventType: deltaWax > 0 ? 'WAX_PRODUCTION_OUT' : 'PRODUCTION_REVERT_IN',
          direction: deltaWax > 0 ? 'OUT' : 'IN',
          quantity: Math.abs(deltaWax),
          beforeQty: beforeRm,
          afterQty: afterRm,
          rawMaterialId: waxMaterial.id,
          productionId: existing.id,
          referenceProdNumber: existing.productionNumber,
          createdBy: params.userId ?? null,
        });
      }
    }

    const firstBatch = existing.batchId
      ? await tx.batch.findUnique({ where: { id: existing.batchId }, select: { waxRate: true } })
      : null;
    const rate = Number(firstBatch?.waxRate || existing.costPerKg || 85);
    const totalCost = round2(newWax * rate);
    const sellingPrice = params.sellingPrice !== undefined ? Number(params.sellingPrice) : existing.sellingPrice;
    const revenue = round2(newOut * sellingPrice);
    const profit = round2(revenue - totalCost);
    const margin = revenue > 0 ? (profit / revenue) * 100 : 0;

    const updated = await tx.production.update({
      where: { id: existing.id },
      data: {
        date: params.date ?? existing.date,
        shift: params.shift === 'NIGHT' ? 'NIGHT' : params.shift ? 'DAY' : existing.shift,
        stockVersion: nextVersion,
        waxUsed: newWax,
        totalCost,
        quantityProduced: newOut,
        costPerKg: newWax > 0 ? round2(totalCost / newWax) : 0,
        sellingPrice,
        profit,
        margin,
        notes: params.notes !== undefined ? params.notes : existing.notes,
      },
      include: { batch: true, operator: true, batchAllocations: true },
    });

    await InventoryLedgerService.writeAuditLog(tx, {
      userId: params.userId ?? null,
      action: 'UPDATE_PRODUCTION',
      entity: 'Production',
      entityId: existing.id,
      oldData: { waxUsed: existing.waxUsed, quantityProduced: existing.quantityProduced },
      newData: { waxUsed: newWax, quantityProduced: newOut, deltaWax, deltaOut },
    });

    return updated;
  }
}
