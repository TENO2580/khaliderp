import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import prisma from '@/lib/db';
import {
  ConflictError,
  IdempotencyConflictError,
  InsufficientStockError,
  InventoryLedgerService,
  InventorySummaryService,
  ProductionStockService,
  PurchaseWaxService,
  round4,
  SalesStockService,
} from '@/lib/services/inventory';
import { ImportExecutionService } from '@/lib/services/import/ImportExecutionService';

const RUN_TAG = `TEST_INV_${Date.now()}`;
const TX_OPTS = { maxWait: 15000, timeout: 45000 };
const runTx = <T>(fn: (tx: any) => Promise<T>): Promise<T> => prisma.$transaction(fn, TX_OPTS);

describe('Transactional Inventory Reconciliation & Ledger Integrity (PostgreSQL)', () => {
  let testUserId = '';
  let testCustomerId = '';
  let testSupplierId = '';
  let testProductId = '';

  const createdBatchIds: string[] = [];
  const createdOrderIds: string[] = [];
  const createdProdIds: string[] = [];
  const createdPoIds: string[] = [];
  const createdAuditEntityIds: string[] = [];

  let origWaxMaterialId: string | null = null;
  let origWaxMaterialStock = 0;
  let origWaxMaterialCost = 0;
  let origCostingProfileId: string | null = null;
  let origCostingWaxCost = 0;

  beforeAll(async () => {
    const existingUser = await prisma.user.findFirst({ orderBy: { createdAt: 'asc' } });
    if (!existingUser) {
      throw new Error('Expected at least one user in database for integration tests');
    }
    testUserId = existingUser.id;

    const waxRm = await prisma.rawMaterial.findFirst({
      where: { OR: [{ category: 'WAX' }, { name: { contains: 'Wax', mode: 'insensitive' } }] },
      orderBy: { id: 'asc' },
    });
    if (waxRm) {
      origWaxMaterialId = waxRm.id;
      origWaxMaterialStock = waxRm.currentStock;
      origWaxMaterialCost = waxRm.unitCost;
    }

    const cp = await prisma.costingProfile.findFirst({ orderBy: { updatedAt: 'desc' } });
    if (cp) {
      origCostingProfileId = cp.id;
      origCostingWaxCost = cp.waxCost;
    }

    const customer = await prisma.customer.create({
      data: {
        customerId: `${RUN_TAG}_CUST`,
        name: `Integration Test Customer ${RUN_TAG}`,
        status: 'ACTIVE',
      },
    });
    testCustomerId = customer.id;

    const supplier = await prisma.supplier.create({
      data: { name: `Integration Test Supplier ${RUN_TAG}` },
    });
    testSupplierId = supplier.id;

    const product = await prisma.product.create({
      data: {
        name: `Integration Test Candle ${RUN_TAG}`,
        sku: `${RUN_TAG}_SKU`,
        unit: 'KG',
        sellingPrice: 350,
        weightKg: 1,
      },
    });
    testProductId = product.id;
  });

  afterAll(async () => {
    try {
      // 1. Delete test sales orders cleanly (including any created via bulk import)
      const remainingOrders = await prisma.salesOrder.findMany({
        where: {
          OR: [
            { orderNumber: { startsWith: RUN_TAG } },
            ...(testCustomerId ? [{ customerId: testCustomerId }] : []),
          ],
        },
        select: { id: true, orderNumber: true },
      });
      if (remainingOrders.length > 0) {
        const orderIds = remainingOrders.map((o) => o.id);
        await runTx(async (tx) => {
          await SalesStockService.deleteSalesOrders(tx, orderIds, testUserId);
        });
        await prisma.inventoryLedger.deleteMany({
          where: { referenceOrderNumber: { in: remainingOrders.map((o) => o.orderNumber) } },
        });
        await prisma.auditLog.deleteMany({ where: { entityId: { in: orderIds } } });
      }

      await prisma.importHistory.deleteMany({ where: { fileName: { startsWith: RUN_TAG } } });
      await prisma.activityLog.deleteMany({
        where: {
          OR: [
            { description: { contains: RUN_TAG } },
            { title: { contains: RUN_TAG } },
            { referenceId: { startsWith: RUN_TAG } },
          ],
        },
      });

      // 2. Clean up ledger & allocations for any created test productions
      const testProds = await prisma.production.findMany({
        where: { productionNumber: { startsWith: RUN_TAG } },
        select: { id: true },
      });
      if (testProds.length > 0) {
        const pIds = testProds.map((p) => p.id);
        await prisma.inventoryLedger.deleteMany({ where: { productionId: { in: pIds } } });
        await prisma.productionBatchAllocation.deleteMany({ where: { productionId: { in: pIds } } });
        await prisma.production.deleteMany({ where: { id: { in: pIds } } });
      }

      // 3. Clean up PurchaseOrders
      if (createdPoIds.length > 0) {
        await prisma.inventoryLedger.deleteMany({ where: { purchaseOrderId: { in: createdPoIds } } });
        await prisma.purchaseOrder.deleteMany({ where: { id: { in: createdPoIds } } });
      }

      // 4. Clean up test Batches and their ledger entries
      const testBatches = await prisma.batch.findMany({
        where: { batchNumber: { startsWith: RUN_TAG } },
        select: { id: true },
      });
      const batchIdsToClean = [...new Set([...createdBatchIds, ...testBatches.map((b) => b.id)])];
      if (batchIdsToClean.length > 0) {
        await prisma.inventoryLedger.deleteMany({
          where: {
            OR: [{ batchId: { in: batchIdsToClean } }, { intendedBatchId: { in: batchIdsToClean } }],
          },
        });
        await prisma.salesOrderBatchAllocation.deleteMany({
          where: {
            OR: [{ batchId: { in: batchIdsToClean } }, { intendedBatchId: { in: batchIdsToClean } }],
          },
        });
        await prisma.productionBatchAllocation.deleteMany({
          where: { batchId: { in: batchIdsToClean } },
        });
        await prisma.batch.deleteMany({ where: { id: { in: batchIdsToClean } } });
      }

      // 5. Clean up standalone test ledger rows
      await prisma.inventoryLedger.deleteMany({
        where: {
          OR: [
            { idempotencyKey: { startsWith: RUN_TAG } },
            { referenceOrderNumber: { startsWith: RUN_TAG } },
            { referenceProdNumber: { startsWith: RUN_TAG } },
          ],
        },
      });

      // 6. Clean up AuditLogs & master fixtures created for this test run
      const entityIds = [
        ...createdBatchIds,
        ...createdOrderIds,
        ...createdProdIds,
        ...createdPoIds,
        ...createdAuditEntityIds,
        testCustomerId,
        testSupplierId,
        testProductId,
      ].filter(Boolean);
      if (entityIds.length > 0) {
        await prisma.auditLog.deleteMany({ where: { entityId: { in: entityIds } } });
      }

      if (testCustomerId) await prisma.customer.deleteMany({ where: { id: testCustomerId } });
      if (testSupplierId) await prisma.supplier.deleteMany({ where: { id: testSupplierId } });
      if (testProductId) await prisma.product.deleteMany({ where: { id: testProductId } });

      // 7. Restore shared RawMaterial wax stock & CostingProfile
      if (origWaxMaterialId) {
        await prisma.rawMaterial.update({
          where: { id: origWaxMaterialId },
          data: { currentStock: origWaxMaterialStock, unitCost: origWaxMaterialCost },
        });
      }
      if (origCostingProfileId) {
        await prisma.costingProfile.update({
          where: { id: origCostingProfileId },
          data: { waxCost: origCostingWaxCost },
        });
      }
    } finally {
      await prisma.$disconnect();
    }
  });

  it('Scenario 1: Preserves reconciled live baseline, unverified PROD-0004/0005, matched DRAFT POs, and explicit negative balances', async () => {
    const summary = await InventorySummaryService.getSummary(prisma);
    expect(summary.totals.totalProducedKg).toBe(5150);
    expect(summary.totals.totalWithinBatchSoldKg).toBe(4286.9265);
    expect(summary.totals.totalExcessOversellKg).toBe(295.18);
    expect(summary.totals.totalAttributedSalesKg).toBe(4582.1065);
    expect(summary.totals.signedNetCandleRemainingKg).toBe(567.8935);
    expect(summary.totals.negativeBatchCount).toBe(3);
    expect(summary.totals.unverifiedProductionTotalKg).toBe(4900);

    const b0 = summary.batches.find((b) => b.batchNumber === 'BATCH-000');
    const b1 = summary.batches.find((b) => b.batchNumber === 'BATCH-001');
    const b2 = summary.batches.find((b) => b.batchNumber === 'BATCH TWO');
    const b3 = summary.batches.find((b) => b.batchNumber === 'BATCH-003');

    expect(b0?.remainingQty).toBe(14.44);
    expect(b1?.remainingQty).toBe(-25.7);
    expect(b2?.remainingQty).toBe(-9.8997);
    expect(b3?.remainingQty).toBe(-259.5803);

    const unverifiedProds = await prisma.production.findMany({
      where: { productionNumber: { in: ['PROD-2026-0004', 'PROD-2026-0005'] } },
      select: { productionNumber: true, quantityProduced: true, physicalOutputStatus: true },
    });
    expect(unverifiedProds).toHaveLength(2);
    expect(round4(unverifiedProds.reduce((s, p) => s + Number(p.quantityProduced), 0))).toBe(1110);
    for (const p of unverifiedProds) {
      expect(p.physicalOutputStatus).toBe('UNVERIFIED');
    }

    const matchedPos = await prisma.purchaseOrder.findMany({
      where: {
        poNumber: {
          in: [
            'PO-2026-0001',
            'PO-2026-0002',
            'PO-2026-0003',
            'PO-2026-0004',
            'PO-2026-0005',
            'PO-2026-0006',
            'PO-2026-0009',
          ],
        },
      },
      select: { poNumber: true, status: true, procurementMatchStatus: true },
    });
    expect(matchedPos).toHaveLength(7);
    for (const po of matchedPos) {
      expect(po.status).toBe('DRAFT');
      expect(po.procurementMatchStatus).toBe('PROBABLE_BATCH_MATCH_UNRECEIPTED');
    }
  });

  it('Scenario 2: InventoryLedger rejects duplicate idempotency keys and skips idempotently without 25P02', async () => {
    const key = `${RUN_TAG}:LEDGER_IDEM_1`;
    const first = await runTx(async (tx) =>
      InventoryLedgerService.append(tx, {
        idempotencyKey: key,
        itemType: 'FINISHED_CANDLE',
        eventType: 'RECONCILIATION_ADJ',
        direction: 'IN',
        quantity: 10,
        beforeQty: 0,
        afterQty: 10,
        notes: 'Idempotency unit test',
      })
    );
    expect(first.created).toBe(true);

    // Duplicate with onDuplicate='skip' survives inside active tx without Postgres 25P02 abort
    const skippedRes = await runTx(async (tx) => {
      const skipped = await InventoryLedgerService.append(tx, {
        idempotencyKey: key,
        itemType: 'FINISHED_CANDLE',
        eventType: 'RECONCILIATION_ADJ',
        direction: 'IN',
        quantity: 10,
        beforeQty: 0,
        afterQty: 10,
        onDuplicate: 'skip',
      });
      const followUp = await tx.inventoryLedger.count({ where: { idempotencyKey: key } });
      return { skipped, followUp };
    });
    expect(skippedRes.skipped.created).toBe(false);
    expect(skippedRes.followUp).toBe(1);

    await expect(
      runTx(async (tx) =>
        InventoryLedgerService.append(tx, {
          idempotencyKey: key,
          itemType: 'FINISHED_CANDLE',
          eventType: 'RECONCILIATION_ADJ',
          direction: 'IN',
          quantity: 10,
          beforeQty: 0,
          afterQty: 10,
        })
      )
    ).rejects.toThrow(IdempotencyConflictError);
  });

  it('Scenario 3A: Enforces requestId deduplication and safe qty+weight edit deltas cleanly', async () => {
    const oldBatch = await runTx(async (tx) =>
      PurchaseWaxService.createBatch(tx, {
        batchNumber: `${RUN_TAG}_Z_OLD_3A`,
        productId: testProductId,
        purchaseDate: new Date('2020-01-01T00:00:00Z'),
        waxInitialQty: 600,
        waxRate: 100,
        waxStock: 0,
        producedQty: 600,
        sellingPrice: 350,
        userId: testUserId,
      })
    );
    createdBatchIds.push(oldBatch.id);

    const newBatch = await runTx(async (tx) =>
      PurchaseWaxService.createBatch(tx, {
        batchNumber: `${RUN_TAG}_A_NEW_3A`,
        productId: testProductId,
        purchaseDate: new Date('2020-01-02T00:00:00Z'),
        waxInitialQty: 400,
        waxRate: 100,
        waxStock: 0,
        producedQty: 400,
        sellingPrice: 350,
        userId: testUserId,
      })
    );
    createdBatchIds.push(newBatch.id);

    // Multi-batch FIFO sale: 50 units x 10 KG = 500 KG, then edit to 70 x 10 = 700 KG -> 600 OLD + 100 NEW
    const saleRes = await runTx(async (tx) =>
      SalesStockService.createSalesOrder(tx, {
        orderNumber: `${RUN_TAG}_SO_3A`,
        customerId: testCustomerId,
        status: 'CONFIRMED',
        requestId: `${RUN_TAG}_REQ_SO_3A`,
        createdBy: testUserId,
        items: [{ productId: testProductId, quantity: 50, weightPerUnit: 10, unitPrice: 3500 }],
      })
    );
    createdOrderIds.push(saleRes.order.id);
    expect(saleRes.deduplicated).toBe(false);

    const dupRes = await runTx(async (tx) =>
      SalesStockService.createSalesOrder(tx, {
        orderNumber: `${RUN_TAG}_SO_3A_DUP`,
        customerId: testCustomerId,
        status: 'CONFIRMED',
        requestId: `${RUN_TAG}_REQ_SO_3A`,
        createdBy: testUserId,
        items: [{ productId: testProductId, quantity: 50, weightPerUnit: 10, unitPrice: 3500 }],
      })
    );
    expect(dupRes.deduplicated).toBe(true);

    await runTx(async (tx) =>
      SalesStockService.updateSalesOrder(tx, {
        orderId: saleRes.order.id,
        userId: testUserId,
        status: 'DELIVERED',
        quantity: 70,
        weightPerUnit: 10,
      })
    );
    expect((await prisma.batch.findUnique({ where: { id: oldBatch.id } }))?.remainingQty).toBe(0);
    expect((await prisma.batch.findUnique({ where: { id: newBatch.id } }))?.remainingQty).toBe(300);

    await runTx(async (tx) => SalesStockService.deleteSalesOrders(tx, [saleRes.order.id], testUserId));
    expect((await prisma.batch.findUnique({ where: { id: oldBatch.id } }))?.remainingQty).toBe(600);
    expect((await prisma.batch.findUnique({ where: { id: newBatch.id } }))?.remainingQty).toBe(400);
  });

  it('Scenario 3B: Prevents double stock restoration across partial return, repeated updates, cancel -> returned, and delete', async () => {
    const batch = await runTx(async (tx) =>
      PurchaseWaxService.createBatch(tx, {
        batchNumber: `${RUN_TAG}_B_3B`,
        productId: testProductId,
        purchaseDate: new Date('2020-01-01T01:00:00Z'),
        waxInitialQty: 500,
        waxRate: 100,
        waxStock: 0,
        producedQty: 500,
        sellingPrice: 350,
        userId: testUserId,
      })
    );
    createdBatchIds.push(batch.id);

    const saleRes = await runTx(async (tx) =>
      SalesStockService.createSalesOrder(tx, {
        orderNumber: `${RUN_TAG}_SO_3B`,
        customerId: testCustomerId,
        status: 'DELIVERED',
        createdBy: testUserId,
        items: [{ productId: testProductId, quantity: 40, weightPerUnit: 10, unitPrice: 3500, preferredBatchIds: [batch.id] }],
      })
    );
    createdOrderIds.push(saleRes.order.id);
    expect((await prisma.batch.findUnique({ where: { id: batch.id } }))?.remainingQty).toBe(100);

    // Partial return (15 units = 150 KG restored -> active 250 KG, remaining 250 KG) + repeated identical update cannot double restore
    await runTx(async (tx) => {
      await SalesStockService.updateSalesOrder(tx, {
        orderId: saleRes.order.id,
        userId: testUserId,
        status: 'PARTIALLY_RETURNED',
        returnedQty: 15,
      });
      await SalesStockService.updateSalesOrder(tx, {
        orderId: saleRes.order.id,
        userId: testUserId,
        status: 'PARTIALLY_RETURNED',
        returnedQty: 15,
      });
    });
    expect((await prisma.batch.findUnique({ where: { id: batch.id } }))?.remainingQty).toBe(250);

    // Cancel (restores remaining 250 KG -> 500 KG) + transition to RETURNED cannot double restore
    await runTx(async (tx) => {
      await SalesStockService.updateSalesOrder(tx, {
        orderId: saleRes.order.id,
        userId: testUserId,
        status: 'CANCELLED',
      });
      await SalesStockService.updateSalesOrder(tx, {
        orderId: saleRes.order.id,
        userId: testUserId,
        status: 'RETURNED',
      });
    });
    expect((await prisma.batch.findUnique({ where: { id: batch.id } }))?.remainingQty).toBe(500);

    // Deleting an already cancelled/returned order cannot restore stock a second time
    await runTx(async (tx) => SalesStockService.deleteSalesOrders(tx, [saleRes.order.id], testUserId));
    expect((await prisma.batch.findUnique({ where: { id: batch.id } }))?.remainingQty).toBe(500);
  });

  it('Scenario 4: Concurrent FOR UPDATE locking prevents overselling when two transactions race on shared capacity', async () => {
    const preSummary = await InventorySummaryService.getSummary(prisma);
    const concQty = Math.ceil(preSummary.totals.positiveBatchRemainingKg * 2) + 500;
    const reqKg = Math.floor(concQty * 0.8);

    const concOld = await runTx(async (tx) =>
      PurchaseWaxService.createBatch(tx, {
        batchNumber: `${RUN_TAG}_CONC_B1`,
        productId: testProductId,
        purchaseDate: new Date('2019-12-31T00:00:00Z'),
        waxInitialQty: concQty,
        waxRate: 100,
        waxStock: 0,
        producedQty: concQty,
        sellingPrice: 350,
        userId: testUserId,
      })
    );
    createdBatchIds.push(concOld.id);

    // Compete for reqKg twice: 1x fits inside concOld (80%), 2x (160% concQty) > warehouse total -> exact 1 winner + 1 InsufficientStockError
    const r1 = runTx(async (tx) =>
      SalesStockService.createSalesOrder(tx, {
        orderNumber: `${RUN_TAG}_CONC_A`,
        customerId: testCustomerId,
        status: 'CONFIRMED',
        createdBy: testUserId,
        items: [{ productId: testProductId, quantity: reqKg, weightPerUnit: 1, unitPrice: 100 }],
      })
    );
    const r2 = runTx(async (tx) =>
      SalesStockService.createSalesOrder(tx, {
        orderNumber: `${RUN_TAG}_CONC_B`,
        customerId: testCustomerId,
        status: 'CONFIRMED',
        createdBy: testUserId,
        items: [{ productId: testProductId, quantity: reqKg, weightPerUnit: 1, unitPrice: 100 }],
      })
    );

    const settled = await Promise.allSettled([r1, r2]);
    const fulfilled = settled.filter((x) => x.status === 'fulfilled') as PromiseFulfilledResult<any>[];
    const rejected = settled.filter((x) => x.status === 'rejected') as PromiseRejectedResult[];

    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0].reason).toBeInstanceOf(InsufficientStockError);

    await runTx(async (tx) => SalesStockService.deleteSalesOrders(tx, [fulfilled[0].value.order.id], testUserId));
  });

  it('Scenario 5: Enforces single wax PO receipt idempotency and blocks duplicate stock on PROBABLE_BATCH_MATCH_UNRECEIPTED PO', async () => {
    if (!origWaxMaterialId) return;
    const waxBefore = (await prisma.rawMaterial.findUnique({ where: { id: origWaxMaterialId } }))?.currentStock ?? 0;

    const po = await prisma.purchaseOrder.create({
      data: {
        poNumber: `${RUN_TAG}_PO_1`,
        supplierId: testSupplierId,
        status: 'ORDERED',
        items: { create: [{ rawMaterialId: origWaxMaterialId, quantity: 25, unitPrice: 100, amount: 2500 }] },
      },
    });
    createdPoIds.push(po.id);

    const rec1 = await runTx(async (tx) =>
      PurchaseWaxService.receivePurchaseOrder(tx, { poId: po.id, userId: testUserId })
    );
    expect(rec1.alreadyPosted).toBe(false);
    const rec2 = await runTx(async (tx) =>
      PurchaseWaxService.receivePurchaseOrder(tx, { poId: po.id, userId: testUserId })
    );
    expect(rec2.alreadyPosted).toBe(true);

    const rmAfter = await prisma.rawMaterial.findUnique({ where: { id: origWaxMaterialId } });
    expect(round4((rmAfter?.currentStock ?? 0) - waxBefore)).toBe(25);

    const matchedPo = await prisma.purchaseOrder.create({
      data: {
        poNumber: `${RUN_TAG}_PO_MATCHED`,
        supplierId: testSupplierId,
        status: 'DRAFT',
        procurementMatchStatus: 'PROBABLE_BATCH_MATCH_UNRECEIPTED',
        items: { create: [{ rawMaterialId: origWaxMaterialId, quantity: 50, unitPrice: 100, amount: 5000 }] },
      },
    });
    createdPoIds.push(matchedPo.id);

    await expect(
      runTx(async (tx) => PurchaseWaxService.receivePurchaseOrder(tx, { poId: matchedPo.id, userId: testUserId }))
    ).rejects.toThrow(ConflictError);

    const verified = await runTx(async (tx) =>
      PurchaseWaxService.receivePurchaseOrder(tx, {
        poId: matchedPo.id,
        userId: testUserId,
        confirmAlreadyInBatch: true,
      })
    );
    expect(verified.verifiedWithoutDuplicateStock).toBe(true);
    const rmNoDup = await prisma.rawMaterial.findUnique({ where: { id: origWaxMaterialId } });
    expect(round4((rmNoDup?.currentStock ?? 0) - waxBefore)).toBe(25);
  });

  it('Scenario 6A: Allocates multi-batch FIFO wax production, reverts cleanly, and guards historical batch deletion', async () => {
    const waxB1 = await runTx(async (tx) =>
      PurchaseWaxService.createBatch(tx, {
        batchNumber: `${RUN_TAG}_WAX_1`,
        purchaseDate: new Date('2020-01-01T00:00:00Z'),
        waxInitialQty: 40,
        waxRate: 90,
        waxStock: 40,
        producedQty: 0,
        userId: testUserId,
      })
    );
    createdBatchIds.push(waxB1.id);

    const waxB2 = await runTx(async (tx) =>
      PurchaseWaxService.createBatch(tx, {
        batchNumber: `${RUN_TAG}_WAX_2`,
        purchaseDate: new Date('2020-01-02T00:00:00Z'),
        waxInitialQty: 60,
        waxRate: 95,
        waxStock: 60,
        producedQty: 0,
        userId: testUserId,
      })
    );
    createdBatchIds.push(waxB2.id);

    const prodRes = await runTx(async (tx) =>
      ProductionStockService.createProductionRun(tx, {
        productionNumber: `${RUN_TAG}_PROD_1`,
        operatorId: testUserId,
        preferredBatchId: waxB1.id,
        waxUsed: 70,
        quantityProduced: 70,
        requestId: `${RUN_TAG}_REQ_PROD_1`,
      })
    );
    createdProdIds.push(prodRes.production!.id);
    expect(prodRes.production!.batchAllocations).toHaveLength(2);
    expect((await prisma.batch.findUnique({ where: { id: waxB1.id } }))?.waxStock).toBe(0);
    expect((await prisma.batch.findUnique({ where: { id: waxB2.id } }))?.waxStock).toBe(30);

    // Historical batch deletion guard
    await expect(
      runTx(async (tx) => PurchaseWaxService.deleteBatchGuarded(tx, waxB1.id, testUserId))
    ).rejects.toThrow(ConflictError);

    // Reverting production restores waxStock accurately
    await runTx(async (tx) => ProductionStockService.deleteProductionRun(tx, prodRes.production!.id, testUserId));
    expect((await prisma.batch.findUnique({ where: { id: waxB1.id } }))?.waxStock).toBe(40);
    expect((await prisma.batch.findUnique({ where: { id: waxB2.id } }))?.waxStock).toBe(60);

    // Unreferenced batch deletes cleanly
    const cleanBatch = await runTx(async (tx) =>
      PurchaseWaxService.createBatch(tx, {
        batchNumber: `${RUN_TAG}_CLEAN_DEL`,
        waxInitialQty: 0,
        waxStock: 0,
        producedQty: 0,
        userId: testUserId,
      })
    );
    createdAuditEntityIds.push(cleanBatch.id);
    const delRes = await runTx(async (tx) => PurchaseWaxService.deleteBatchGuarded(tx, cleanBatch.id, testUserId));
    expect(delRes.deletedId).toBe(cleanBatch.id);
  });

  it('Scenario 6B: Sold-candles guard blocks production reversal until dependent sale is deleted', async () => {
    const waxB = await runTx(async (tx) =>
      PurchaseWaxService.createBatch(tx, {
        batchNumber: `${RUN_TAG}_WAX_GUARD`,
        purchaseDate: new Date('2020-01-02T06:00:00Z'),
        waxInitialQty: 50,
        waxRate: 95,
        waxStock: 50,
        producedQty: 0,
        userId: testUserId,
      })
    );
    createdBatchIds.push(waxB.id);

    const prodGuard = await runTx(async (tx) =>
      ProductionStockService.createProductionRun(tx, {
        productionNumber: `${RUN_TAG}_PROD_GUARD`,
        operatorId: testUserId,
        preferredBatchId: waxB.id,
        waxUsed: 50,
        quantityProduced: 50,
      })
    );
    createdProdIds.push(prodGuard.production!.id);

    const guardSale = await runTx(async (tx) =>
      SalesStockService.createSalesOrder(tx, {
        orderNumber: `${RUN_TAG}_SO_GUARD`,
        customerId: testCustomerId,
        status: 'DELIVERED',
        createdBy: testUserId,
        items: [{ productId: testProductId, quantity: 20, weightPerUnit: 1, unitPrice: 350, preferredBatchIds: [waxB.id] }],
      })
    );
    createdOrderIds.push(guardSale.order.id);

    await expect(
      runTx(async (tx) => ProductionStockService.deleteProductionRun(tx, prodGuard.production!.id, testUserId))
    ).rejects.toThrow(ConflictError);

    await runTx(async (tx) => SalesStockService.deleteSalesOrders(tx, [guardSale.order.id], testUserId));
    await runTx(async (tx) => ProductionStockService.deleteProductionRun(tx, prodGuard.production!.id, testUserId));
    expect((await prisma.batch.findUnique({ where: { id: waxB.id } }))?.waxStock).toBe(50);
    expect((await prisma.batch.findUnique({ where: { id: waxB.id } }))?.producedQty).toBe(0);
  });

  it('Scenario 7: Bulk import deducts batch stock atomically, deduplicates repeats, and preserves InventorySummaryService parity', async () => {
    const impBatch = await runTx(async (tx) =>
      PurchaseWaxService.createBatch(tx, {
        batchNumber: `${RUN_TAG}_IMP_B1`,
        productId: testProductId,
        purchaseDate: new Date('2020-01-03T00:00:00Z'),
        waxInitialQty: 100,
        waxRate: 100,
        waxStock: 0,
        producedQty: 100,
        sellingPrice: 350,
        userId: testUserId,
      })
    );
    createdBatchIds.push(impBatch.id);

    const validatedRow = {
      rowIndex: 1,
      rawRow: {},
      normalizedData: {
        customerName: `Integration Test Customer ${RUN_TAG}`,
        batchUsed: `${RUN_TAG}_IMP_B1`,
        orderDate: '2026-12-01',
        deliveryDate: null,
        type: `Integration Test Candle ${RUN_TAG}`,
        quantity: 35,
        productionCost: 3500,
        sellingCost: 350,
        marginPct: 50,
        marginAmount: 8750,
        totalSellingCost: 12250,
        status: 'DELIVERED',
        qtyUnits: 35,
        credit: 0,
      },
      isValid: true,
      errors: [],
      warnings: [],
    };

    const imp1 = await ImportExecutionService.executeImport({
      validatedRows: [validatedRow],
      mode: 'ADD_NEW',
      fileName: `${RUN_TAG}_import.xlsx`,
      fileSize: 1024,
      mappingUsed: {},
      user: { id: testUserId, name: 'Test Runner' },
    });
    expect(imp1.createdCount).toBe(1);
    expect(imp1.failedCount).toBe(0);

    const bAfterImp1 = await prisma.batch.findUnique({ where: { id: impBatch.id } });
    expect(bAfterImp1?.soldQty).toBe(35);
    expect(bAfterImp1?.remainingQty).toBe(65);

    const imp2 = await ImportExecutionService.executeImport({
      validatedRows: [validatedRow],
      mode: 'ADD_NEW',
      fileName: `${RUN_TAG}_import.xlsx`,
      fileSize: 1024,
      mappingUsed: {},
      user: { id: testUserId, name: 'Test Runner' },
    });
    expect(imp2.skippedCount).toBe(1);
    expect(imp2.createdCount).toBe(0);

    const bAfterImp2 = await prisma.batch.findUnique({ where: { id: impBatch.id } });
    expect(bAfterImp2?.soldQty).toBe(35);
    expect(bAfterImp2?.remainingQty).toBe(65);

    const summary = await InventorySummaryService.getSummary(prisma);
    const sumProduced = round4(summary.batches.reduce((s, b) => s + b.producedQty, 0));
    const sumAttributed = round4(summary.batches.reduce((s, b) => s + b.totalAttributedSalesKg, 0));
    const sumRemaining = round4(summary.batches.reduce((s, b) => s + b.remainingQty, 0));
    const sumWax = round4(summary.batches.reduce((s, b) => s + b.waxStock, 0));

    expect(sumProduced).toBe(summary.totals.totalProducedKg);
    expect(sumAttributed).toBe(summary.totals.totalAttributedSalesKg);
    expect(sumRemaining).toBe(summary.totals.signedNetCandleRemainingKg);
    expect(sumRemaining).toBe(round4(sumProduced - sumAttributed));
    expect(sumWax).toBe(summary.totals.batchWaxStockKg);
  });
});
