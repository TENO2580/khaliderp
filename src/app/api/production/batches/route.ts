import { NextRequest } from 'next/server';
import prisma from '@/lib/db';
import { authenticateRequest, jsonResponse, errorResponse } from '@/lib/middleware-server';
import { NotificationService } from '@/lib/services/NotificationService';
import { InventoryError, PurchaseWaxService } from '@/lib/services/inventory';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const { user, error } = await authenticateRequest(req);
  if (error) return error;

  const url = new URL(req.url);
  const limit = parseInt(url.searchParams.get('limit') || '50');

  const batches = await prisma.batch.findMany({
    where: { isArchived: false },
    orderBy: [{ purchaseDate: 'asc' }, { createdAt: 'asc' }, { batchNumber: 'asc' }],
    take: limit,
    include: {
      product: true,
      productions: true,
    },
  });

  return jsonResponse({ data: batches });
}

export async function POST(req: NextRequest) {
  const { user, error } = await authenticateRequest(req);
  if (error) return error;

  try {
    const body = await req.json();
    const {
      productId,
      producedQty,
      sellingPrice,
      purchaseDate,
      waxInitialQty,
      waxRate,
      waxStock,
      batchNumber: providedBatchNumber,
      purchaseOrderId,
      allocateFromWarehousePool,
    } = body;

    const batch = await prisma.$transaction(
      async (tx) =>
        PurchaseWaxService.createBatch(tx, {
          batchNumber: providedBatchNumber,
          productId,
          purchaseOrderId,
          allocateFromWarehousePool: Boolean(allocateFromWarehousePool),
          purchaseDate: purchaseDate ? new Date(purchaseDate) : new Date(),
          waxInitialQty: Number(waxInitialQty || 0),
          waxRate: Number(waxRate || 0),
          waxStock:
            waxStock !== undefined && waxStock !== null && waxStock !== '' ? Number(waxStock) : undefined,
          producedQty: Number(producedQty || 0),
          sellingPrice: Number(sellingPrice || 0),
          userId: user.id,
        }),
      { maxWait: 10000, timeout: 30000 }
    );

    NotificationService.broadcastToRole('PRODUCTION_MANAGER', {
      module: 'PRODUCTION',
      category: 'BATCH_STARTED',
      title: 'Production Batch Started',
      message: `Batch ${batch.batchNumber} started for ${batch.product?.name || 'Product'}. Quantity: ${batch.producedQty} KG`,
      referenceType: 'Batch',
      referenceId: batch.id,
      link: `/dashboard/batches`,
      icon: 'factory',
      color: 'green',
      createdById: user.id,
    }).catch(console.error);

    return jsonResponse(batch, 201, 'Batch created successfully');
  } catch (err: any) {
    if (err instanceof InventoryError) {
      return errorResponse(err.message, err.statusCode);
    }
    return errorResponse(err.message || 'Failed to create batch', 400);
  }
}
