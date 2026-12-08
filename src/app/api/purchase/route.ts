import { NextRequest } from 'next/server';
import prisma from '@/lib/db';
import { authenticateRequest, jsonResponse, errorResponse } from '@/lib/middleware-server';
import { InventoryError, PurchaseWaxService } from '@/lib/services/inventory';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const { user, error } = await authenticateRequest(req);
  if (error) return error;

  const url = new URL(req.url);
  const search = url.searchParams.get('search') || '';
  const startDate = url.searchParams.get('startDate') || '';
  const endDate = url.searchParams.get('endDate') || '';
  const status = url.searchParams.get('status') || '';

  const where: any = {};
  if (search) {
    where.OR = [
      { poNumber: { contains: search, mode: 'insensitive' } },
      { supplier: { name: { contains: search, mode: 'insensitive' } } },
    ];
  }

  if (status) {
    where.status = status;
  }

  if (startDate || endDate) {
    where.orderDate = {};
    if (startDate) {
      const d = new Date(startDate);
      if (!isNaN(d.getTime())) {
        where.orderDate.gte = new Date(d.setHours(0, 0, 0, 0));
      }
    }
    if (endDate) {
      const d = new Date(endDate);
      if (!isNaN(d.getTime())) {
        where.orderDate.lte = new Date(d.setHours(23, 59, 59, 999));
      }
    }
  }

  const purchases = await prisma.purchaseOrder.findMany({
    where,
    orderBy: { orderDate: 'desc' },
    include: { supplier: true, items: { include: { rawMaterial: true } } },
  });

  const formatted = purchases.map((p) => ({
    id: p.id,
    poNumber: p.poNumber,
    supplierName: p.supplier.name,
    orderDate: p.orderDate,
    material: p.items.length > 0 ? `${p.items[0].rawMaterial.name} (${p.items[0].quantity} Units)` : 'N/A',
    rawMaterialName: p.items[0]?.rawMaterial?.name || '',
    quantity: p.items[0]?.quantity || 0,
    unitPrice: p.items[0]?.unitPrice || 0,
    totalAmount: p.totalAmount,
    status: p.status,
    paymentStatus: p.paymentStatus,
    procurementMatchStatus: p.procurementMatchStatus,
    stockPostedAt: p.stockPostedAt,
    notes: p.notes,
  }));

  return jsonResponse({ data: formatted });
}

export async function POST(req: NextRequest) {
  const { user, error } = await authenticateRequest(req);
  if (error) return error;

  try {
    const body = await req.json();
    const {
      supplierName,
      material,
      quantity,
      unitPrice,
      orderDate,
      expectedDate,
      status = 'DRAFT',
      requestId,
    } = body;

    if (requestId) {
      const existing = await prisma.purchaseOrder.findUnique({ where: { requestId: String(requestId) } });
      if (existing) {
        return jsonResponse(existing, 200, 'Purchase order already exists (idempotent)');
      }
    }

    const po = await prisma.$transaction(
      async (tx) => {
        let supplier = await tx.supplier.findFirst({ where: { name: supplierName } });
        if (!supplier) {
          supplier = await tx.supplier.create({ data: { name: supplierName } });
        }

        let rawMaterial = await tx.rawMaterial.findFirst({ where: { name: material } });
        if (!rawMaterial) {
          const isWax = String(material || '').toLowerCase().includes('wax');
          rawMaterial = await tx.rawMaterial.create({
            data: { name: material, category: isWax ? 'WAX' : 'OTHER' },
          });
        }

        const lastPo = await tx.purchaseOrder.findFirst({
          orderBy: { poNumber: 'desc' },
          select: { poNumber: true },
        });
        let nextPoNum = 1;
        if (lastPo?.poNumber) {
          const m = lastPo.poNumber.match(/(\d+)$/);
          if (m) nextPoNum = parseInt(m[1], 10) + 1;
        }
        const poNumber = `PO-2026-${String(nextPoNum).padStart(4, '0')}`;
        const amount = Number(quantity) * Number(unitPrice);

        const created = await tx.purchaseOrder.create({
          data: {
            poNumber,
            supplierId: supplier.id,
            orderDate: orderDate ? new Date(orderDate) : new Date(),
            ...(expectedDate && { expectedDate: new Date(expectedDate) }),
            status: 'DRAFT',
            totalAmount: amount,
            subtotal: amount,
            requestId: requestId ? String(requestId) : null,
            createdBy: user?.id,
            items: {
              create: [
                {
                  rawMaterialId: rawMaterial.id,
                  quantity: Number(quantity),
                  unitPrice: Number(unitPrice),
                  amount,
                },
              ],
            },
          },
        });

        if (status === 'RECEIVED') {
          const rec = await PurchaseWaxService.receivePurchaseOrder(tx, {
            poId: created.id,
            userId: user?.id ?? null,
          });
          return rec.po;
        }

        return created;
      },
      { maxWait: 10000, timeout: 30000 }
    );

    return jsonResponse(po, 201, 'Purchase order created successfully');
  } catch (err: any) {
    if (err instanceof InventoryError) {
      return errorResponse(err.message, err.statusCode);
    }
    return errorResponse(err.message || 'Failed to create PO', 400);
  }
}
