import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import jwt from 'jsonwebtoken';
import { NextRequest } from 'next/server';
import { PUT as putSalesOrderRoute } from '@/app/api/sales/[id]/route';
import { GET as getSalesInvoicesList } from '@/app/api/sales/invoices/list/route';
import prisma from '@/lib/db';
import {
  buildConsistentInvoiceSummary,
  computeSalesOrderTotals,
  detectHistoricalOrderPriceDiscrepancy,
  resolveHydratedUnitPrice,
} from '@/lib/sales-pricing';
import {
  ConflictError,
  InventoryError,
  PurchaseWaxService,
  SalesStockService,
} from '@/lib/services/inventory';
import { ImportExecutionService } from '@/lib/services/import/ImportExecutionService';

const RUN_TAG = `TEST_PS_${Date.now()}`;
const TX_OPTS = { maxWait: 15000, timeout: 45000 };
const runTx = <T>(fn: (tx: any) => Promise<T>): Promise<T> => prisma.$transaction(fn, TX_OPTS);

describe('Sales Order Price Synchronization, Validation, Concurrency & Integrity', () => {
  let testUserId = '';
  let testUserName = '';
  let testUserEmail = '';
  let testCustomerId = '';
  let testCustomerName = '';
  let productWhiteId = '';
  let productStandId = '';
  let batchId = '';
  let authToken = '';

  const makePutReq = (orderId: string, body: Record<string, any>) =>
    new NextRequest(`http://localhost:3000/api/sales/${orderId}`, {
      method: 'PUT',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${authToken}`,
      },
      body: JSON.stringify(body),
    });

  beforeAll(async () => {
    const existingUser = await prisma.user.findFirst({ orderBy: { createdAt: 'asc' } });
    if (!existingUser) {
      throw new Error('Expected at least one user in database for integration tests');
    }
    testUserId = existingUser.id;
    testUserName = existingUser.name;
    testUserEmail = existingUser.email;

    const secret = process.env.JWT_SECRET || 'tripidio-jwt-secret-key-change-in-production-2026';
    authToken = jwt.sign({ userId: testUserId, email: testUserEmail, role: 'SUPER_ADMIN' }, secret);

    const customer = await prisma.customer.create({
      data: {
        customerId: `${RUN_TAG}_CUST`,
        name: `Price Sync Test Customer ${RUN_TAG}`,
        status: 'ACTIVE',
      },
    });
    testCustomerId = customer.id;
    testCustomerName = customer.name;

    const whiteProd = await prisma.product.create({
      data: {
        name: `${RUN_TAG} WHITE CANDLE`,
        sku: `${RUN_TAG}_WHITE`,
        unit: 'KG',
        sellingPrice: 192,
        mrp: 300,
        weightKg: 1,
      },
    });
    productWhiteId = whiteProd.id;

    const standProd = await prisma.product.create({
      data: {
        name: `${RUN_TAG} STAND CANDLE`,
        sku: `${RUN_TAG}_STAND`,
        unit: 'PACK',
        sellingPrice: 41,
        mrp: 50,
        weightKg: 0.16,
      },
    });
    productStandId = standProd.id;

    const batch = await runTx(async (tx) =>
      PurchaseWaxService.createBatch(tx, {
        batchNumber: `${RUN_TAG}_BATCH`,
        productId: null,
        purchaseDate: new Date('2019-01-01T00:00:00Z'),
        waxInitialQty: 1500,
        waxRate: 161,
        waxStock: 0,
        producedQty: 1500,
        sellingPrice: 192,
        userId: testUserId,
      })
    );
    batchId = batch.id;
  });

  afterAll(async () => {
    try {
      const orders = await prisma.salesOrder.findMany({
        where: {
          OR: [
            { orderNumber: { startsWith: RUN_TAG } },
            ...(testCustomerId ? [{ customerId: testCustomerId }] : []),
          ],
        },
        select: { id: true, orderNumber: true },
      });
      if (orders.length > 0) {
        const orderIds = orders.map((o) => o.id);
        await prisma.invoice.deleteMany({ where: { orderId: { in: orderIds } } });
        await runTx(async (tx) => SalesStockService.deleteSalesOrders(tx, orderIds, testUserId));
        await prisma.inventoryLedger.deleteMany({
          where: { referenceOrderNumber: { in: orders.map((o) => o.orderNumber) } },
        });
        await prisma.auditLog.deleteMany({ where: { entityId: { in: orderIds } } });
      }

      await prisma.importHistory.deleteMany({ where: { fileName: { startsWith: RUN_TAG } } });

      if (batchId) {
        await prisma.inventoryLedger.deleteMany({
          where: { OR: [{ batchId }, { intendedBatchId: batchId }] },
        });
        await prisma.salesOrderBatchAllocation.deleteMany({
          where: { OR: [{ batchId }, { intendedBatchId: batchId }] },
        });
        await prisma.batch.deleteMany({ where: { id: batchId } });
        await prisma.auditLog.deleteMany({ where: { entityId: batchId } });
      }

      if (testCustomerId) await prisma.customer.deleteMany({ where: { id: testCustomerId } });
      const prodIds = [productWhiteId, productStandId].filter(Boolean);
      if (prodIds.length > 0) await prisma.product.deleteMany({ where: { id: { in: prodIds } } });
    } finally {
      await prisma.$disconnect();
    }
  });

  it('1 & 4. Change Rs. 192 -> Rs. 191 for 150 KG (price-only without changing quantity) updates all totals consistently', async () => {
    const created = await runTx(async (tx) =>
      SalesStockService.createSalesOrder(tx, {
        orderNumber: `${RUN_TAG}_191`,
        customerId: testCustomerId,
        status: 'PENDING',
        paymentMethod: 'CASH',
        createdBy: testUserId,
        notesObj: {
          productId: productWhiteId,
          weightPerUnit: 1,
          quantityUnits: 150,
          productionCostPerUnit: 167,
          unitSellingPrice: '192',
          sellingCost: '192.00',
        },
        items: [{ productId: productWhiteId, quantity: 150, weightPerUnit: 1, unitPrice: 192, preferredBatchIds: [batchId] }],
      })
    );

    const updated = await runTx(async (tx) =>
      SalesStockService.updateSalesOrder(tx, {
        orderId: created.order.id,
        userId: testUserId,
        quantity: 150,
        weightPerUnit: 1,
        unitPrice: 191,
        totalAmount: 28650,
        expectedStockVersion: created.order.stockVersion,
      })
    );

    expect(updated.deltaKg).toBe(0);
    expect(updated.order.subtotal).toBe(28650);
    expect(updated.order.totalAmount).toBe(28650);
    expect(updated.order.revenue).toBe(28650);
    expect(updated.order.paidAmount).toBe(28650);
    expect(updated.order.outstanding).toBe(0);
    expect(updated.order.items[0].quantity).toBe(150);
    expect(updated.order.items[0].unitPrice).toBe(191);
    expect(updated.order.items[0].amount).toBe(28650);

    const parsedNotes = JSON.parse(updated.order.notes || '{}');
    expect(parsedNotes.unitSellingPrice).toBe('191');
    expect(parsedNotes.sellingCost).toBe('191.00');
    expect(parsedNotes.profitAmt).toBe(3600);
    expect(Number(parsedNotes.productionCost)).toBe(25050);
  });

  it('2 & 10. Change Rs. 192 -> Rs. 190 for 60 KG and verify Invoice / Proforma / List API parity', async () => {
    const created = await runTx(async (tx) =>
      SalesStockService.createSalesOrder(tx, {
        orderNumber: `${RUN_TAG}_190`,
        customerId: testCustomerId,
        status: 'CONFIRMED',
        paymentMethod: 'CASH',
        createdBy: testUserId,
        notesObj: {
          productId: productWhiteId,
          weightPerUnit: 1,
          quantityUnits: 60,
          productionCostPerUnit: 160,
        },
        items: [{ productId: productWhiteId, quantity: 60, weightPerUnit: 1, unitPrice: 192, preferredBatchIds: [batchId] }],
      })
    );

    const putRes = await putSalesOrderRoute(
      makePutReq(created.order.id, {
        status: 'DELIVERED',
        quantity: 60,
        unitPrice: 190,
        totalAmount: 11400,
        expectedStockVersion: created.order.stockVersion,
      }),
      { params: Promise.resolve({ id: created.order.id }) }
    );
    expect(putRes.status).toBe(200);
    const body = await putRes.json();
    expect(body.data.subtotal).toBe(11400);
    expect(body.data.totalAmount).toBe(11400);
    expect(body.data.items[0].unitPrice).toBe(190);
    expect(body.data.items[0].amount).toBe(11400);

    // Check DB Invoice generated/synced on DELIVERED + Invoices List API uses shared pricing summary
    const inv = await prisma.invoice.findUnique({ where: { orderId: created.order.id } });
    expect(inv?.subtotal).toBe(11400);
    expect(inv?.totalAmount).toBe(11400);
    expect(inv?.paidAmount).toBe(11400);
    expect(inv?.outstanding).toBe(0);

    const invListReq = new NextRequest(
      `http://localhost:3000/api/sales/invoices/list?search=${encodeURIComponent(testCustomerName)}`,
      { headers: { authorization: `Bearer ${authToken}` } }
    );
    const invListRes = await getSalesInvoicesList(invListReq);
    expect(invListRes.status).toBe(200);
    const invListJson = await invListRes.json();
    const matched = invListJson.data.data.find((x: any) => x.orderNumber === `${RUN_TAG}_190`);
    expect(matched).toBeDefined();
    expect(matched.totalAmount).toBe(11400);
    expect(matched.items[0].price).toBe(190);
    expect(matched.items[0].taxable).toBe(11400);
    expect(matched.items[0].total).toBe(11400);

    const proforma = buildConsistentInvoiceSummary(body.data, JSON.parse(body.data.notes || '{}'));
    expect(proforma.items[0].rate).toBe(190);
    expect(proforma.items[0].amount).toBe(11400);
    expect(proforma.grandTotal).toBe(11400);
  });

  it('3 & 6. Multi-item order edit with discounts, GST, CGST/SGST & transport recalculates consistently and rejects conflicting totals', async () => {
    const multi = await runTx(async (tx) =>
      SalesStockService.createSalesOrder(tx, {
        orderNumber: `${RUN_TAG}_MULTI`,
        customerId: testCustomerId,
        status: 'CONFIRMED',
        paymentMethod: 'CREDIT',
        paidAmount: 1000,
        discount: 200,
        transportCharge: 100,
        createdBy: testUserId,
        items: [
          { productId: productWhiteId, quantity: 20, weightPerUnit: 1, unitPrice: 192, gstRate: 18, preferredBatchIds: [batchId] },
          { productId: productStandId, quantity: 10, weightPerUnit: 0.16, unitPrice: 41, gstRate: 18, preferredBatchIds: [batchId] },
        ],
      })
    );

    expect(multi.order.subtotal).toBe(4250);
    expect(multi.order.taxableAmount).toBe(4050);
    expect(multi.order.totalGst).toBe(729);
    expect(multi.order.cgst).toBe(364.5);
    expect(multi.order.sgst).toBe(364.5);
    expect(multi.order.totalAmount).toBe(4879);

    // Reject conflicting totalAmount when explicit item prices disagree with supplied header total
    await expect(
      runTx(async (tx) =>
        SalesStockService.updateSalesOrder(tx, {
          orderId: multi.order.id,
          userId: testUserId,
          discount: 150,
          totalAmount: 9999,
          items: [
            { id: multi.order.items[0].id, productId: productWhiteId, quantity: 25, weightPerUnit: 1, unitPrice: 190, gstRate: 18 },
            { id: multi.order.items[1].id, productId: productStandId, quantity: 10, weightPerUnit: 0.16, unitPrice: 45, gstRate: 18 },
          ],
        })
      )
    ).rejects.toThrow(InventoryError);

    // Valid multi-item edit with discount & transport preserved: 25*190 (4750) + 10*45 (450) = 5200 - 150 disc = 5050 taxable + 909 GST + 100 transport = 6059
    const updatedMulti = await runTx(async (tx) =>
      SalesStockService.updateSalesOrder(tx, {
        orderId: multi.order.id,
        userId: testUserId,
        discount: 150,
        transportCharge: 100,
        expectedStockVersion: multi.order.stockVersion,
        items: [
          { id: multi.order.items[0].id, productId: productWhiteId, quantity: 25, weightPerUnit: 1, unitPrice: 190, gstRate: 18 },
          { id: multi.order.items[1].id, productId: productStandId, quantity: 10, weightPerUnit: 0.16, unitPrice: 45, gstRate: 18 },
        ],
      })
    );

    expect(updatedMulti.order.subtotal).toBe(5200);
    expect(updatedMulti.order.discount).toBe(150);
    expect(updatedMulti.order.taxableAmount).toBe(5050);
    expect(updatedMulti.order.totalGst).toBe(909);
    expect(updatedMulti.order.cgst).toBe(454.5);
    expect(updatedMulti.order.sgst).toBe(454.5);
    expect(updatedMulti.order.transportCharge).toBe(100);
    expect(updatedMulti.order.totalAmount).toBe(6059);
    expect(updatedMulti.order.items[0].unitPrice).toBe(190);
    expect(updatedMulti.order.items[0].amount).toBe(4750);
    expect(updatedMulti.order.items[1].unitPrice).toBe(45);
    expect(updatedMulti.order.items[1].amount).toBe(450);

    // Also verify pure percent-discount + interstate IGST helper math
    const pctGst = computeSalesOrderTotals({
      items: [{ quantity: 10, unitPrice: 200, gstRate: 18 }],
      discountPercent: 10,
      transportCharge: 50,
      isInterstate: true,
    });
    expect(pctGst.subtotal).toBe(2000);
    expect(pctGst.discount).toBe(200);
    expect(pctGst.taxableAmount).toBe(1800);
    expect(pctGst.igst).toBe(324);
    expect(pctGst.cgst).toBe(0);
    expect(pctGst.totalAmount).toBe(2174);
  });

  it('5. Change quantity without changing price adjusts stock FIFO & totals while keeping unitPrice exact', async () => {
    const batchBefore = (await prisma.batch.findUnique({ where: { id: batchId } }))!.remainingQty;

    const sale = await runTx(async (tx) =>
      SalesStockService.createSalesOrder(tx, {
        orderNumber: `${RUN_TAG}_QTY_ONLY`,
        customerId: testCustomerId,
        status: 'CONFIRMED',
        paymentMethod: 'CASH',
        createdBy: testUserId,
        items: [{ productId: productWhiteId, quantity: 40, weightPerUnit: 1, unitPrice: 191, preferredBatchIds: [batchId] }],
      })
    );
    expect((await prisma.batch.findUnique({ where: { id: batchId } }))!.remainingQty).toBe(batchBefore - 40);

    const qtyDown = await runTx(async (tx) =>
      SalesStockService.updateSalesOrder(tx, {
        orderId: sale.order.id,
        userId: testUserId,
        quantity: 25,
      })
    );
    expect(qtyDown.deltaKg).toBe(-15);
    expect((await prisma.batch.findUnique({ where: { id: batchId } }))!.remainingQty).toBe(batchBefore - 25);
    expect(qtyDown.order.items[0].unitPrice).toBe(191);
    expect(qtyDown.order.items[0].amount).toBe(4775);
    expect(qtyDown.order.totalAmount).toBe(4775);

    const qtyUp = await runTx(async (tx) =>
      SalesStockService.updateSalesOrder(tx, {
        orderId: sale.order.id,
        userId: testUserId,
        quantity: 35,
      })
    );
    expect(qtyUp.deltaKg).toBe(10);
    expect((await prisma.batch.findUnique({ where: { id: batchId } }))!.remainingQty).toBe(batchBefore - 35);
    expect(qtyUp.order.items[0].unitPrice).toBe(191);
    expect(qtyUp.order.items[0].amount).toBe(6685);
    expect(qtyUp.order.totalAmount).toBe(6685);
  });

  it('7. Edit a partially paid CREDIT order preserves advance payment and recalculates outstanding & paymentStatus', async () => {
    const partial = await runTx(async (tx) =>
      SalesStockService.createSalesOrder(tx, {
        orderNumber: `${RUN_TAG}_PARTIAL`,
        customerId: testCustomerId,
        status: 'CONFIRMED',
        paymentMethod: 'CREDIT',
        paidAmount: 2000,
        createdBy: testUserId,
        items: [{ productId: productWhiteId, quantity: 30, weightPerUnit: 1, unitPrice: 192, preferredBatchIds: [batchId] }],
      })
    );
    expect(partial.order.totalAmount).toBe(5760);
    expect(partial.order.paidAmount).toBe(2000);
    expect(partial.order.outstanding).toBe(3760);
    expect(partial.order.paymentStatus).toBe('PARTIAL');

    // Reduce unit price 192 -> 190 without resetting paidAmount => 5700 total, 2000 paid, 3700 outstanding
    const edited = await runTx(async (tx) =>
      SalesStockService.updateSalesOrder(tx, {
        orderId: partial.order.id,
        userId: testUserId,
        unitPrice: 190,
      })
    );
    expect(edited.order.totalAmount).toBe(5700);
    expect(edited.order.paidAmount).toBe(2000);
    expect(edited.order.outstanding).toBe(3700);
    expect(edited.order.creditAmount).toBe(3700);
    expect(edited.order.paymentStatus).toBe('PARTIAL');

    // Reject contradictory paidAmount + outstanding != totalAmount on CREDIT order
    await expect(
      runTx(async (tx) =>
        SalesStockService.updateSalesOrder(tx, {
          orderId: partial.order.id,
          userId: testUserId,
          unitPrice: 191,
          paidAmount: 2000,
          outstanding: 9999,
        })
      )
    ).rejects.toThrow(InventoryError);
  });

  it('8 & 9. Edit a fully paid order and reopen from DB to confirm saved unitPrice hydrates consistently', async () => {
    const fullPaid = await runTx(async (tx) =>
      SalesStockService.createSalesOrder(tx, {
        orderNumber: `${RUN_TAG}_FULLPAID`,
        customerId: testCustomerId,
        status: 'DELIVERED',
        paymentMethod: 'CASH',
        createdBy: testUserId,
        notesObj: { productId: productWhiteId, weightPerUnit: 1, quantityUnits: 20, productionCostPerUnit: 161 },
        items: [{ productId: productWhiteId, quantity: 20, weightPerUnit: 1, unitPrice: 192, preferredBatchIds: [batchId] }],
      })
    );
    expect(fullPaid.order.paidAmount).toBe(3840);
    expect(fullPaid.order.outstanding).toBe(0);
    expect(fullPaid.order.paymentStatus).toBe('PAID');

    await runTx(async (tx) =>
      SalesStockService.updateSalesOrder(tx, {
        orderId: fullPaid.order.id,
        userId: testUserId,
        unitPrice: 190,
      })
    );

    // Reopen order fresh from PostgreSQL (simulating Desktop & Mobile reopen)
    const reopened = await prisma.salesOrder.findUniqueOrThrow({
      where: { id: fullPaid.order.id },
      include: { items: true },
    });
    expect(reopened.subtotal).toBe(3800);
    expect(reopened.totalAmount).toBe(3800);
    expect(reopened.paidAmount).toBe(3800);
    expect(reopened.outstanding).toBe(0);
    expect(reopened.paymentStatus).toBe('PAID');
    expect(reopened.items[0].unitPrice).toBe(190);
    expect(reopened.items[0].amount).toBe(3800);

    const hydrated = resolveHydratedUnitPrice({
      orderTotalAmount: reopened.totalAmount,
      orderSubtotal: reopened.subtotal,
      orderDiscount: reopened.discount,
      orderTotalGst: reopened.totalGst,
      orderTransportCharge: reopened.transportCharge,
      items: reopened.items,
      notes: JSON.parse(reopened.notes || '{}'),
    });
    expect(hydrated).toBe(190);
  });

  it('11. Simulated failed database update inside transaction rolls back ALL SalesOrder & SalesOrderItem changes', async () => {
    const base = await runTx(async (tx) =>
      SalesStockService.createSalesOrder(tx, {
        orderNumber: `${RUN_TAG}_ROLLBACK`,
        customerId: testCustomerId,
        status: 'CONFIRMED',
        paymentMethod: 'CASH',
        createdBy: testUserId,
        items: [{ productId: productWhiteId, quantity: 25, weightPerUnit: 1, unitPrice: 192, preferredBatchIds: [batchId] }],
      })
    );

    await expect(
      runTx(async (tx) => {
        await SalesStockService.updateSalesOrder(tx, {
          orderId: base.order.id,
          userId: testUserId,
          unitPrice: 185,
        });
        throw new Error('SIMULATED_MID_TX_DB_FAILURE');
      })
    ).rejects.toThrow('SIMULATED_MID_TX_DB_FAILURE');

    const afterRollback = await prisma.salesOrder.findUniqueOrThrow({
      where: { id: base.order.id },
      include: { items: true },
    });
    expect(afterRollback.subtotal).toBe(4800);
    expect(afterRollback.totalAmount).toBe(4800);
    expect(afterRollback.items[0].unitPrice).toBe(192);
    expect(afterRollback.items[0].amount).toBe(4800);
    expect(afterRollback.stockVersion).toBe(base.order.stockVersion);
  });

  it('12 & 13. Price-only edits create zero inventory ledger movements and repeated saves never duplicate stock deductions', async () => {
    const batchBefore = await prisma.batch.findUniqueOrThrow({ where: { id: batchId } });
    const sale = await runTx(async (tx) =>
      SalesStockService.createSalesOrder(tx, {
        orderNumber: `${RUN_TAG}_NO_MOV`,
        customerId: testCustomerId,
        status: 'CONFIRMED',
        paymentMethod: 'CASH',
        createdBy: testUserId,
        items: [{ productId: productWhiteId, quantity: 30, weightPerUnit: 1, unitPrice: 192, preferredBatchIds: [batchId] }],
      })
    );

    const ledgerAfterCreate = await prisma.inventoryLedger.count({ where: { salesOrderId: sale.order.id } });
    const batchAfterCreate = await prisma.batch.findUniqueOrThrow({ where: { id: batchId } });
    expect(ledgerAfterCreate).toBe(1);
    expect(batchAfterCreate.remainingQty).toBe(batchBefore.remainingQty - 30);

    // Repeat price-only edits 3 times in a row (192 -> 191 -> 190 -> 190)
    for (const p of [191, 190, 190]) {
      const res = await runTx(async (tx) =>
        SalesStockService.updateSalesOrder(tx, {
          orderId: sale.order.id,
          userId: testUserId,
          quantity: 30,
          unitPrice: p,
        })
      );
      expect(res.deltaKg).toBe(0);
    }

    const ledgerAfterEdits = await prisma.inventoryLedger.count({ where: { salesOrderId: sale.order.id } });
    const batchAfterEdits = await prisma.batch.findUniqueOrThrow({ where: { id: batchId } });
    const allocsAfterEdits = await prisma.salesOrderBatchAllocation.findMany({ where: { salesOrderId: sale.order.id } });
    const audits = await prisma.auditLog.findMany({
      where: { entityId: sale.order.id, action: 'UPDATE_SALE' },
      orderBy: { createdAt: 'asc' },
    });

    expect(ledgerAfterEdits).toBe(ledgerAfterCreate);
    expect(batchAfterEdits.soldQty).toBe(batchAfterCreate.soldQty);
    expect(batchAfterEdits.remainingQty).toBe(batchAfterCreate.remainingQty);
    expect(batchAfterEdits.waxStock).toBe(batchAfterCreate.waxStock);
    expect(batchAfterEdits.productionCost).toBe(batchAfterCreate.productionCost);
    expect(allocsAfterEdits).toHaveLength(1);
    expect(allocsAfterEdits[0].allocatedWeightKg).toBe(30);
    expect(allocsAfterEdits[0].restoredWeightKg).toBe(0);
    expect(audits).toHaveLength(3);
    expect((audits[0].oldData as any).items[0].unitPrice).toBe(192);
    expect((audits[0].newData as any).items[0].unitPrice).toBe(191);
  });

  it('14. Concurrent edit guard prevents stale session from overwriting newer changes (HTTP 409 / ConflictError)', async () => {
    const orderRes = await runTx(async (tx) =>
      SalesStockService.createSalesOrder(tx, {
        orderNumber: `${RUN_TAG}_CONC_EDIT`,
        customerId: testCustomerId,
        status: 'PENDING',
        paymentMethod: 'CASH',
        createdBy: testUserId,
        items: [{ productId: productWhiteId, quantity: 50, weightPerUnit: 1, unitPrice: 192, preferredBatchIds: [batchId] }],
      })
    );

    const staleVersion = orderRes.order.stockVersion;
    const staleUpdatedAt = orderRes.order.updatedAt;

    // Session A wins with Rs. 191
    const winRes = await putSalesOrderRoute(
      makePutReq(orderRes.order.id, {
        quantity: 50,
        unitPrice: 191,
        totalAmount: 9550,
        expectedStockVersion: staleVersion,
        expectedUpdatedAt: staleUpdatedAt,
      }),
      { params: Promise.resolve({ id: orderRes.order.id }) }
    );
    expect(winRes.status).toBe(200);

    // Session B attempts stale overwrite at old stockVersion with Rs. 195 -> rejected 409 Conflict
    const staleRes = await putSalesOrderRoute(
      makePutReq(orderRes.order.id, {
        quantity: 50,
        unitPrice: 195,
        totalAmount: 9750,
        expectedStockVersion: staleVersion,
        expectedUpdatedAt: staleUpdatedAt,
      }),
      { params: Promise.resolve({ id: orderRes.order.id }) }
    );
    expect(staleRes.status).toBe(409);

    const finalOrder = await prisma.salesOrder.findUniqueOrThrow({
      where: { id: orderRes.order.id },
      include: { items: true },
    });
    expect(finalOrder.items[0].unitPrice).toBe(191);
    expect(finalOrder.totalAmount).toBe(9550);
  });

  it('Import UPDATE_EXISTING keeps unitPrice, amount & payment state synchronized', async () => {
    const baseSale = await runTx(async (tx) =>
      SalesStockService.createSalesOrder(tx, {
        orderNumber: `${RUN_TAG}_IMP`,
        customerId: testCustomerId,
        status: 'DELIVERED',
        paymentMethod: 'CASH',
        createdBy: testUserId,
        items: [{ productId: productWhiteId, quantity: 20, weightPerUnit: 1, unitPrice: 192, preferredBatchIds: [batchId] }],
      })
    );

    const importRes = await ImportExecutionService.executeImport({
      validatedRows: [
        {
          rowIndex: 2,
          rawRow: {},
          isValid: true,
          isDuplicate: true,
          existingOrderId: baseSale.order.id,
          errors: [],
          warnings: [],
          normalizedData: {
            customerName: testCustomerName,
            orderDate: '2026-12-02',
            deliveryDate: null,
            quantity: 25,
            qtyUnits: 25,
            sellingCost: 191,
            totalSellingCost: 4775,
            productionCost: 167,
            marginPct: 12.57,
            marginAmount: 600,
            type: 'WHITE CANDLE',
            batchUsed: `${RUN_TAG}_BATCH`,
            status: 'DELIVERED',
            credit: 0,
          },
        },
      ],
      mode: 'UPDATE_EXISTING',
      batchResolutions: {},
      fileName: `${RUN_TAG}_update.xlsx`,
      fileSize: 1024,
      mappingUsed: {},
      options: {},
      user: { id: testUserId, name: testUserName, email: testUserEmail },
    });

    expect(importRes.updatedCount).toBe(1);
    const refreshed = await prisma.salesOrder.findUniqueOrThrow({
      where: { id: baseSale.order.id },
      include: { items: true },
    });
    expect(refreshed.subtotal).toBe(4775);
    expect(refreshed.totalAmount).toBe(4775);
    expect(refreshed.items[0].quantity).toBe(25);
    expect(refreshed.items[0].unitPrice).toBe(191);
    expect(refreshed.items[0].amount).toBe(4775);
  });

  it('Detects unreconciled historical pricing drift & blocks silent overwrites unless explicitly reconciled', async () => {
    // Create clean order first, then simulate pre-fix historical drift in DB ONLY on this test order
    const legacyTestOrder = await runTx(async (tx) =>
      SalesStockService.createSalesOrder(tx, {
        orderNumber: `${RUN_TAG}_HIST_DRIFT`,
        customerId: testCustomerId,
        status: 'PENDING',
        paymentMethod: 'CASH',
        createdBy: testUserId,
        notesObj: { unitSellingPrice: '191', sellingCost: '191.00' },
        items: [{ productId: productWhiteId, quantity: 10, weightPerUnit: 1, unitPrice: 192, preferredBatchIds: [batchId] }],
      })
    );
    // Simulate stale item rate (192 / 1920) vs header total (1910)
    await prisma.salesOrder.update({
      where: { id: legacyTestOrder.order.id },
      data: { subtotal: 1910, totalAmount: 1910, revenue: 1910, paidAmount: 1910 },
    });

    const drifted = await prisma.salesOrder.findUniqueOrThrow({
      where: { id: legacyTestOrder.order.id },
      include: { items: true },
    });
    const check = detectHistoricalOrderPriceDiscrepancy(drifted);
    expect(check.hasDiscrepancy).toBe(true);
    expect(check.reasons.length).toBeGreaterThan(0);

    // Must hydrate 191 safely in read-only UI display
    expect(
      resolveHydratedUnitPrice({
        orderTotalAmount: drifted.totalAmount,
        orderSubtotal: drifted.subtotal,
        items: drifted.items,
        notes: JSON.parse(drifted.notes || '{}'),
      })
    ).toBe(191);

    // Normal edit rejects silent overwrite with ConflictError unless explicit reconciliation flag is used
    await expect(
      runTx(async (tx) =>
        SalesStockService.updateSalesOrder(tx, {
          orderId: drifted.id,
          userId: testUserId,
          unitPrice: 195,
          totalAmount: 1950,
        })
      )
    ).rejects.toThrow(ConflictError);
  });
});
