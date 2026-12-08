import type { LedgerDirection, LedgerEventType, LedgerItemType } from '@prisma/client';
import { IdempotencyConflictError, InventoryError } from './errors';
import { round4 } from './math';

export type DbTx = any;

export interface AppendLedgerInput {
  idempotencyKey: string;
  reversesLedgerId?: string | null;
  reversalGroupId?: string | null;
  legacyStockMovementId?: string | null;
  itemType: LedgerItemType;
  eventType: LedgerEventType;
  direction: LedgerDirection;
  quantity: number;
  beforeQty: number;
  afterQty: number;
  isDiscrepancy?: boolean;
  batchId?: string | null;
  intendedBatchId?: string | null;
  rawMaterialId?: string | null;
  salesOrderId?: string | null;
  salesOrderItemId?: string | null;
  productionId?: string | null;
  purchaseOrderId?: string | null;
  referenceOrderNumber?: string | null;
  referenceProdNumber?: string | null;
  notes?: string | null;
  createdBy?: string | null;
  onDuplicate?: 'throw' | 'skip';
}

export class InventoryLedgerService {
  /**
   * Append an immutable ledger entry inside an active DB transaction.
   * Duplicate idempotencyKey triggers P2002 and either skips idempotently or throws IdempotencyConflictError.
   */
  static async append(tx: DbTx, input: AppendLedgerInput) {
    const qty = round4(input.quantity);
    if (qty <= 0) {
      throw new InventoryError(`Ledger quantity must be positive, got ${input.quantity}`, 400, 'INVALID_LEDGER_QTY');
    }
    const key = input.idempotencyKey ? input.idempotencyKey.trim() : '';
    if (!key) {
      throw new InventoryError('Ledger entry requires a non-empty idempotencyKey', 400, 'MISSING_IDEMPOTENCY_KEY');
    }

    if (input.onDuplicate === 'skip') {
      const preExisting = await tx.inventoryLedger.findUnique({
        where: { idempotencyKey: key },
      });
      if (preExisting) {
        return { created: false, entry: preExisting };
      }
      await tx.$executeRawUnsafe('SAVEPOINT inv_ledger_append');
      try {
        const entry = await tx.inventoryLedger.create({
          data: {
            idempotencyKey: key,
            reversesLedgerId: input.reversesLedgerId ?? null,
            reversalGroupId: input.reversalGroupId ?? null,
            legacyStockMovementId: input.legacyStockMovementId ?? null,
            itemType: input.itemType,
            eventType: input.eventType,
            direction: input.direction,
            unit: 'KG',
            quantity: qty,
            beforeQty: round4(input.beforeQty),
            afterQty: round4(input.afterQty),
            isDiscrepancy: Boolean(input.isDiscrepancy),
            batchId: input.batchId ?? null,
            intendedBatchId: input.intendedBatchId ?? null,
            rawMaterialId: input.rawMaterialId ?? null,
            salesOrderId: input.salesOrderId ?? null,
            salesOrderItemId: input.salesOrderItemId ?? null,
            productionId: input.productionId ?? null,
            purchaseOrderId: input.purchaseOrderId ?? null,
            referenceOrderNumber: input.referenceOrderNumber ?? null,
            referenceProdNumber: input.referenceProdNumber ?? null,
            notes: input.notes ?? null,
            createdBy: input.createdBy ?? null,
          },
        });
        await tx.$executeRawUnsafe('RELEASE SAVEPOINT inv_ledger_append');
        return { created: true, entry };
      } catch (err: any) {
        if (err?.code === 'P2002') {
          await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT inv_ledger_append');
          const existing = await tx.inventoryLedger.findUnique({
            where: { idempotencyKey: key },
          });
          return { created: false, entry: existing };
        }
        throw err;
      }
    }

    try {
      const entry = await tx.inventoryLedger.create({
        data: {
          idempotencyKey: key,
          reversesLedgerId: input.reversesLedgerId ?? null,
          reversalGroupId: input.reversalGroupId ?? null,
          legacyStockMovementId: input.legacyStockMovementId ?? null,
          itemType: input.itemType,
          eventType: input.eventType,
          direction: input.direction,
          unit: 'KG',
          quantity: qty,
          beforeQty: round4(input.beforeQty),
          afterQty: round4(input.afterQty),
          isDiscrepancy: Boolean(input.isDiscrepancy),
          batchId: input.batchId ?? null,
          intendedBatchId: input.intendedBatchId ?? null,
          rawMaterialId: input.rawMaterialId ?? null,
          salesOrderId: input.salesOrderId ?? null,
          salesOrderItemId: input.salesOrderItemId ?? null,
          productionId: input.productionId ?? null,
          purchaseOrderId: input.purchaseOrderId ?? null,
          referenceOrderNumber: input.referenceOrderNumber ?? null,
          referenceProdNumber: input.referenceProdNumber ?? null,
          notes: input.notes ?? null,
          createdBy: input.createdBy ?? null,
        },
      });
      return { created: true, entry };
    } catch (err: any) {
      if (err?.code === 'P2002') {
        throw new IdempotencyConflictError(key);
      }
      throw err;
    }
  }

  /**
   * Synchronous transactional AuditLog writer (never fire-and-forget).
   */
  static async writeAuditLog(
    tx: DbTx,
    params: {
      userId?: string | null;
      action: string;
      entity: string;
      entityId: string;
      oldData?: unknown;
      newData?: unknown;
    }
  ) {
    return tx.auditLog.create({
      data: {
        userId: params.userId ?? null,
        action: params.action,
        entity: params.entity,
        entityId: params.entityId,
        oldData: params.oldData !== undefined ? (params.oldData as any) : undefined,
        newData: params.newData !== undefined ? (params.newData as any) : undefined,
      },
    });
  }
}
