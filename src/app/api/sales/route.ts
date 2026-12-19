import { NextRequest } from 'next/server';
import prisma from '@/lib/db';
import { authenticateRequest, jsonResponse, errorResponse } from '@/lib/middleware-server';
import { NotificationService } from '@/lib/services/NotificationService';
import { InventoryError, InventorySummaryService, SalesStockService, round2 } from '@/lib/services/inventory';
import { getOrderNetWeightKg, summarizeSalesOrdersWeight } from '@/lib/sales-weight-summary';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const { user, error } = await authenticateRequest(req);
  if (error) return error;

  const url = new URL(req.url);
  const page = parseInt(url.searchParams.get('page') || '1');
  const limit = parseInt(url.searchParams.get('limit') || '10');
  const search = url.searchParams.get('search') || '';
  const startDate = url.searchParams.get('startDate') || '';
  const endDate = url.searchParams.get('endDate') || '';
  const status = url.searchParams.get('status') || '';

  const skip = (page - 1) * limit;
  const where: any = {};

  if (search) {
    where.OR = [
      { orderNumber: { contains: search, mode: 'insensitive' } },
      { customer: { name: { contains: search, mode: 'insensitive' } } },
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

  const hasFilters = Object.keys(where).length > 0;
  const summarySelect = {
    status: true,
    totalAmount: true,
    paidAmount: true,
    outstanding: true,
    notes: true,
    items: {
      select: {
        quantity: true,
        returnedQty: true,
        weightPerUnit: true,
        totalWeightKg: true,
        product: { select: { name: true, weightKg: true } },
      },
    },
  } as const;

  const [data, total, filteredOrdersForSummary, allOrdersForSummary, unifiedInventory] = await Promise.all([
    prisma.salesOrder.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip,
      take: limit,
      select: {
        id: true,
        orderNumber: true,
        customerId: true,
        orderDate: true,
        deliveryDate: true,
        subtotal: true,
        discount: true,
        discountPercent: true,
        taxableAmount: true,
        cgst: true,
        sgst: true,
        igst: true,
        totalGst: true,
        transportCharge: true,
        totalAmount: true,
        paidAmount: true,
        paymentMethod: true,
        paymentStatus: true,
        creditAmount: true,
        outstanding: true,
        stockVersion: true,
        updatedAt: true,
        status: true,
        notes: true,
        customer: { select: { name: true, phone: true } },
        items: {
          select: {
            id: true,
            productId: true,
            quantity: true,
            weightPerUnit: true,
            totalWeightKg: true,
            returnedQty: true,
            unitPrice: true,
            discount: true,
            gstRate: true,
            gstAmount: true,
            amount: true,
            batchId: true,
            product: { select: { name: true, weightKg: true } },
            batch: { select: { batchNumber: true } },
          },
        },
        batchAllocations: {
          select: {
            allocationStatus: true,
            allocatedWeightKg: true,
            restoredWeightKg: true,
            batch: { select: { batchNumber: true } },
            intendedBatch: { select: { batchNumber: true } },
          },
        },
      },
    }),
    prisma.salesOrder.count({ where }),
    prisma.salesOrder.findMany({ where, select: summarySelect }),
    hasFilters ? prisma.salesOrder.findMany({ select: summarySelect }) : Promise.resolve(null),
    InventorySummaryService.getSummary(prisma),
  ]);

  const dataWithBatches = data.map((order: any) => {
    const allocBatchNames = (order.batchAllocations || [])
      .filter((a: any) => Number(a.allocatedWeightKg) - Number(a.restoredWeightKg) > 0.0001)
      .map((a: any) =>
        a.batch?.batchNumber || (a.intendedBatch?.batchNumber ? `${a.intendedBatch.batchNumber} (Excess)` : null)
      )
      .filter(Boolean);

    const itemBatchNames = order.items
      .filter((item: any) => item.batch)
      .map((item: any) => item.batch.batchNumber);

    const uniqueBatches = [...new Set(allocBatchNames.length > 0 ? allocBatchNames : itemBatchNames)] as string[];
    return {
      ...order,
      netWeightKg: round2(getOrderNetWeightKg(order)),
      fifoBatches: uniqueBatches.length > 0 ? uniqueBatches.join(', ') : '-',
    };
  });

  const filteredWeightSummary = summarizeSalesOrdersWeight(filteredOrdersForSummary);
  const overallWeightSummary = allOrdersForSummary
    ? summarizeSalesOrdersWeight(allOrdersForSummary)
    : filteredWeightSummary;

  return jsonResponse({
    data: dataWithBatches,
    summary: {
      overallSoldKg: overallWeightSummary.totalSoldKg,
      overallOrderCount: overallWeightSummary.totalOrders,
      overallActiveOrderCount: overallWeightSummary.activeOrders,
      overallRevenue: overallWeightSummary.totalRevenue,
      filteredSoldKg: filteredWeightSummary.totalSoldKg,
      filteredOrderCount: filteredWeightSummary.totalOrders,
      filteredActiveOrderCount: filteredWeightSummary.activeOrders,
      filteredRevenue: filteredWeightSummary.totalRevenue,
      totalProducedKg: unifiedInventory.totals.totalProducedKg,
      remainingCandleKg: unifiedInventory.totals.positiveBatchRemainingKg,
      productBreakdown: filteredWeightSummary.productBreakdown,
    },
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
    },
  });
}

export async function POST(req: NextRequest) {
  const { user, error } = await authenticateRequest(req);
  if (error) return error;

  try {
    const body = await req.json();
    const {
      customerId,
      items,
      paymentMethod,
      notes,
      discount = 0,
      transportCharge = 0,
      orderDate,
      deliveryDate,
      status,
      paidAmount,
      requestId,
    } = body;

    if (!customerId || !Array.isArray(items) || items.length === 0) {
      return errorResponse('Customer and at least one order item are required', 400);
    }

    // Check explicit idempotency key first before sequence generation
    if (requestId) {
      const existingByReq = await prisma.salesOrder.findUnique({
        where: { requestId: String(requestId) },
        include: { customer: true, items: true, batchAllocations: true },
      });
      if (existingByReq) {
        return jsonResponse(existingByReq, 200, 'Order already submitted (idempotent)');
      }
    }

    const defaultProduct = await prisma.product.findFirst();
    const weightPerUnit = Number(notes?.weightPerUnit) > 0 ? Number(notes.weightPerUnit) : 1;

    const preparedInputItems = items.map((item: any) => ({
      productId: item.productId || defaultProduct?.id || '',
      quantity: Number(item.quantity),
      weightPerUnit: Number(item.weightPerUnit) > 0 ? Number(item.weightPerUnit) : weightPerUnit,
      unitPrice: Number(item.unitPrice || 0),
      discount: Number(item.discount || 0),
      gstRate: Number(item.gstRate || 0),
    }));

    const { deduplicated, order } = await prisma.$transaction(
      async (tx) => {
        const nextNum = await SalesStockService.getNextOrderSequence(tx, 'SO-2026-');
        const orderNumber = `SO-2026-${String(nextNum).padStart(4, '0')}`;

        return SalesStockService.createSalesOrder(tx, {
          orderNumber,
          customerId,
          orderDate: orderDate ? new Date(orderDate) : new Date(),
          deliveryDate: deliveryDate ? new Date(deliveryDate) : undefined,
          status: status || 'PENDING',
          paymentMethod: paymentMethod || 'CREDIT',
          paidAmount: paidAmount !== undefined ? Number(paidAmount) : 0,
          discount: body.discount !== undefined ? Number(discount) : undefined,
          discountPercent: body.discountPercent !== undefined ? Number(body.discountPercent) : undefined,
          transportCharge: Number(transportCharge || 0),
          isInterstate: Boolean(body.isInterstate),
          notesObj: typeof notes === 'object' ? notes : null,
          notesRaw: typeof notes === 'string' ? notes : null,
          requestId: requestId ? String(requestId) : null,
          createdBy: user.id,
          items: preparedInputItems,
        });
      },
      { maxWait: 10000, timeout: 30000 }
    );

    if (!deduplicated) {
      NotificationService.broadcastToRole('ADMIN', {
        module: 'SALES',
        category: 'ORDER_CREATED',
        title: 'New Sales Order',
        message: `Order ${order.orderNumber} created for ${order.customer.name} (Amount: ₹${order.totalAmount})`,
        referenceType: 'SalesOrder',
        referenceId: order.id,
        link: `/dashboard/sales`,
        icon: 'shopping-cart',
        color: 'blue',
        createdById: user.id,
      }).catch(console.error);
    }

    return jsonResponse(order, deduplicated ? 200 : 201, deduplicated ? 'Order already submitted' : 'Sales Order created successfully');
  } catch (err: any) {
    console.error('Sales Order Error:', err);
    if (err instanceof InventoryError) {
      return errorResponse(err.message, err.statusCode, { detail: err.message, code: err.code });
    }
    const msg = err?.meta?.cause || err?.meta?.target || err?.message || 'Failed to create sales order';
    return errorResponse(msg, 400, { detail: err.message, code: err.code });
  }
}

export async function DELETE(req: NextRequest) {
  const { user, error } = await authenticateRequest(req);
  if (error) return error;

  try {
    const { searchParams } = new URL(req.url);
    const idsParam = searchParams.get('ids');
    let idsToDelete: string[] = [];

    if (idsParam) {
      idsToDelete = idsParam.split(',').filter(Boolean);
    } else {
      const body = await req.json();
      idsToDelete = Array.isArray(body.ids) ? body.ids : [];
    }

    if (idsToDelete.length === 0) {
      return errorResponse('No IDs provided for deletion', 400);
    }

    const result = await prisma.$transaction(
      async (tx) => SalesStockService.deleteSalesOrders(tx, idsToDelete, user.id),
      { maxWait: 10000, timeout: 30000 }
    );

    return jsonResponse({
      message: `Successfully deleted ${result.count} sales orders`,
      count: result.count,
    });
  } catch (err: any) {
    console.error('Error deleting sales orders:', err);
    if (err instanceof InventoryError) {
      return errorResponse(err.message, err.statusCode);
    }
    return errorResponse(err.message, 500);
  }
}
