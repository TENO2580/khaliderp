import type { LedgerEventType, OrderStatus } from '@prisma/client';
import {
  computeSalesOrderTotals,
  detectHistoricalOrderPriceDiscrepancy,
  resolveOrderPaymentSummary,
  round2,
  round4,
} from '@/lib/sales-pricing';
import { BatchFifoAllocator, LockedBatchRow } from './BatchFifoAllocator';
import { ConflictError, InsufficientStockError, InventoryError } from './errors';
import { DbTx, InventoryLedgerService } from './InventoryLedgerService';
import { allocateFifoSlices, computeTargetActiveKgForItem, FIFO_EPSILON, isInactiveOrderStatus } from './math';

export interface CreateSaleItemInput {
  productId: string;
  quantity: number;
  weightPerUnit?: number;
  unitPrice: number;
  discount?: number;
  gstRate?: number;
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
  discountPercent?: number;
  transportCharge?: number;
  isInterstate?: boolean;
  notesObj?: Record<string, any> | null;
  notesRaw?: string | null;
  requestId?: string | null;
  createdBy?: string | null;
  createdByName?: string | null;
  items: CreateSaleItemInput[];
}

export interface UpdateSaleItemInput {
  id?: string;
  productId?: string;
  quantity: number;
  weightPerUnit?: number;
  unitPrice: number;
  discount?: number;
  gstRate?: number;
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
      gstRate: number;
      gstAmount: number;
      amount: number;
      slices: { batchId: string; batchNumber: string; takeKg: number; takeUnits: number }[];
    }[] = [];

    for (const rawItem of input.items) {
      const qtyUnits = Number(rawItem.quantity);
      const wpu = Number(rawItem.weightPerUnit) > 0 ? Number(rawItem.weightPerUnit) : 1;
      const requiredKg = round4(qtyUnits * wpu);
      if (qtyUnits <= 0 || requiredKg <= 0) {
        throw new InventoryError('Sales order item quantity must be greater than zero', 400);
      }

      const unitPrice = Number(rawItem.unitPrice);
      if (!Number.isFinite(unitPrice) || unitPrice < 0) {
        throw new InventoryError('Sales order item unit price must be non-negative', 400);
      }

      const itemDiscount = Number(rawItem.discount || 0);
      const gstRate = Math.max(0, Number(rawItem.gstRate || 0));
      const discountPerUnit = itemDiscount / qtyUnits;

      if (isInactive) {
        const amount = round2(Math.max(0, qtyUnits * unitPrice - itemDiscount));
        preparedItems.push({
          productId: rawItem.productId,
          batchId: null,
          quantity: qtyUnits,
          weightPerUnit: wpu,
          totalWeightKg: requiredKg,
          unitPrice,
          discount: itemDiscount,
          gstRate,
          gstAmount: 0,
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
        const itemAmount = round2(Math.max(0, takeUnits * unitPrice - splitDiscount));

        preparedItems.push({
          productId: rawItem.productId,
          batchId: slice.batchId,
          quantity: takeUnits,
          weightPerUnit: wpu,
          totalWeightKg: slice.takeQty,
          unitPrice,
          discount: splitDiscount,
          gstRate,
          gstAmount: 0,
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

    const calculatedTotals = computeSalesOrderTotals({
      items: preparedItems.map((pi) => ({
        quantity: pi.quantity,
        unitPrice: pi.unitPrice,
        discount: pi.discount,
        gstRate: pi.gstRate,
      })),
      discount: input.discount !== undefined ? Number(input.discount) : undefined,
      discountPercent: input.discountPercent !== undefined ? Number(input.discountPercent) : undefined,
      transportCharge: Number(input.transportCharge || 0),
      isInterstate: Boolean(input.isInterstate),
    });

    calculatedTotals.items.forEach((calc, idx) => {
      if (preparedItems[idx]) {
        preparedItems[idx].discount = calc.discount;
        preparedItems[idx].gstAmount = calc.gstAmount;
        preparedItems[idx].amount = calc.amount;
      }
    });

    const subtotal = calculatedTotals.subtotal;
    const totalDiscount = calculatedTotals.discount;
    const discountPercent = calculatedTotals.discountPercent;
    const taxableAmount = calculatedTotals.taxableAmount;
    const cgst = calculatedTotals.cgst;
    const sgst = calculatedTotals.sgst;
    const igst = calculatedTotals.igst;
    const totalGst = calculatedTotals.totalGst;
    const transportCharge = calculatedTotals.transportCharge;
    const totalAmount = calculatedTotals.totalAmount;
    const pm = input.paymentMethod || 'CREDIT';
    let createdPayment;
    try {
      createdPayment = resolveOrderPaymentSummary({
        paymentMethod: pm,
        totalAmount,
        existingPaidAmount: 0,
        explicitPaidAmount: pm === 'CREDIT' ? round2(Number(input.paidAmount || 0)) : undefined,
        hasPricingFieldChange: true,
      });
    } catch (payErr: any) {
      throw new InventoryError(payErr?.message || 'Invalid initial payment totals', 400, 'INVALID_PAYMENT_TOTALS');
    }
    const paidAmount = createdPayment.paidAmount;
    const outstanding = createdPayment.outstanding;
    const paymentStatus = createdPayment.paymentStatus;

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
        discount: totalDiscount,
        discountPercent,
        taxableAmount,
        cgst,
        sgst,
        igst,
        totalGst,
        transportCharge,
        totalAmount,
        revenue: totalAmount,
        paidAmount,
        creditAmount: outstanding,
        outstanding,
        paymentStatus,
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
            gstRate: pi.gstRate,
            gstAmount: pi.gstAmount,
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
   * partial returns, simultaneous quantity & weightPerUnit edits, unitPrice/discount/GST/multi-item updates,
   * and reactivation. Keeps SalesOrderItem & SalesOrder totals synchronized atomically.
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
      unitPrice?: number;
      discount?: number;
      discountPercent?: number;
      transportCharge?: number;
      gstRate?: number;
      totalAmount?: number;
      outstanding?: number;
      paidAmount?: number;
      creditAmount?: number;
      paymentMethod?: string;
      notes?: Record<string, any> | string | null;
      items?: UpdateSaleItemInput[];
      expectedStockVersion?: number;
      expectedUpdatedAt?: string | Date;
      allowHistoricalOverwrite?: boolean;
    }
  ) {
    if (
      params.expectedStockVersion !== undefined &&
      (!Number.isInteger(Number(params.expectedStockVersion)) || Number(params.expectedStockVersion) < 0)
    ) {
      throw new InventoryError('expectedStockVersion must be a valid non-negative integer', 400);
    }
    let parsedExpectedUpdatedAt: Date | null = null;
    if (params.expectedUpdatedAt !== undefined && params.expectedUpdatedAt !== null && params.expectedUpdatedAt !== '') {
      parsedExpectedUpdatedAt = new Date(params.expectedUpdatedAt);
      if (isNaN(parsedExpectedUpdatedAt.getTime())) {
        throw new InventoryError('expectedUpdatedAt must be a valid ISO timestamp', 400);
      }
    }
    if (params.quantity !== undefined && (!Number.isFinite(Number(params.quantity)) || Number(params.quantity) <= 0)) {
      throw new InventoryError('Quantity must be a positive number', 400);
    }
    if (params.returnedQty !== undefined && (!Number.isFinite(Number(params.returnedQty)) || Number(params.returnedQty) < 0)) {
      throw new InventoryError('Returned quantity must be a non-negative number', 400);
    }
    if (params.unitPrice !== undefined && (!Number.isFinite(Number(params.unitPrice)) || Number(params.unitPrice) < 0)) {
      throw new InventoryError('Unit price must be a non-negative number', 400);
    }
    if (params.discount !== undefined && (!Number.isFinite(Number(params.discount)) || Number(params.discount) < 0)) {
      throw new InventoryError('Discount must be a non-negative number', 400);
    }
    if (
      params.discountPercent !== undefined &&
      (!Number.isFinite(Number(params.discountPercent)) ||
        Number(params.discountPercent) < 0 ||
        Number(params.discountPercent) > 100)
    ) {
      throw new InventoryError('Discount percentage must be between 0 and 100', 400);
    }
    if (
      params.transportCharge !== undefined &&
      (!Number.isFinite(Number(params.transportCharge)) || Number(params.transportCharge) < 0)
    ) {
      throw new InventoryError('Transport charge must be a non-negative number', 400);
    }
    if (params.gstRate !== undefined && (!Number.isFinite(Number(params.gstRate)) || Number(params.gstRate) < 0)) {
      throw new InventoryError('GST rate must be a non-negative number', 400);
    }
    if (params.totalAmount !== undefined && (!Number.isFinite(Number(params.totalAmount)) || Number(params.totalAmount) < 0)) {
      throw new InventoryError('Total amount must be a non-negative number', 400);
    }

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

    if (
      params.expectedStockVersion !== undefined &&
      existingOrder.stockVersion !== Number(params.expectedStockVersion)
    ) {
      throw new ConflictError(
        `Concurrent modification detected on ${existingOrder.orderNumber}: expected version ${params.expectedStockVersion}, current version is ${existingOrder.stockVersion}. Refresh the order and retry.`
      );
    }
    if (
      parsedExpectedUpdatedAt !== null &&
      Math.abs(new Date(existingOrder.updatedAt).getTime() - parsedExpectedUpdatedAt.getTime()) > 10
    ) {
      throw new ConflictError(
        `Concurrent modification detected on ${existingOrder.orderNumber}: order was updated by another session. Refresh the order and retry.`
      );
    }

    const hasIncomingPricingMutation =
      params.unitPrice !== undefined ||
      params.quantity !== undefined ||
      (Array.isArray(params.items) && params.items.length > 0) ||
      params.discount !== undefined ||
      params.discountPercent !== undefined ||
      params.transportCharge !== undefined ||
      params.gstRate !== undefined ||
      params.totalAmount !== undefined;

    if (hasIncomingPricingMutation && !params.allowHistoricalOverwrite) {
      const existingDiscrepancy = detectHistoricalOrderPriceDiscrepancy(existingOrder);
      if (existingDiscrepancy.hasDiscrepancy) {
        throw new ConflictError(
          `Historical pricing discrepancy detected on ${existingOrder.orderNumber} (${existingDiscrepancy.reasons.join('; ')}). Explicit reconciliation is required before editing pricing so historical records are not silently overwritten.`
        );
      }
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

    const existingNotesIsJsonObj =
      typeof existingOrder.notes === 'string' &&
      existingOrder.notes.trim().startsWith('{') &&
      (() => {
        try {
          const p = JSON.parse(existingOrder.notes);
          return p && typeof p === 'object' && !Array.isArray(p);
        } catch {
          return false;
        }
      })();

    const parsedOldNotes: Record<string, any> = existingNotesIsJsonObj
      ? JSON.parse(existingOrder.notes as string)
      : existingOrder.notes && typeof existingOrder.notes === 'object'
      ? (existingOrder.notes as Record<string, any>)
      : {};

    const incomingNotesIsObject = Boolean(
      params.notes &&
        ((typeof params.notes === 'object' && !Array.isArray(params.notes)) ||
          (typeof params.notes === 'string' && params.notes.trim().startsWith('{')))
    );

    const parsedIncomingNotes: Record<string, any> =
      params.notes && typeof params.notes === 'string'
        ? (() => {
            try {
              const p = JSON.parse(params.notes);
              return p && typeof p === 'object' ? p : {};
            } catch {
              return {};
            }
          })()
        : params.notes && typeof params.notes === 'object'
        ? params.notes
        : parsedOldNotes;

    const distinctProductIds = [...new Set(existingOrder.items.map((it: any) => it.productId))];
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
        : round4(
            existingOrder.items.reduce(
              (s: number, it: any) =>
                s + Math.max(0, round4(Number(it.quantity || 0) - Number(it.returnedQty || 0))) *
                  (Number(it.weightPerUnit) > 0 ? Number(it.weightPerUnit) : 1),
              0
            )
          );

    const nextVersion = existingOrder.stockVersion + 1;
    let nextStatus: OrderStatus = (params.status || existingOrder.status) as OrderStatus;

    const isMultiProductOrStructuredItemsEdit =
      Array.isArray(params.items) &&
      params.items.length > 0 &&
      (params.items.length > 1 ||
        distinctProductIds.length > 1 ||
        (existingOrder.items.length === 1 &&
          params.items[0].productId &&
          params.items[0].productId !== existingOrder.items[0].productId));

    interface FinalItemSpec {
      id: string;
      productId: string;
      quantity: number;
      weightPerUnit: number;
      totalWeightKg: number;
      returnedQty: number;
      unitPrice: number;
      discount: number;
      gstRate: number;
    }

    let finalItemSpecs: FinalItemSpec[] = [];
    let nextReturnedUnits =
      params.returnedQty !== undefined ? round4(Number(params.returnedQty)) : oldReturnedUnits;
    let newQuantity = params.quantity !== undefined ? round4(Number(params.quantity)) : oldTotalUnits;
    let newWeightPerUnit =
      params.weightPerUnit !== undefined && Number(params.weightPerUnit) > 0
        ? Number(params.weightPerUnit)
        : Number(parsedIncomingNotes?.weightPerUnit) > 0
        ? Number(parsedIncomingNotes.weightPerUnit)
        : oldWeightPerUnit;
    let targetActiveKg = 0;
    let deltaKg = 0;

    const restoreAllocationsLifo = async (
      allocs: any[],
      restoreKg: number,
      eventType: LedgerEventType,
      notePrefix: string
    ) => {
      let toRestore = round4(restoreKg);
      const revAllocs = [...allocs].reverse();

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
          notes: `${notePrefix} (${nextStatus}, delta ${sliceRestore} KG) on ${existingOrder.orderNumber}`,
        });

        toRestore = round4(toRestore - sliceRestore);
      }

      if (toRestore > FIFO_EPSILON) {
        throw new ConflictError(
          `Invariant violation: attempted to restore ${round4(restoreKg)} KG but only ${round4(
            restoreKg - toRestore
          )} KG remained restorable on ${existingOrder.orderNumber}`
        );
      }
    };

    const allocateFifoForItem = async (
      itemId: string,
      productId: string,
      addKg: number,
      wpu: number
    ): Promise<string | null> => {
      const eligible = sortLockedForFifo(lockedBatches, [], productId);
      const { slices, shortfallQty } = allocateFifoSlices(
        eligible.map((b) => ({
          id: b.id,
          batchNumber: b.batchNumber,
          availableQty: round4(b.remainingQty),
          purchaseDate: b.purchaseDate,
          createdAt: b.createdAt,
        })),
        addKg
      );

      if (shortfallQty > FIFO_EPSILON) {
        const totalAvail = round4(eligible.reduce((s, b) => s + round4(b.remainingQty), 0));
        throw new InsufficientStockError(
          `Insufficient stock in batches for edit/reactivation. Needed +${addKg} KG, available ${totalAvail} KG.`
        );
      }

      let firstBatchId: string | null = null;
      for (const slice of slices) {
        if (!firstBatchId) firstBatchId = slice.batchId;
        touchedBatches.add(slice.batchId);
        const batchSnap = batchMap.get(slice.batchId)!;
        const beforeQty = round4(batchSnap.remainingQty);
        const afterQty = round4(beforeQty - slice.takeQty);
        batchSnap.remainingQty = afterQty;
        const unitsSlice = round4(slice.takeQty / wpu);

        await tx.salesOrderBatchAllocation.create({
          data: {
            salesOrderId: existingOrder.id,
            salesOrderItemId: itemId,
            batchId: slice.batchId,
            intendedBatchId: slice.batchId,
            allocationStatus: 'MATCHED_WITHIN_CAPACITY',
            weightPerUnit: wpu,
            allocatedUnits: unitsSlice,
            allocatedWeightKg: slice.takeQty,
            restoredWeightKg: 0,
            notes: `Edit/reactivation FIFO allocation (${slice.batchNumber}) v${nextVersion}`,
          },
        });

        await InventoryLedgerService.append(tx, {
          idempotencyKey: `CANDLE_ADD:${existingOrder.id}:ITEM:${itemId}:B:${slice.batchId}:v${nextVersion}`,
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
          salesOrderItemId: itemId,
          referenceOrderNumber: existingOrder.orderNumber,
          createdBy: params.userId ?? null,
          notes: `Order edit/reactivation stock deduction (+${slice.takeQty} KG)`,
        });
      }
      return firstBatchId;
    };

    if (isMultiProductOrStructuredItemsEdit && params.items) {
      for (const inItem of params.items) {
        const q = Number(inItem.quantity);
        const p = Number(inItem.unitPrice);
        const d = Number(inItem.discount ?? 0);
        const g = Number(inItem.gstRate ?? 0);
        if (!Number.isFinite(q) || q <= 0) {
          throw new InventoryError('Each order item quantity must be greater than zero', 400);
        }
        if (!Number.isFinite(p) || p < 0) {
          throw new InventoryError('Each order item unit price must be non-negative', 400);
        }
        if (!Number.isFinite(d) || d < 0 || !Number.isFinite(g) || g < 0) {
          throw new InventoryError('Item discount and GST rate must be non-negative', 400);
        }
      }

      newQuantity = round4(params.items.reduce((s, it) => s + Number(it.quantity), 0));
      if (nextReturnedUnits < 0 || nextReturnedUnits > newQuantity + FIFO_EPSILON) {
        throw new InventoryError(
          `Returned quantity (${nextReturnedUnits}) cannot exceed order quantity (${newQuantity})`,
          400,
          'INVALID_RETURN_QTY'
        );
      }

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

      const existingById = new Map<string, any>(existingOrder.items.map((it: any) => [it.id, it]));
      const unmatchedExisting = new Set<string>(existingOrder.items.map((it: any) => it.id));
      let remReturn = nextReturnedUnits;
      let totalTargetKg = 0;

      const matchedEntries: { existing: any | null; incoming: UpdateSaleItemInput }[] = params.items.map(
        (inItem, idx) => {
          let matched: any = null;
          if (inItem.id && existingById.has(inItem.id) && unmatchedExisting.has(inItem.id)) {
            matched = existingById.get(inItem.id);
          } else {
            const byProduct = existingOrder.items.find(
              (ex: any) =>
                unmatchedExisting.has(ex.id) && (!inItem.productId || ex.productId === inItem.productId)
            );
            if (byProduct) {
              matched = byProduct;
            } else if (
              existingOrder.items.length === params.items!.length &&
              existingOrder.items[idx] &&
              unmatchedExisting.has(existingOrder.items[idx].id)
            ) {
              matched = existingOrder.items[idx];
            }
          }
          if (matched) unmatchedExisting.delete(matched.id);
          return { existing: matched, incoming: inItem };
        }
      );

      // Restore & delete removed existing items first
      for (const removedId of unmatchedExisting) {
        const removedItem = existingById.get(removedId);
        if (!removedItem) continue;
        const itemAllocs = existingOrder.batchAllocations.filter((a: any) => a.salesOrderItemId === removedId);
        const heldItemKg = round4(
          itemAllocs.reduce(
            (s: number, a: any) => s + Math.max(0, round4(Number(a.allocatedWeightKg) - Number(a.restoredWeightKg))),
            0
          )
        );
        if (heldItemKg > FIFO_EPSILON) {
          await restoreAllocationsLifo(itemAllocs, heldItemKg, 'CANDLE_EDIT_ADJ', 'Removed line item restore');
        }
        await tx.salesOrderItem.delete({ where: { id: removedId } });
      }

      for (const pair of matchedEntries) {
        const inItem = pair.incoming;
        const qty = round4(Number(inItem.quantity));
        const wpu =
          inItem.weightPerUnit && Number(inItem.weightPerUnit) > 0
            ? Number(inItem.weightPerUnit)
            : pair.existing && Number(pair.existing.weightPerUnit) > 0
            ? Number(pair.existing.weightPerUnit)
            : oldWeightPerUnit;
        const unitPrice = Number(inItem.unitPrice);
        const itemDisc = round2(Number(inItem.discount ?? (pair.existing ? pair.existing.discount : 0) ?? 0));
        const itemGstRate =
          inItem.gstRate !== undefined
            ? Number(inItem.gstRate)
            : params.gstRate !== undefined
            ? Number(params.gstRate)
            : Number(pair.existing?.gstRate ?? 0);

        const itemRet = nextStatus === 'RETURNED' ? qty : round4(Math.min(qty, remReturn));
        remReturn = round4(Math.max(0, remReturn - itemRet));

        const itemTargetActiveKg = computeTargetActiveKgForItem({
          orderStatus: nextStatus,
          quantity: qty,
          returnedQty: itemRet,
          weightPerUnit: wpu,
        });
        totalTargetKg = round4(totalTargetKg + itemTargetActiveKg);

        if (pair.existing) {
          const itemAllocs = existingOrder.batchAllocations.filter(
            (a: any) => a.salesOrderItemId === pair.existing.id
          );
          const itemHeldKg =
            itemAllocs.length > 0
              ? round4(
                  itemAllocs.reduce(
                    (s: number, a: any) =>
                      s + Math.max(0, round4(Number(a.allocatedWeightKg) - Number(a.restoredWeightKg))),
                    0
                  )
                )
              : isInactiveOrderStatus(existingOrder.status)
              ? 0
              : round4(
                  Math.max(0, Number(pair.existing.quantity || 0) - Number(pair.existing.returnedQty || 0)) *
                    (Number(pair.existing.weightPerUnit) > 0 ? Number(pair.existing.weightPerUnit) : 1)
                );

          const itemDeltaKg = round4(itemTargetActiveKg - itemHeldKg);
          if (itemDeltaKg < -FIFO_EPSILON) {
            let evType: LedgerEventType = 'CANDLE_EDIT_ADJ';
            if (nextStatus === 'CANCELLED') evType = 'CANDLE_CANCEL_IN';
            else if (nextStatus === 'RETURNED' || nextStatus === 'PARTIALLY_RETURNED') evType = 'CANDLE_RETURN_IN';
            await restoreAllocationsLifo(itemAllocs, -itemDeltaKg, evType, 'Stock restored');
          } else if (itemDeltaKg > FIFO_EPSILON) {
            await allocateFifoForItem(pair.existing.id, inItem.productId || pair.existing.productId, itemDeltaKg, wpu);
          }

          if (inItem.productId && inItem.productId !== pair.existing.productId) {
            await tx.salesOrderItem.update({
              where: { id: pair.existing.id },
              data: { productId: inItem.productId },
            });
          }

          finalItemSpecs.push({
            id: pair.existing.id,
            productId: inItem.productId || pair.existing.productId,
            quantity: qty,
            weightPerUnit: wpu,
            totalWeightKg: round4(qty * wpu),
            returnedQty: itemRet,
            unitPrice,
            discount: itemDisc,
            gstRate: itemGstRate,
          });
        } else {
          if (!inItem.productId) {
            throw new InventoryError('productId is required when adding a new line item', 400);
          }
          const createdLine = await tx.salesOrderItem.create({
            data: {
              orderId: existingOrder.id,
              productId: inItem.productId,
              batchId: null,
              quantity: qty,
              weightPerUnit: wpu,
              totalWeightKg: round4(qty * wpu),
              returnedQty: itemRet,
              unitPrice,
              discount: itemDisc,
              gstRate: itemGstRate,
              gstAmount: 0,
              amount: round2(Math.max(0, qty * unitPrice - itemDisc)),
            },
          });

          if (itemTargetActiveKg > FIFO_EPSILON) {
            const firstBatch = await allocateFifoForItem(createdLine.id, inItem.productId, itemTargetActiveKg, wpu);
            if (firstBatch) {
              await tx.salesOrderItem.update({
                where: { id: createdLine.id },
                data: { batchId: firstBatch },
              });
            }
          }

          finalItemSpecs.push({
            id: createdLine.id,
            productId: inItem.productId,
            quantity: qty,
            weightPerUnit: wpu,
            totalWeightKg: round4(qty * wpu),
            returnedQty: itemRet,
            unitPrice,
            discount: itemDisc,
            gstRate: itemGstRate,
          });
        }
      }

      targetActiveKg = totalTargetKg;
      deltaKg = round4(targetActiveKg - currentHeldKg);
      newWeightPerUnit = finalItemSpecs[0]?.weightPerUnit ?? oldWeightPerUnit;
    } else {
      // Single-item or single-product FIFO-split order
      const singleIncoming = Array.isArray(params.items) && params.items.length === 1 ? params.items[0] : null;
      if (singleIncoming) {
        if (!Number.isFinite(Number(singleIncoming.quantity)) || Number(singleIncoming.quantity) <= 0) {
          throw new InventoryError('Item quantity must be greater than zero', 400);
        }
        if (!Number.isFinite(Number(singleIncoming.unitPrice)) || Number(singleIncoming.unitPrice) < 0) {
          throw new InventoryError('Unit price must be a non-negative number', 400);
        }
      }

      if (params.unitPrice !== undefined && distinctProductIds.length > 1) {
        throw new InventoryError(
          'Cannot apply a single unitPrice across a multi-product order; pass items[] with explicit prices.',
          400
        );
      }

      newQuantity =
        singleIncoming !== null
          ? round4(Number(singleIncoming.quantity))
          : params.quantity !== undefined
          ? round4(Number(params.quantity))
          : oldTotalUnits;
      newWeightPerUnit =
        singleIncoming?.weightPerUnit !== undefined && Number(singleIncoming.weightPerUnit) > 0
          ? Number(singleIncoming.weightPerUnit)
          : params.weightPerUnit !== undefined && Number(params.weightPerUnit) > 0
          ? Number(params.weightPerUnit)
          : Number(parsedIncomingNotes?.weightPerUnit) > 0
          ? Number(parsedIncomingNotes.weightPerUnit)
          : oldWeightPerUnit;

      if (newQuantity < 0) throw new InventoryError('Quantity cannot be negative', 400);
      if (nextReturnedUnits < 0 || nextReturnedUnits > newQuantity + FIFO_EPSILON) {
        throw new InventoryError(
          `Returned quantity (${nextReturnedUnits}) cannot exceed order quantity (${newQuantity})`,
          400,
          'INVALID_RETURN_QTY'
        );
      }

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

      targetActiveKg = computeTargetActiveKgForItem({
        orderStatus: nextStatus,
        quantity: newQuantity,
        returnedQty: nextReturnedUnits,
        weightPerUnit: newWeightPerUnit,
      });

      deltaKg = round4(targetActiveKg - currentHeldKg);

      if (Math.abs(deltaKg) > FIFO_EPSILON) {
        if (deltaKg < 0) {
          let eventType: LedgerEventType = 'CANDLE_EDIT_ADJ';
          if (nextStatus === 'CANCELLED') eventType = 'CANDLE_CANCEL_IN';
          else if (nextStatus === 'RETURNED' || nextStatus === 'PARTIALLY_RETURNED') eventType = 'CANDLE_RETURN_IN';
          await restoreAllocationsLifo(existingOrder.batchAllocations, -deltaKg, eventType, 'Stock restored');
        } else {
          const primaryItem = existingOrder.items[0];
          if (!primaryItem) {
            throw new InventoryError('Cannot allocate stock for order with no items', 400);
          }
          await allocateFifoForItem(primaryItem.id, primaryItem.productId, deltaKg, newWeightPerUnit);
        }
      }

      // Resolve authoritative per-unit selling price for existing items
      const explicitScalarPrice =
        singleIncoming !== null
          ? Number(singleIncoming.unitPrice)
          : params.unitPrice !== undefined
          ? Number(params.unitPrice)
          : undefined;

      const existingItemDiscSum = round2(
        existingOrder.items.reduce((s: number, it: any) => s + Number(it.discount || 0), 0)
      );
      const currentExistingUnitPrice = Number(existingOrder.items[0]?.unitPrice ?? 0);

      let resolvedUnitPrice: number | undefined = explicitScalarPrice;
      if (resolvedUnitPrice === undefined && distinctProductIds.length <= 1 && existingOrder.items.length > 0) {
        if (
          params.totalAmount !== undefined &&
          params.discount === undefined &&
          params.discountPercent === undefined &&
          params.transportCharge === undefined &&
          params.gstRate === undefined &&
          newQuantity > 0
        ) {
          const ordDisc = Number(existingOrder.discount || 0);
          const ordTrans = Number(existingOrder.transportCharge || 0);
          const ordGst = Number(existingOrder.totalGst || 0);
          const incomingNotesPrice = Number(parsedIncomingNotes?.unitSellingPrice ?? parsedIncomingNotes?.sellingCost);
          const targetTotal = round2(Number(params.totalAmount));

          if (
            Number.isFinite(incomingNotesPrice) &&
            incomingNotesPrice >= 0 &&
            Math.abs(round2(newQuantity * incomingNotesPrice - existingItemDiscSum - ordDisc + ordGst + ordTrans) - targetTotal) <= 0.05
          ) {
            resolvedUnitPrice = incomingNotesPrice;
          } else if (
            Math.abs(round2(newQuantity * currentExistingUnitPrice - existingItemDiscSum - ordDisc + ordGst + ordTrans) - targetTotal) <= 0.05
          ) {
            resolvedUnitPrice = currentExistingUnitPrice;
          } else {
            resolvedUnitPrice = round4(
              Math.max(0, (targetTotal - ordTrans + ordDisc - ordGst + existingItemDiscSum) / newQuantity)
            );
          }
        } else {
          resolvedUnitPrice = currentExistingUnitPrice;
        }
      }

      if (existingOrder.items.length === 1) {
        const onlyItem = existingOrder.items[0];
        const nextItemDiscount =
          singleIncoming?.discount !== undefined
            ? round2(Number(singleIncoming.discount))
            : round2(Number(onlyItem.discount || 0));
        const nextItemGstRate =
          singleIncoming?.gstRate !== undefined
            ? Number(singleIncoming.gstRate)
            : params.gstRate !== undefined
            ? Number(params.gstRate)
            : Number(onlyItem.gstRate || 0);

        finalItemSpecs = [
          {
            id: onlyItem.id,
            productId: onlyItem.productId,
            quantity: newQuantity,
            weightPerUnit: newWeightPerUnit,
            totalWeightKg: round4(newQuantity * newWeightPerUnit),
            returnedQty: nextReturnedUnits,
            unitPrice: resolvedUnitPrice !== undefined ? resolvedUnitPrice : Number(onlyItem.unitPrice),
            discount: nextItemDiscount,
            gstRate: nextItemGstRate,
          },
        ];
      } else if (existingOrder.items.length > 1) {
        let remReturn = nextReturnedUnits;
        const qtyScale = oldTotalUnits > 0 ? newQuantity / oldTotalUnits : 1;
        const shouldRescaleQty = singleIncoming !== null || params.quantity !== undefined;

        finalItemSpecs = existingOrder.items.map((it: any) => {
          const scaledQty = shouldRescaleQty ? round4(Number(it.quantity) * qtyScale) : Number(it.quantity);
          const itemRet = nextStatus === 'RETURNED' ? scaledQty : round4(Math.min(scaledQty, remReturn));
          remReturn = round4(Math.max(0, remReturn - itemRet));
          const scaledDisc = shouldRescaleQty ? round2(Number(it.discount || 0) * qtyScale) : round2(Number(it.discount || 0));
          const itemGstRate =
            singleIncoming?.gstRate !== undefined
              ? Number(singleIncoming.gstRate)
              : params.gstRate !== undefined
              ? Number(params.gstRate)
              : Number(it.gstRate || 0);
          return {
            id: it.id,
            productId: it.productId,
            quantity: scaledQty,
            weightPerUnit: newWeightPerUnit,
            totalWeightKg: round4(scaledQty * newWeightPerUnit),
            returnedQty: itemRet,
            unitPrice: resolvedUnitPrice !== undefined ? resolvedUnitPrice : Number(it.unitPrice),
            discount: scaledDisc,
            gstRate: itemGstRate,
          };
        });
      }
    }

    // Recompute authoritative Order & Item financial totals together
    const hasPricingFieldChange =
      params.unitPrice !== undefined ||
      params.quantity !== undefined ||
      params.items !== undefined ||
      params.discount !== undefined ||
      params.discountPercent !== undefined ||
      params.transportCharge !== undefined ||
      params.gstRate !== undefined ||
      params.totalAmount !== undefined;

    const discountArg: { discount?: number; discountPercent?: number } =
      params.discount !== undefined
        ? { discount: Number(params.discount) }
        : params.discountPercent !== undefined
        ? { discountPercent: Number(params.discountPercent) }
        : Number(existingOrder.discountPercent || 0) > 0
        ? { discountPercent: Number(existingOrder.discountPercent) }
        : { discount: Number(existingOrder.discount || 0) };

    const transportChargeInput =
      params.transportCharge !== undefined
        ? Number(params.transportCharge)
        : Number(existingOrder.transportCharge || 0);

    const isInterstate = Number(existingOrder.igst || 0) > 0 && Number(existingOrder.cgst || 0) === 0;

    const totals = computeSalesOrderTotals({
      items: finalItemSpecs.map((spec) => ({
        quantity: spec.quantity,
        unitPrice: spec.unitPrice,
        discount: spec.discount,
        gstRate: spec.gstRate,
      })),
      ...discountArg,
      transportCharge: transportChargeInput,
      isInterstate,
    });

    if (finalItemSpecs.length > 0) {
      // Server-side invariant checks before persisting anything
      const sumItemAmounts = round2(totals.items.reduce((s, it) => s + it.amount, 0));
      if (Math.abs(sumItemAmounts - totals.subtotal) > 0.01) {
        throw new InventoryError(
          `Pricing invariant failed: item amounts sum (₹${sumItemAmounts}) != subtotal (₹${totals.subtotal})`,
          400,
          'PRICING_INVARIANT_VIOLATION'
        );
      }
      for (let i = 0; i < finalItemSpecs.length; i++) {
        const spec = finalItemSpecs[i];
        const calcLine = totals.items[i];
        const expectedLineAmt = round2(Math.max(0, spec.quantity * spec.unitPrice - spec.discount));
        if (!calcLine || Math.abs(calcLine.amount - expectedLineAmt) > 0.01) {
          throw new InventoryError(
            `Pricing invariant failed on item ${i + 1}: expected ₹${expectedLineAmt}, got ₹${calcLine?.amount}`,
            400,
            'PRICING_INVARIANT_VIOLATION'
          );
        }
      }
      const expectedTaxable = round2(Math.max(0, totals.subtotal - totals.discount));
      const expectedGrandTotal = round2(expectedTaxable + totals.totalGst + totals.transportCharge);
      if (
        Math.abs(totals.taxableAmount - expectedTaxable) > 0.01 ||
        Math.abs(totals.totalAmount - expectedGrandTotal) > 0.01
      ) {
        throw new InventoryError(
          'Pricing invariant failed: taxableAmount or totalAmount does not reconcile with subtotal, discount, GST, and transport',
          400,
          'PRICING_INVARIANT_VIOLATION'
        );
      }
      const hasAuthoritativePriceInput =
        params.unitPrice !== undefined || (Array.isArray(params.items) && params.items.length > 0);
      if (
        hasAuthoritativePriceInput &&
        params.totalAmount !== undefined &&
        Math.abs(round2(Number(params.totalAmount)) - totals.totalAmount) > 0.05
      ) {
        throw new InventoryError(
          `Conflicting totalAmount: supplied ₹${round2(Number(params.totalAmount))}, but calculated total from items, discount, GST, and transport is ₹${totals.totalAmount}`,
          400,
          'PRICE_TOTAL_MISMATCH'
        );
      }
    }

    // Persist synchronized SalesOrderItem quantities, weights, unitPrices, discounts, GST, and amounts
    for (let i = 0; i < finalItemSpecs.length; i++) {
      const spec = finalItemSpecs[i];
      const calcLine = totals.items[i];
      await tx.salesOrderItem.update({
        where: { id: spec.id },
        data: {
          quantity: spec.quantity,
          weightPerUnit: spec.weightPerUnit,
          totalWeightKg: spec.totalWeightKg,
          returnedQty: spec.returnedQty,
          unitPrice: spec.unitPrice,
          discount: calcLine ? calcLine.discount : spec.discount,
          gstRate: spec.gstRate,
          gstAmount: calcLine ? calcLine.gstAmount : 0,
          amount: calcLine ? calcLine.amount : round2(spec.quantity * spec.unitPrice - spec.discount),
        },
      });
    }

    const totalItemQty = round4(finalItemSpecs.reduce((s, it) => s + it.quantity, 0));
    const totalOrderWeightKg = round4(finalItemSpecs.reduce((s, it) => s + it.totalWeightKg, 0));

    // Synchronize notes JSON when pricing/unitPrice changes
    let updatedNotes: string | undefined;
    if (params.notes !== undefined && params.notes !== null && !incomingNotesIsObject && typeof params.notes === 'string') {
      updatedNotes = params.notes;
    } else if (incomingNotesIsObject || (existingNotesIsJsonObj && hasPricingFieldChange)) {
      const nextNotesObj: Record<string, any> = incomingNotesIsObject
        ? { ...parsedOldNotes, ...parsedIncomingNotes }
        : { ...parsedOldNotes };
      if (finalItemSpecs.length === 1 || distinctProductIds.length <= 1) {
        const primaryPrice = finalItemSpecs[0]?.unitPrice;
        if (primaryPrice !== undefined && Number.isFinite(primaryPrice)) {
          nextNotesObj.unitSellingPrice = String(primaryPrice);
          nextNotesObj.sellingCost = primaryPrice.toFixed(2);
        }
      }
      nextNotesObj.quantityUnits = totalItemQty;
      nextNotesObj.returnedQty = nextReturnedUnits;
      nextNotesObj.totalWeightKg = totalOrderWeightKg;
      if (nextNotesObj.productionCostPerUnit !== undefined && nextNotesObj.productionCostPerUnit !== '' && Number.isFinite(Number(nextNotesObj.productionCostPerUnit))) {
        const totalProd = round2(totalItemQty * Number(nextNotesObj.productionCostPerUnit));
        const profit = round2(totals.totalAmount - totalProd);
        const marginPct = totals.totalAmount > 0 ? ((profit / totals.totalAmount) * 100).toFixed(2) : '0';
        nextNotesObj.productionCost = totalProd.toFixed(2);
        nextNotesObj.profitAmt = profit;
        nextNotesObj.margin = `${marginPct}% (\u20B9${profit.toFixed(2)})`;
      }
      updatedNotes = JSON.stringify(nextNotesObj);
    }

    // Synchronize payment & outstanding strictly according to existing payment rules
    const finalPaymentMethod = (params.paymentMethod ?? existingOrder.paymentMethod) as string;
    const effectiveTotalForPayment =
      finalItemSpecs.length > 0 ? totals.totalAmount : params.totalAmount !== undefined ? round2(Number(params.totalAmount)) : existingOrder.totalAmount;

    let resolvedPayment;
    try {
      resolvedPayment = resolveOrderPaymentSummary({
        paymentMethod: finalPaymentMethod,
        totalAmount: effectiveTotalForPayment,
        existingPaidAmount: Number(existingOrder.paidAmount || 0),
        explicitPaidAmount: params.paidAmount,
        explicitOutstanding: params.outstanding,
        explicitCreditAmount: params.creditAmount,
        hasPricingFieldChange,
      });
    } catch (payErr: any) {
      throw new InventoryError(payErr?.message || 'Invalid payment totals', 400, 'INVALID_PAYMENT_TOTALS');
    }

    const finalPaidAmount = resolvedPayment.paidAmount;
    const finalOutstanding = resolvedPayment.outstanding;
    const finalCreditAmount = resolvedPayment.creditAmount;
    const finalPaymentStatus = resolvedPayment.paymentStatus;

    const shouldPersistTotals = finalItemSpecs.length > 0 || params.totalAmount !== undefined;

    const updatedOrder = await tx.salesOrder.update({
      where: { id: params.orderId },
      data: {
        ...(params.orderDate !== undefined && { orderDate: params.orderDate }),
        ...(params.deliveryDate !== undefined && { deliveryDate: params.deliveryDate }),
        status: nextStatus,
        stockVersion: nextVersion,
        ...(shouldPersistTotals && {
          subtotal: finalItemSpecs.length > 0 ? totals.subtotal : round2(effectiveTotalForPayment - transportChargeInput + Number(existingOrder.discount || 0)),
          discount: finalItemSpecs.length > 0 ? totals.discount : Number(existingOrder.discount || 0),
          discountPercent: finalItemSpecs.length > 0 ? totals.discountPercent : Number(existingOrder.discountPercent || 0),
          taxableAmount: finalItemSpecs.length > 0 ? totals.taxableAmount : round2(effectiveTotalForPayment),
          cgst: finalItemSpecs.length > 0 ? totals.cgst : Number(existingOrder.cgst || 0),
          sgst: finalItemSpecs.length > 0 ? totals.sgst : Number(existingOrder.sgst || 0),
          igst: finalItemSpecs.length > 0 ? totals.igst : Number(existingOrder.igst || 0),
          totalGst: finalItemSpecs.length > 0 ? totals.totalGst : Number(existingOrder.totalGst || 0),
          transportCharge: finalItemSpecs.length > 0 ? totals.transportCharge : transportChargeInput,
          totalAmount: effectiveTotalForPayment,
          revenue: effectiveTotalForPayment,
        }),
        ...(hasPricingFieldChange || params.outstanding !== undefined || params.paidAmount !== undefined || params.paymentMethod !== undefined
          ? {
              outstanding: finalOutstanding,
              creditAmount: finalCreditAmount,
              paidAmount: finalPaidAmount,
              paymentStatus: finalPaymentStatus,
            }
          : {}),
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
        subtotal: existingOrder.subtotal,
        discount: existingOrder.discount,
        totalGst: existingOrder.totalGst,
        transportCharge: existingOrder.transportCharge,
        totalAmount: existingOrder.totalAmount,
        paymentMethod: existingOrder.paymentMethod,
        paymentStatus: existingOrder.paymentStatus,
        paidAmount: existingOrder.paidAmount,
        outstanding: existingOrder.outstanding,
        heldWeightKg: currentHeldKg,
        returnedUnits: oldReturnedUnits,
        items: existingOrder.items.map((it: any) => ({
          id: it.id,
          quantity: it.quantity,
          unitPrice: it.unitPrice,
          amount: it.amount,
        })),
      },
      newData: {
        status: updatedOrder.status,
        stockVersion: nextVersion,
        subtotal: updatedOrder.subtotal,
        discount: updatedOrder.discount,
        totalGst: updatedOrder.totalGst,
        transportCharge: updatedOrder.transportCharge,
        totalAmount: updatedOrder.totalAmount,
        paymentMethod: updatedOrder.paymentMethod,
        paymentStatus: updatedOrder.paymentStatus,
        paidAmount: updatedOrder.paidAmount,
        outstanding: updatedOrder.outstanding,
        targetActiveKg,
        deltaKg,
        returnedUnits: nextReturnedUnits,
        items: updatedOrder.items.map((it: any) => ({
          id: it.id,
          quantity: it.quantity,
          unitPrice: it.unitPrice,
          amount: it.amount,
        })),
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
