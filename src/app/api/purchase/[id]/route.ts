import { NextRequest } from 'next/server';
import prisma from '@/lib/db';
import { authenticateRequest, jsonResponse, errorResponse } from '@/lib/middleware-server';
import { ConflictError, InventoryError, PurchaseWaxService } from '@/lib/services/inventory';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { user, error } = await authenticateRequest(req);
  if (error) return error;

  try {
    const { id } = await params;
    const po = await prisma.purchaseOrder.findUnique({
      where: { id },
      include: {
        supplier: true,
        items: { include: { rawMaterial: true } },
      },
    });

    if (!po) {
      return errorResponse('Purchase Order not found', 404);
    }

    return jsonResponse({
      data: {
        id: po.id,
        poNumber: po.poNumber,
        supplierId: po.supplierId,
        supplierName: po.supplier.name,
        orderDate: po.orderDate,
        expectedDate: po.expectedDate,
        status: po.status,
        paymentStatus: po.paymentStatus,
        stockPostedAt: po.stockPostedAt,
        procurementMatchStatus: po.procurementMatchStatus,
        totalAmount: po.totalAmount,
        notes: po.notes,
        material: po.items[0]?.rawMaterial?.name || '',
        quantity: po.items[0]?.quantity || 0,
        unitPrice: po.items[0]?.unitPrice || 0,
        items: po.items,
      },
    });
  } catch (err: any) {
    return errorResponse(err.message || 'Failed to fetch Purchase Order', 500);
  }
}

export async function PUT(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { user, error } = await authenticateRequest(req);
  if (error) return error;

  try {
    const { id } = await params;
    const body = await req.json();
    const {
      supplierName,
      material,
      quantity,
      unitPrice,
      status,
      paymentStatus,
      orderDate,
      expectedDate,
      notes,
      confirmAlreadyInBatch,
      confirmAdditionalDelivery,
    } = body;

    const result = await prisma.$transaction(
      async (tx) => {
        const existingPo = await tx.purchaseOrder.findUnique({
          where: { id },
          include: { items: true },
        });

        if (!existingPo) {
          throw new InventoryError('Purchase Order not found', 404);
        }

        if (existingPo.stockPostedAt && (quantity !== undefined || material !== undefined)) {
          const oldQty = existingPo.items[0]?.quantity || 0;
          if (quantity !== undefined && Number(quantity) !== oldQty) {
            throw new ConflictError(
              `Cannot change quantity on ${existingPo.poNumber} after stock has been posted to the ledger.`
            );
          }
        }

        let supplierId = existingPo.supplierId;
        if (supplierName) {
          let supplier = await tx.supplier.findFirst({ where: { name: supplierName } });
          if (!supplier) {
            supplier = await tx.supplier.create({ data: { name: supplierName } });
          }
          supplierId = supplier.id;
        }

        let rawMaterialId = existingPo.items[0]?.rawMaterialId;
        if (material) {
          let rawMaterial = await tx.rawMaterial.findFirst({ where: { name: material } });
          if (!rawMaterial) {
            const isWax = String(material).toLowerCase().includes('wax');
            rawMaterial = await tx.rawMaterial.create({
              data: { name: material, category: isWax ? 'WAX' : 'OTHER' },
            });
          }
          rawMaterialId = rawMaterial.id;
        }

        const qty = quantity !== undefined ? Number(quantity) : existingPo.items[0]?.quantity || 0;
        const price = unitPrice !== undefined ? Number(unitPrice) : existingPo.items[0]?.unitPrice || 0;
        const amount = qty * price;

        const targetStatus = status || existingPo.status;

        const updatedPo = await tx.purchaseOrder.update({
          where: { id },
          data: {
            supplierId,
            totalAmount: amount,
            subtotal: amount,
            status: targetStatus === 'RECEIVED' ? existingPo.status : targetStatus,
            paymentStatus: paymentStatus || existingPo.paymentStatus,
            orderDate: orderDate ? new Date(orderDate) : existingPo.orderDate,
            expectedDate: expectedDate ? new Date(expectedDate) : existingPo.expectedDate,
            notes: notes !== undefined ? notes : existingPo.notes,
          },
        });

        if (existingPo.items.length > 0 && rawMaterialId && !existingPo.stockPostedAt) {
          await tx.purchaseItem.update({
            where: { id: existingPo.items[0].id },
            data: {
              rawMaterialId,
              quantity: qty,
              unitPrice: price,
              amount,
            },
          });
        }

        if (targetStatus === 'RECEIVED' && !existingPo.stockPostedAt) {
          const rec = await PurchaseWaxService.receivePurchaseOrder(tx, {
            poId: id,
            userId: user.id,
            confirmAlreadyInBatch: Boolean(confirmAlreadyInBatch),
            confirmAdditionalDelivery: Boolean(confirmAdditionalDelivery),
          });
          return rec.po;
        }

        return updatedPo;
      },
      { maxWait: 10000, timeout: 30000 }
    );

    return jsonResponse(result, 200, 'Purchase Order updated successfully');
  } catch (err: any) {
    if (err instanceof InventoryError) {
      return errorResponse(err.message, err.statusCode);
    }
    return errorResponse(err.message || 'Failed to update Purchase Order', 400);
  }
}

export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { user, error } = await authenticateRequest(req);
  if (error) return error;

  try {
    const { id } = await params;

    await prisma.$transaction(
      async (tx) => {
        const po = await tx.purchaseOrder.findUnique({
          where: { id },
          include: { matchedBatches: { select: { id: true, batchNumber: true } } },
        });
        if (!po) throw new InventoryError('Purchase Order not found', 404);

        if (
          po.stockPostedAt ||
          po.matchedBatches.length > 0 ||
          po.procurementMatchStatus === 'PROBABLE_BATCH_MATCH_UNRECEIPTED'
        ) {
          throw new ConflictError(
            `Cannot delete ${po.poNumber}: linked to historical batch procurement or posted ledger stock.`
          );
        }

        await tx.purchaseOrder.delete({ where: { id } });
      },
      { maxWait: 10000, timeout: 30000 }
    );

    return jsonResponse({ message: 'Purchase Order deleted successfully' });
  } catch (err: any) {
    if (err instanceof InventoryError) {
      return errorResponse(err.message, err.statusCode);
    }
    return errorResponse(err.message || 'Failed to delete Purchase Order', 400);
  }
}
