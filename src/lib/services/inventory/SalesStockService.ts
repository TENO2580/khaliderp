import type { LedgerEventType, OrderStatus } from '@prisma/client';
import { BatchFifoAllocator, LockedBatchRow } from './BatchFifoAllocator';
import { ConflictError, InsufficientStockError, InventoryError } from './errors';
import { DbTx, InventoryLedgerService } from './InventoryLedgerService';
import { allocateFifoSlices, computeTargetActiveKgForItem, FIFO_EPSILON, isInactiveOrderStatus, round2, round4 } from './math';

export interface CreateSaleItemInput {
  productId: string;
  quantity: number;
  weightPerUnit?: number;
  unitPrice: number;
  discount?: number;
  preferredBatchIds?: string[];
}

export interface CreateSaleOrderInput {
  orderNumber: string;
  customerId: string;
  orderDate?: Date;
  deliveryDate?: Date | null;
  status?: OrderStatus;
  paymentMethod?: string;
  paidAmount?: number;
  discount?: number;
  transportCharge?: number;
  notesObj?: Record<string, any> | null;
  notesRaw?: string | null;
  requestId?: string | null;
  createdBy?: string | null;
  createdByName?: string | null;
  items: CreateSaleItemInput[];
}

async function lockAllRelevantBatches(tx: DbTx, extraBatchIds: string[] = []): Promise<LockedBatchRow[]> {
  const uniqueExtras = [...new Set(extraBatchIds.filter(Boolean))];
  if (uniqueExtras.length > 0) {
    return tx.$queryRaw`
      SELECT id, "batchNumber", "productId", "purchaseDate", "createdAt",
             "waxInitialQty", "waxRate", "waxStock", "producedQty", "soldQty", "remainingQty",
             status::text as status, "isArchived"
      FROM "batches"
      WHERE ("isArchived" = false OR id = ANY(${uniqueExtras}::text[]))
      ORDER BY "id" ASC
      FOR UPDATE
    `;
  }
  return tx.$queryRaw`
    SELECT id, "batchNumber", "productId", "purchaseDate", "createdAt",
           "waxInitialQty", "waxRate", "waxStock", "producedQty", "soldQty", "remainingQty",
           status::text as status, "isArchived"
    FROM "batches"
    WHERE "isArchived" = false
    ORDER BY "id" ASC
    FOR UPDATE
  `;
}

function sortLockedForFifo(rows: LockedBatchRow[], preferredIds: string[] = [], productId?: string | null): LockedBatchRow[] {
  const prefMap = new Map<string, number>();
  preferredIds.forEach((id, i) => {
    if (id && !prefMap.has(id)) prefMap.set(id, i);
  });

  return rows
    .filter((b) => {
      if (b.isArchived) return false;
      if (round4(b.remainingQty) <= FIFO_EPSILON) return false;
      return prefMap.has(b.id) || !productId || b.productId === productId || b.productId === null;
    })
    .sort((a, b) => {
      const pa = prefMap.has(a.id) ? prefMap.get(a.id)! : Number.MAX_SAFE_INTEGER;
      const pb = prefMap.has(b.id) ? prefMap.get(b.id)! : Number.MAX_SAFE_INTEGER;
      if (pa !== pb) return pa - pb;
      const pd = new Date(a.purchaseDate).getTime() - new Date(b.purchaseDate).getTime();
      if (pd !== 0) return pd;
      const cd = new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
      if (cd !== 0) return cd;
      return a.id.localeCompare(b.id);
    });
}

export class SalesStockService {
  /**
   * Compute next numeric sequence safely for prefixed order numbers (immune to lexicographic/test-prefix traps).
   */
  static async getNextOrderSequence(db: DbTx, prefix = 'SO-2026-'): Promise<number> {
    const rows: { orderNumber: string }[] = await db.salesOrder.findMany({
      where: { orderNumber: { startsWith: prefix } },
      select: { orderNumber: true },
    });
    let maxNum = 0;
    for (const r of rows) {
      const suffix = r.orderNumber.slice(prefix.length);
      if (/^\d+$/.test(suffix)) {
        const n = parseInt(suffix, 10);
        if (n > maxNum) maxNum = n;
      }
    }
    return maxNum + 1;
  }

  /**
   * Create a SalesOrder, allocate FIFO candle batches atomically, record SalesOrderBatchAllocation,
   * append immutable InventoryLedger entries, update Batch projections, and write AuditLog in tx.
   */
  static async createSalesOrder(tx: DbTx, input: CreateSaleOrderInput) {
    if (input.requestId) {
      const existingByReq = await tx.salesOrder.findUnique({
        where: { requestId: input.requestId },
        include: { customer: true, items: { include: { batch: true, product: true } }, batchAllocations: true },
      });
      if (existingByReq) {
        return { deduplicated: true, order: existingByReq };
      }
    }

    const orderStatus = (input.status || 'PENDING') as OrderStatus;
    const isInactive = isInactiveOrderStatus(orderStatus);

    const lockedBatches = await lockAllRelevantBatches(tx);
    const inMemoryRemaining = new Map<string, number>(
      lockedBatches.map((b) => [b.id, round4(b.remainingQty)])
    );
    const batchMap = new Map<string, LockedBatchRow>(lockedBatches.map((b) => [b.id, b]));

    const preparedItems: {
      productId: string;
      batchId: string | null;
      quantity: number;
      weightPerUnit: number;
      totalWeightKg: number;
      unitPrice: number;
      discount: number;
      amount: number;
      slices: { batchId: string; batchNumber: string; takeKg: number; takeUnits: number }[];
    }[] = [];

    let subtotal = 0;

    for (const rawItem of input.items) {
      const qtyUnits = Number(rawItem.quantity);
      const wpu = Number(rawItem.weightPerUnit) > 0 ? Number(rawItem.weightPerUnit) : 1;
      const requiredKg = round4(qtyUnits * wpu);
      if (qtyUnits <= 0 || requiredKg <= 0) {
        throw new InventoryError('Sales order item quantity must be greater than zero', 400);
      }

      const itemDiscount = Number(rawItem.discount || 0);
      const discountPerUnit = itemDiscount / qtyUnits;

      if (isInactive) {
        const amount = round2(qtyUnits * Number(rawItem.unitPrice) - itemDiscount);
        subtotal = round2(subtotal + amount);
        preparedItems.push({
          productId: rawItem.productId,
          batchId: null,
          quantity: qtyUnits,
          weightPerUnit: wpu,
          totalWeightKg: requiredKg,
          unitPrice: Number(rawItem.unitPrice),
          discount: itemDiscount,
          amount,
          slices: [],
        });
        continue;
      }

      const candidates = sortLockedForFifo(
        lockedBatches.map((b) => ({ ...b, remainingQty: inMemoryRemaining.get(b.id) ?? 0 })),
        rawItem.preferredBatchIds || [],
        rawItem.productId
      );

      const { slices, shortfallQty } = allocateFifoSlices(
        candidates.map((c) => ({
          id: c.id,
          batchNumber: c.batchNumber,
          availableQty: inMemoryRemaining.get(c.id) ?? 0,
          purchaseDate: c.purchaseDate,
          createdAt: c.createdAt,
        })),
        requiredKg
      );

      if (shortfallQty > FIFO_EPSILON) {
        const totalAvail = round4(candidates.reduce((s, c) => s + (inMemoryRemaining.get(c.id) ?? 0), 0));
        throw new InsufficientStockError(
          `Insufficient stock in batches for product ${rawItem.productId}. Requested ${requiredKg} KG, available ${totalAvail} KG (short by ${shortfallQty} KG).`
        );
      }

      let allocatedUnitsAccum = 0;
      for (let i = 0; i < slices.length; i++) {
        const slice = slices[i];
        inMemoryRemaining.set(slice.batchId, round4((inMemoryRemaining.get(slice.batchId) ?? 0) - slice.takeQty));
        const takeUnits =
          i === slices.length - 1
            ? round4(qtyUnits - allocatedUnitsAccum)
            : round4(slice.takeQty / wpu);
        allocatedUnitsAccum = round4(allocatedUnitsAccum + takeUnits);
        const splitDiscount = round2(discountPerUnit * takeUnits);
        const itemAmount = round2(takeUnits * Number(rawItem.unitPrice) - splitDiscount);
        subtotal = round2(subtotal + itemAmount);

        preparedItems.push({
          productId: rawItem.productId,
          batchId: slice.batchId,
          quantity: takeUnits,
          weightPerUnit: wpu,
          totalWeightKg: slice.takeQty,
          unitPrice: Number(rawItem.unitPrice),
          discount: splitDiscount,
          amount: itemAmount,
          slices: [
            {
              batchId: slice.batchId,
              batchNumber: slice.batchNumber,
              takeKg: slice.takeQty,
              takeUnits,
            },
          ],
        });
      }
    }

    const totalDiscount = Number(input.discount || 0);
    const transportCharge = Number(input.transportCharge || 0);
    const totalAmount = round2(subtotal + transportCharge - totalDiscount);
    const pm = input.paymentMethod || 'CREDIT';
    const paidAmount = pm === 'CREDIT' ? round2(Number(input.paidAmount || 0)) : totalAmount;
    const outstanding = pm === 'CREDIT' ? Math.max(0, round2(totalAmount - paidAmount)) : 0;

    const finalNotes =
      input.notesObj !== undefined && input.notesObj !== null
        ? JSON.stringify(input.notesObj)
        : input.notesRaw ?? undefined;

    const order = await tx.salesOrder.create({
      data: {
        orderNumber: input.orderNumber,
        customerId: input.customerId,
        orderDate: input.orderDate ?? new Date(),
        deliveryDate: input.deliveryDate !== undefined ? input.deliveryDate : undefined,
        status: orderStatus,
        stockVersion: 1,
        requestId: input.requestId ?? null,
        subtotal,
        totalGst: 0,
        cgst: 0,
        sgst: 0,
        igst: 0,
        discount: totalDiscount,
        transportCharge,
        totalAmount,
        revenue: totalAmount,
        paidAmount,
        creditAmount: outstanding,
        outstanding,
        paymentMethod: pm as any,
        notes: finalNotes,
        createdBy: input.createdBy || input.createdByName || null,
        items: {
          create: preparedItems.map((pi) => ({
            productId: pi.productId,
            batchId: pi.batchId,
            quantity: pi.quantity,
            weightPerUnit: pi.weightPerUnit,
            totalWeightKg: pi.totalWeightKg,
            returnedQty: isInactive && orderStatus === 'RETURNED' ? pi.quantity : 0,
            unitPrice: pi.unitPrice,
            discount: pi.discount,
            gstRate: 0,
            gstAmount: 0,
            amount: pi.amount,
          })),
        },
      },
      include: { customer: true, items: { include: { batch: true, product: true } } },
    });

    const touchedBatches = new Set<string>();
    const ledgerKeyPrefix = `CANDLE_SALE:SO:${order.id}`;

    for (let idx = 0; idx < order.items.length; idx++) {
      const createdItem = order.items[idx];
      const prep = preparedItems[idx];
      if (!prep || prep.slices.length === 0) continue;

      for (const s of prep.slices) {
        touchedBatches.add(s.batchId);
        const batchSnap = batchMap.get(s.batchId)!;
        const beforeRem = round4(batchSnap.remainingQty);
        const afterRem = round4(beforeRem - s.takeKg);
        batchSnap.remainingQty = afterRem;

        await tx.salesOrderBatchAllocation.create({
          data: {
            salesOrderId: order.id,
            salesOrderItemId: createdItem.id,
            batchId: s.batchId,
            intendedBatchId: s.batchId,
            allocationStatus: 'MATCHED_WITHIN_CAPACITY',
            weightPerUnit: prep.weightPerUnit,
            allocatedUnits: s.takeUnits,
            allocatedWeightKg: s.takeKg,
            restoredWeightKg: 0,
            notes: `FIFO allocation from ${s.batchNumber}`,
          },
        });

        await InventoryLedgerService.append(tx, {
          idempotencyKey: `${ledgerKeyPrefix}:ITEM:${createdItem.id}:B:${s.batchId}:v1`,
          itemType: 'FINISHED_CANDLE',
          eventType: 'CANDLE_SALE_OUT',
          direction: 'OUT',
          quantity: s.takeKg,
          beforeQty: beforeRem,
          afterQty: afterRem,
          isDiscrepancy: false,
          batchId: s.batchId,
          intendedBatchId: s.batchId,
          salesOrderId: order.id,
          salesOrderItemId: createdItem.id,
          referenceOrderNumber: order.orderNumber,
          createdBy: input.createdBy ?? null,
          notes: `Sales deduction for ${order.orderNumber} (${s.takeUnits} units × ${prep.weightPerUnit} KG)`,
        });
      }
    }

    if (input.customerId) {
      await tx.customer.update({
        where: { id: input.customerId },
        data: { lastPurchaseDate: input.orderDate ?? new Date() },
      });
    }

    for (const bId of touchedBatches) {
      await BatchFifoAllocator.recomputeCandleProjection(tx, bId);
    }

    await InventoryLedgerService.writeAuditLog(tx, {
      userId: input.createdBy ?? null,
      action: 'CREATE_SALE',
      entity: 'SalesOrder',
      entityId: order.id,
      newData: {
        orderNumber: order.orderNumber,
        status: order.status,
        totalAmount: order.totalAmount,
        items: order.items.map((it: any) => ({
          id: it.id,
          batchId: it.batchId,
          quantity: it.quantity,
          weightPerUnit: it.weightPerUnit,
          totalWeightKg: it.totalWeightKg,
        })),
      },
    });

    return { deduplicated: false, order };
  }

  /**
   * Update an existing SalesOrder safely via delta state machine.
   * Supports status transitions (DELIVERED/CANCELLED/RETURNED/PARTIALLY_RETURNED),
   * partial returns, simultaneous quantity & weightPerUnit edits, and reactivation.
   * Prevents double restoration: identical or repeated inactive states produce deltaKg === 0 (no-op).
   */
  static async updateSalesOrder(
    tx: DbTx,
    params: {
      orderId: string;
      userId?: string | null;
      orderDate?: Date;
      deliveryDate?: Date | null;
      status?: OrderStatus;
      quantity?: number;
      weightPerUnit?: number;
      returnedQty?: number;
      totalAmount?: number;
      outstanding?: number;
      paidAmount?: number;
      creditAmount?: number;
      paymentMethod?: string;
      notes?: Record<string, any> | string | null;
    }
  ) {
    // 1. Lock order row
    await tx.$queryRaw`SELECT id FROM "sales_orders" WHERE id = ${params.orderId} FOR UPDATE`;

    const existingOrder = await tx.salesOrder.findUnique({
      where: { id: params.orderId },
      include: {
        items: { orderBy: { createdAt: 'asc' } },
        batchAllocations: { orderBy: { createdAt: 'asc' } },
      },
    });
    if (!existingOrder) {
      throw new InventoryError('Order not found', 404, 'ORDER_NOT_FOUND');
    }

    const oldBatchIds: string[] = [];
    for (const it of existingOrder.items) if (it.batchId) oldBatchIds.push(it.batchId);
    for (const al of existingOrder.batchAllocations) {
      if (al.batchId) oldBatchIds.push(al.batchId);
      if (al.intendedBatchId) oldBatchIds.push(al.intendedBatchId);
    }

    const lockedBatches = await lockAllRelevantBatches(tx, oldBatchIds);
    const batchMap = new Map<string, LockedBatchRow>(lockedBatches.map((b) => [b.id, b]));
    const touchedBatches = new Set<string>();

    const parsedOldNotes =
      typeof existingOrder.notes === 'string' && existingOrder.notes
        ? (() => {
            try {
              return JSON.parse(existingOrder.notes);
            } catch {
              return {};
            }
          })()
        : existingOrder.notes || {};

    const oldTotalUnits = round4(
      existingOrder.items.reduce((s: number, it: any) => s + Number(it.quantity || 0), 0)
    );
    const oldWeightPerUnit =
      Number(existingOrder.items[0]?.weightPerUnit) > 0
        ? Number(existingOrder.items[0].weightPerUnit)
        : Number(parsedOldNotes.weightPerUnit) > 0
        ? Number(parsedOldNotes.weightPerUnit)
        : 1;
    const oldReturnedUnits = round4(
      existingOrder.items.reduce((s: number, it: any) => s + Number(it.returnedQty || 0), 0)
    );

    const parsedIncomingNotes =
      params.notes && typeof params.notes === 'string'
        ? (() => {
            try {
              return JSON.parse(params.notes);
            } catch {
              return {};
            }
          })()
        : params.notes && typeof params.notes === 'object'
        ? params.notes
        : parsedOldNotes;

    const newQuantity =
      params.quantity !== undefined ? round4(Number(params.quantity)) : oldTotalUnits;
    const newWeightPerUnit =
      params.weightPerUnit !== undefined && Number(params.weightPerUnit) > 0
        ? Number(params.weightPerUnit)
        : Number(parsedIncomingNotes?.weightPerUnit) > 0
        ? Number(parsedIncomingNotes.weightPerUnit)
        : oldWeightPerUnit;

    let nextReturnedUnits =
      params.returnedQty !== undefined ? round4(Number(params.returnedQty)) : oldReturnedUnits;

    if (newQuantity < 0) throw new InventoryError('Quantity cannot be negative', 400);
    if (nextReturnedUnits < 0 || nextReturnedUnits > newQuantity + FIFO_EPSILON) {
      throw new InventoryError(
        `Returned quantity (${nextReturnedUnits}) cannot exceed order quantity (${newQuantity})`,
        400,
        'INVALID_RETURN_QTY'
      );
    }

    let nextStatus: OrderStatus = (params.status || existingOrder.status) as OrderStatus;
    if (nextStatus === 'RETURNED' || nextStatus === 'CANCELLED') {
      if (nextStatus === 'RETURNED') nextReturnedUnits = newQuantity;
    } else if (params.returnedQty !== undefined) {
      if (nextReturnedUnits >= newQuantity - FIFO_EPSILON && newQuantity > 0) {
        nextReturnedUnits = newQuantity;
        nextStatus = 'RETURNED';
      } else if (nextReturnedUnits > FIFO_EPSILON) {
        nextStatus = 'PARTIALLY_RETURNED';
      } else if (existingOrder.status === 'PARTIALLY_RETURNED' || existingOrder.status === 'RETURNED') {
        nextStatus = params.status || 'DELIVERED';
      }
    }

    // Current held KG from allocation ledger (fallback to structured item if unallocated)
    const currentHeldKg =
      existingOrder.batchAllocations.length > 0
        ? round4(
            existingOrder.batchAllocations.reduce(
              (s: number, a: any) => s + Math.max(0, round4(Number(a.allocatedWeightKg) - Number(a.restoredWeightKg))),
              0
            )
          )
        : isInactiveOrderStatus(existingOrder.status)
        ? 0
        : round4(Math.max(0, oldTotalUnits - oldReturnedUnits) * oldWeightPerUnit);

    const targetActiveKg = computeTargetActiveKgForItem({
      orderStatus: nextStatus,
      quantity: newQuantity,
      returnedQty: nextReturnedUnits,
      weightPerUnit: newWeightPerUnit,
    });

    const deltaKg = round4(targetActiveKg - currentHeldKg);
    const nextVersion = existingOrder.stockVersion + 1;

    if (Math.abs(deltaKg) > FIFO_EPSILON) {
      if (deltaKg < 0) {
        // Restore LIFO across existing active allocations — impossible to double restore!
        let toRestore = round4(-deltaKg);
        const revAllocs = [...existingOrder.batchAllocations].reverse();

        let eventType: LedgerEventType = 'CANDLE_EDIT_ADJ';
        if (nextStatus === 'CANCELLED') eventType = 'CANDLE_CANCEL_IN';
        else if (nextStatus === 'RETURNED' || nextStatus === 'PARTIALLY_RETURNED') eventType = 'CANDLE_RETURN_IN';

        for (const alloc of revAllocs) {
          if (toRestore <= FIFO_EPSILON) break;
          const availToRestore = round4(Number(alloc.allocatedWeightKg) - Number(alloc.restoredWeightKg));
          if (availToRestore <= FIFO_EPSILON) continue;

          const sliceRestore = round4(Math.min(toRestore, availToRestore));
          const nextRestoredTotal = round4(Number(alloc.restoredWeightKg) + sliceRestore);
          const fullyRestored = nextRestoredTotal >= Number(alloc.allocatedWeightKg) - FIFO_EPSILON;

          await tx.salesOrderBatchAllocation.update({
            where: { id: alloc.id },
            data: {
              restoredWeightKg: nextRestoredTotal,
              allocationStatus:
                alloc.allocationStatus === 'EXCESS_OVERSELL_UNVERIFIED' && !fullyRestored
                  ? 'EXCESS_OVERSELL_UNVERIFIED'
                  : fullyRestored
                  ? 'RESTORED'
                  : alloc.allocationStatus,
            },
          });

          const targetBatchId = alloc.batchId || alloc.intendedBatchId;
          const isExcessDiscrepancy = alloc.batchId === null;
          if (alloc.batchId) touchedBatches.add(alloc.batchId);
          if (alloc.intendedBatchId) touchedBatches.add(alloc.intendedBatchId);

          const batchSnap = targetBatchId ? batchMap.get(targetBatchId) : undefined;
          const beforeQty = batchSnap ? round4(batchSnap.remainingQty) : 0;
          const afterQty = round4(beforeQty + sliceRestore);
          if (batchSnap) batchSnap.remainingQty = afterQty;

          await InventoryLedgerService.append(tx, {
            idempotencyKey: `CANDLE_RESTORE:${existingOrder.id}:ALLOC:${alloc.id}:v${nextVersion}`,
            itemType: 'FINISHED_CANDLE',
            eventType,
            direction: 'IN',
            quantity: sliceRestore,
            beforeQty,
            afterQty,
            isDiscrepancy: isExcessDiscrepancy,
            batchId: alloc.batchId,
            intendedBatchId: alloc.intendedBatchId,
            salesOrderId: existingOrder.id,
            salesOrderItemId: alloc.salesOrderItemId,
            referenceOrderNumber: existingOrder.orderNumber,
            createdBy: params.userId ?? null,
            notes: `Stock restored (${nextStatus}, delta ${sliceRestore} KG) on ${existingOrder.orderNumber}`,
          });

          toRestore = round4(toRestore - sliceRestore);
        }

        if (toRestore > FIFO_EPSILON) {
          throw new ConflictError(
            `Invariant violation: attempted to restore ${round4(-deltaKg)} KG but only ${round4(-deltaKg - toRestore)} KG remained restorable on ${existingOrder.orderNumber}`
          );
        }
      } else {
        // deltaKg > 0: Reactivation from inactive or weight/quantity increase -> strict FIFO deduction
        const primaryItem = existingOrder.items[0];
        if (!primaryItem) {
          throw new InventoryError('Cannot allocate stock for order with no items', 400);
        }

        const eligible = sortLockedForFifo(lockedBatches, [], primaryItem.productId);
        const { slices, shortfallQty } = allocateFifoSlices(
          eligible.map((b) => ({
            id: b.id,
            batchNumber: b.batchNumber,
            availableQty: round4(b.remainingQty),
            purchaseDate: b.purchaseDate,
            createdAt: b.createdAt,
          })),
          deltaKg
        );

        if (shortfallQty > FIFO_EPSILON) {
          const totalAvail = round4(eligible.reduce((s, b) => s + round4(b.remainingQty), 0));
          throw new InsufficientStockError(
            `Insufficient stock in batches for edit/reactivation. Needed +${deltaKg} KG, available ${totalAvail} KG.`
          );
        }

        for (const slice of slices) {
          touchedBatches.add(slice.batchId);
          const batchSnap = batchMap.get(slice.batchId)!;
          const beforeQty = round4(batchSnap.remainingQty);
          const afterQty = round4(beforeQty - slice.takeQty);
          batchSnap.remainingQty = afterQty;
          const unitsSlice = round4(slice.takeQty / newWeightPerUnit);

          await tx.salesOrderBatchAllocation.create({
            data: {
              salesOrderId: existingOrder.id,
              salesOrderItemId: primaryItem.id,
              batchId: slice.batchId,
              intendedBatchId: slice.batchId,
              allocationStatus: 'MATCHED_WITHIN_CAPACITY',
              weightPerUnit: newWeightPerUnit,
              allocatedUnits: unitsSlice,
              allocatedWeightKg: slice.takeQty,
              restoredWeightKg: 0,
              notes: `Edit/reactivation FIFO allocation (${slice.batchNumber}) v${nextVersion}`,
            },
          });

          await InventoryLedgerService.append(tx, {
            idempotencyKey: `CANDLE_ADD:${existingOrder.id}:ITEM:${primaryItem.id}:B:${slice.batchId}:v${nextVersion}`,
            itemType: 'FINISHED_CANDLE',
            eventType: isInactiveOrderStatus(existingOrder.status) ? 'CANDLE_SALE_OUT' : 'CANDLE_EDIT_ADJ',
            direction: 'OUT',
            quantity: slice.takeQty,
            beforeQty,
            afterQty,
            isDiscrepancy: false,
            batchId: slice.batchId,
            intendedBatchId: slice.batchId,
            salesOrderId: existingOrder.id,
            salesOrderItemId: primaryItem.id,
            referenceOrderNumber: existingOrder.orderNumber,
            createdBy: params.userId ?? null,
            notes: `Order edit/reactivation stock deduction (+${slice.takeQty} KG)`,
          });
        }
      }
    }

    // Update structured item weight / returnedQty / quantity proportionally without destroying allocations
    if (existingOrder.items.length === 1) {
      const onlyItem = existingOrder.items[0];
      const newTotalKg = round4(newQuantity * newWeightPerUnit);
      await tx.salesOrderItem.update({
        where: { id: onlyItem.id },
        data: {
          quantity: newQuantity,
          weightPerUnit: newWeightPerUnit,
          totalWeightKg: newTotalKg,
          returnedQty: nextReturnedUnits,
        },
      });
    } else if (existingOrder.items.length > 1) {
      // Distribute returned units across items in order
      let remReturn = nextReturnedUnits;
      for (let i = 0; i < existingOrder.items.length; i++) {
        const it = existingOrder.items[i];
        const qtyScale = oldTotalUnits > 0 ? newQuantity / oldTotalUnits : 1;
        const scaledQty =
          params.quantity !== undefined ? round4(Number(it.quantity) * qtyScale) : Number(it.quantity);
        const itemRet = round4(Math.min(scaledQty, remReturn));
        remReturn = round4(remReturn - itemRet);
        await tx.salesOrderItem.update({
          where: { id: it.id },
          data: {
            quantity: scaledQty,
            weightPerUnit: newWeightPerUnit,
            totalWeightKg: round4(scaledQty * newWeightPerUnit),
            returnedQty: itemRet,
          },
        });
      }
    }

    const updatedNotes =
      params.notes !== undefined && params.notes !== null
        ? typeof params.notes === 'string'
          ? params.notes
          : JSON.stringify(params.notes)
        : undefined;

    const finalOutstanding = params.outstanding !== undefined ? Number(params.outstanding) : undefined;
    const finalPaidAmount = params.paidAmount !== undefined ? Number(params.paidAmount) : undefined;
    const finalCreditAmount =
      params.creditAmount !== undefined
        ? Number(params.creditAmount)
        : finalOutstanding !== undefined
        ? finalOutstanding
        : undefined;

    const updatedTotalAmount = params.totalAmount !== undefined ? Number(params.totalAmount) : undefined;
    const computedSubtotal =
      updatedTotalAmount !== undefined
        ? round2(updatedTotalAmount - Number(existingOrder.transportCharge || 0) + Number(existingOrder.discount || 0))
        : undefined;

    const updatedOrder = await tx.salesOrder.update({
      where: { id: params.orderId },
      data: {
        ...(params.orderDate !== undefined && { orderDate: params.orderDate }),
        ...(params.deliveryDate !== undefined && { deliveryDate: params.deliveryDate }),
        status: nextStatus,
        stockVersion: nextVersion,
        ...(updatedTotalAmount !== undefined && {
          totalAmount: updatedTotalAmount,
          revenue: updatedTotalAmount,
          subtotal: computedSubtotal,
          totalGst: 0,
          cgst: 0,
          sgst: 0,
          igst: 0,
        }),
        ...(finalOutstanding !== undefined && {
          outstanding: finalOutstanding,
          creditAmount: finalCreditAmount,
          paymentStatus:
            finalOutstanding === 0
              ? 'PAID'
              : Number(finalPaidAmount !== undefined ? finalPaidAmount : existingOrder.paidAmount) > 0
              ? 'PARTIAL'
              : 'UNPAID',
        }),
        ...(finalPaidAmount !== undefined && { paidAmount: finalPaidAmount }),
        ...(params.paymentMethod !== undefined && { paymentMethod: params.paymentMethod as any }),
        ...(updatedNotes !== undefined && { notes: updatedNotes }),
      },
      include: {
        items: { include: { batch: true, product: true } },
        batchAllocations: true,
        customer: true,
      },
    });

    for (const bId of touchedBatches) {
      await BatchFifoAllocator.recomputeCandleProjection(tx, bId);
    }

    await InventoryLedgerService.writeAuditLog(tx, {
      userId: params.userId ?? null,
      action: 'UPDATE_SALE',
      entity: 'SalesOrder',
      entityId: existingOrder.id,
      oldData: {
        status: existingOrder.status,
        stockVersion: existingOrder.stockVersion,
        totalAmount: existingOrder.totalAmount,
        heldWeightKg: currentHeldKg,
        returnedUnits: oldReturnedUnits,
      },
      newData: {
        status: updatedOrder.status,
        stockVersion: nextVersion,
        totalAmount: updatedOrder.totalAmount,
        targetActiveKg,
        deltaKg,
        returnedUnits: nextReturnedUnits,
      },
    });

    return { order: updatedOrder, deltaKg };
  }

  /**
   * Delete one or more SalesOrders atomically, restoring ONLY net active un-restored allocations.
   * Cancelled / Returned / already-restored orders restore exactly 0 KG.
   */
  static async deleteSalesOrders(tx: DbTx, orderIds: string[], userId?: string | null) {
    const uniqueOrderIds = [...new Set(orderIds.filter(Boolean))].sort();
    if (uniqueOrderIds.length === 0) return { count: 0 };

    await tx.$queryRaw`
      SELECT id FROM "sales_orders"
      WHERE id = ANY(${uniqueOrderIds}::text[])
      ORDER BY id ASC
      FOR UPDATE
    `;

    const orders = await tx.salesOrder.findMany({
      where: { id: { in: uniqueOrderIds } },
      include: {
        items: true,
        batchAllocations: true,
      },
    });

    const relatedBatchIds: string[] = [];
    for (const o of orders) {
      for (const a of o.batchAllocations) {
        if (a.batchId) relatedBatchIds.push(a.batchId);
        if (a.intendedBatchId) relatedBatchIds.push(a.intendedBatchId);
      }
      for (const it of o.items) {
        if (it.batchId) relatedBatchIds.push(it.batchId);
      }
    }

    const lockedBatches = await BatchFifoAllocator.lockBatchesByIds(tx, relatedBatchIds);
    const touchedBatches = new Set<string>();

    for (const order of orders) {
      const nextVersion = order.stockVersion + 1;
      let totalRestoredOrderKg = 0;

      if (!isInactiveOrderStatus(order.status)) {
        for (const alloc of order.batchAllocations) {
          const avail = round4(Number(alloc.allocatedWeightKg) - Number(alloc.restoredWeightKg));
          if (avail <= FIFO_EPSILON) continue;

          totalRestoredOrderKg = round4(totalRestoredOrderKg + avail);

          await tx.salesOrderBatchAllocation.update({
            where: { id: alloc.id },
            data: {
              restoredWeightKg: Number(alloc.allocatedWeightKg),
              allocationStatus: 'RESTORED',
            },
          });

          const targetBatchId = alloc.batchId || alloc.intendedBatchId;
          const batchSnap = targetBatchId ? lockedBatches.get(targetBatchId) : undefined;
          const beforeQty = batchSnap ? round4(batchSnap.remainingQty) : 0;
          const afterQty = round4(beforeQty + avail);
          if (batchSnap) batchSnap.remainingQty = afterQty;
          if (alloc.batchId) touchedBatches.add(alloc.batchId);
          if (alloc.intendedBatchId) touchedBatches.add(alloc.intendedBatchId);

          await InventoryLedgerService.append(tx, {
            idempotencyKey: `CANDLE_DELETE_RESTORE:${order.id}:ALLOC:${alloc.id}:v${nextVersion}`,
            itemType: 'FINISHED_CANDLE',
            eventType: 'CANDLE_CANCEL_IN',
            direction: 'IN',
            quantity: avail,
            beforeQty,
            afterQty,
            isDiscrepancy: alloc.batchId === null,
            batchId: alloc.batchId,
            intendedBatchId: alloc.intendedBatchId,
            salesOrderId: order.id,
            salesOrderItemId: alloc.salesOrderItemId,
            referenceOrderNumber: order.orderNumber,
            createdBy: userId ?? null,
            notes: `Stock restored on deletion of ${order.orderNumber}`,
          });
        }
      }

      await InventoryLedgerService.writeAuditLog(tx, {
        userId: userId ?? null,
        action: 'DELETE_SALE',
        entity: 'SalesOrder',
        entityId: order.id,
        oldData: {
          orderNumber: order.orderNumber,
          status: order.status,
          totalAmount: order.totalAmount,
          restoredKgOnDelete: totalRestoredOrderKg,
        },
        newData: null,
      });
    }

    // Delete dependent invoices/payments before deleting orders
    const invoices = await tx.invoice.findMany({
      where: { orderId: { in: uniqueOrderIds } },
      select: { id: true },
    });
    const invoiceIds = invoices.map((i: any) => i.id);
    if (invoiceIds.length > 0) {
      await tx.payment.deleteMany({ where: { invoiceId: { in: invoiceIds } } });
      await tx.invoiceItem.deleteMany({ where: { invoiceId: { in: invoiceIds } } });
      await tx.invoice.deleteMany({ where: { id: { in: invoiceIds } } });
    }

    // Remove SalesOrderBatchAllocation explicitly before recomputeCandleProjection reads allocations,
    // OR recompute BEFORE/AFTER deletion cleanly! Since restoredWeightKg === allocatedWeightKg, net active is 0,
    // AND deleting the order cascades SalesOrderBatchAllocation anyway — recomputing after deletion is exact.
    const deleteResult = await tx.salesOrder.deleteMany({
      where: { id: { in: uniqueOrderIds } },
    });

    for (const bId of touchedBatches) {
      await BatchFifoAllocator.recomputeCandleProjection(tx, bId);
    }

    return deleteResult;
  }
}
