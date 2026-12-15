import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();
const APPLY = process.argv.includes('--apply');

const CORRECTIONS = [
  {
    orderNumber: 'SO-2026-0176',
    expectedSubtotal: 28650,
    expectedTotalAmount: 28650,
    targetUnitPrice: 191,
    targetAmount: 28650,
    reason: 'Edit at 2026-12-12T07:57:13.225Z updated price from Rs.192 to Rs.191 (total Rs.28,650) without syncing SalesOrderItem.',
  },
  {
    orderNumber: 'SO-2026-0135',
    expectedSubtotal: 11400,
    expectedTotalAmount: 11400,
    targetUnitPrice: 190,
    targetAmount: 11400,
    reason: 'Historical edit updated price from Rs.192 to Rs.190 (total Rs.11,400, INV-SO-2026-0135) without syncing SalesOrderItem.',
  },
];

async function main() {
  const modeLabel = APPLY ? 'APPLY (TRANSACTIONAL WRITE)' : 'DRY-RUN (READ-ONLY)';
  console.log(`=== Sales Item Price Reconciliation [${modeLabel}] ===`);

  const beforeSnapshots = [];
  for (const spec of CORRECTIONS) {
    const order = await prisma.salesOrder.findUnique({
      where: { orderNumber: spec.orderNumber },
      include: { items: true, invoice: true },
    });
    if (!order) {
      throw new Error(`Missing target order ${spec.orderNumber}`);
    }
    if (order.items.length !== 1) {
      throw new Error(`Expected single-item order for ${spec.orderNumber}, found ${order.items.length}`);
    }
    if (
      Math.abs(order.subtotal - spec.expectedSubtotal) > 0.01 ||
      Math.abs(order.totalAmount - spec.expectedTotalAmount) > 0.01
    ) {
      throw new Error(
        `Precondition failed on ${spec.orderNumber}: subtotal=${order.subtotal}, totalAmount=${order.totalAmount}`
      );
    }

    const item = order.items[0];
    const parsedNotes = (() => {
      try {
        return JSON.parse(order.notes || '{}');
      } catch {
        return {};
      }
    })();

    beforeSnapshots.push({
      spec,
      orderId: order.id,
      orderNumber: order.orderNumber,
      before: {
        orderSubtotal: order.subtotal,
        orderTotalAmount: order.totalAmount,
        paidAmount: order.paidAmount,
        outstanding: order.outstanding,
        itemId: item.id,
        itemQuantity: item.quantity,
        itemUnitPrice: item.unitPrice,
        itemAmount: item.amount,
        notesUnitSellingPrice: parsedNotes.unitSellingPrice ?? null,
        notesSellingCost: parsedNotes.sellingCost ?? null,
        invoiceTotalAmount: order.invoice?.totalAmount ?? null,
      },
      proposedAfter: {
        orderSubtotal: order.subtotal,
        orderTotalAmount: order.totalAmount,
        paidAmount: order.paidAmount,
        outstanding: order.outstanding,
        itemId: item.id,
        itemQuantity: item.quantity,
        itemUnitPrice: spec.targetUnitPrice,
        itemAmount: spec.targetAmount,
        notesUnitSellingPrice: parsedNotes.unitSellingPrice ?? String(spec.targetUnitPrice),
        notesSellingCost: parsedNotes.sellingCost ?? spec.targetUnitPrice.toFixed(2),
        invoiceTotalAmount: order.invoice?.totalAmount ?? null,
      },
    });
  }

  console.log('BEFORE vs PROPOSED AFTER:', JSON.stringify(beforeSnapshots, null, 2));

  if (!APPLY) {
    console.log('Dry-run completed with ZERO database modifications.');
    return;
  }

  await prisma.$transaction(
    async (tx) => {
      for (const entry of beforeSnapshots) {
        const { spec, orderId, orderNumber, before } = entry;
        await tx.$queryRaw`SELECT id FROM "sales_orders" WHERE id = ${orderId} FOR UPDATE`;

        await tx.salesOrderItem.update({
          where: { id: before.itemId },
          data: {
            unitPrice: spec.targetUnitPrice,
            amount: spec.targetAmount,
          },
        });

        await tx.auditLog.create({
          data: {
            userId: null,
            action: 'RECONCILE_HISTORICAL_ITEM_PRICE',
            entity: 'SalesOrder',
            entityId: orderId,
            oldData: {
              orderNumber,
              itemId: before.itemId,
              unitPrice: before.itemUnitPrice,
              amount: before.itemAmount,
            },
            newData: {
              orderNumber,
              itemId: before.itemId,
              unitPrice: spec.targetUnitPrice,
              amount: spec.targetAmount,
              reason: spec.reason,
            },
          },
        });
      }
    },
    { maxWait: 10000, timeout: 30000 }
  );

  const verifiedAfter = [];
  for (const spec of CORRECTIONS) {
    const order = await prisma.salesOrder.findUnique({
      where: { orderNumber: spec.orderNumber },
      include: { items: true, invoice: true },
    });
    const audits = await prisma.auditLog.findMany({
      where: { entityId: order.id, action: 'RECONCILE_HISTORICAL_ITEM_PRICE' },
      orderBy: { createdAt: 'desc' },
      take: 1,
    });
    verifiedAfter.push({
      orderNumber: spec.orderNumber,
      orderSubtotal: order.subtotal,
      orderTotalAmount: order.totalAmount,
      itemUnitPrice: order.items[0].unitPrice,
      itemAmount: order.items[0].amount,
      invoiceTotalAmount: order.invoice?.totalAmount ?? null,
      auditLogId: audits[0]?.id ?? null,
    });
  }

  console.log('VERIFIED AFTER APPLY:', JSON.stringify(verifiedAfter, null, 2));
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
