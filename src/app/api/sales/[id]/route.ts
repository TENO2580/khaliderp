import { NextRequest } from 'next/server';
import prisma from '@/lib/db';
import { authenticateRequest, jsonResponse, errorResponse } from '@/lib/middleware-server';
import { InventoryError, isInactiveOrderStatus, SalesStockService } from '@/lib/services/inventory';

export async function PUT(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { user, error } = await authenticateRequest(req);
  if (error) return error;

  try {
    const { id } = await params;
    const body = await req.json();

    const {
      orderDate,
      deliveryDate,
      status,
      totalAmount,
      outstanding,
      notes,
      quantity,
      weightPerUnit,
      returnedQty,
      paymentMethod,
      paidAmount,
      creditAmount,
    } = body;

    let parsedOrderDate: Date | undefined;
    if (orderDate) parsedOrderDate = new Date(orderDate);

    let parsedDeliveryDate: Date | null | undefined;
    if (deliveryDate) parsedDeliveryDate = new Date(deliveryDate);
    else if (deliveryDate === '' || deliveryDate === null) parsedDeliveryDate = null;

    const result = await prisma.$transaction(
      async (tx) => {
        const { order } = await SalesStockService.updateSalesOrder(tx, {
          orderId: id,
          userId: user.id,
          orderDate: parsedOrderDate,
          deliveryDate: parsedDeliveryDate,
          status,
          quantity: quantity !== undefined ? Number(quantity) : undefined,
          weightPerUnit: weightPerUnit !== undefined ? Number(weightPerUnit) : undefined,
          returnedQty: returnedQty !== undefined ? Number(returnedQty) : undefined,
          totalAmount: totalAmount !== undefined ? Number(totalAmount) : undefined,
          outstanding: outstanding !== undefined ? Number(outstanding) : undefined,
          paidAmount: paidAmount !== undefined ? Number(paidAmount) : undefined,
          creditAmount: creditAmount !== undefined ? Number(creditAmount) : undefined,
          paymentMethod,
          notes,
        });

        const existingInvoice = await tx.invoice.findUnique({ where: { orderId: order.id } });
        if (existingInvoice) {
          await tx.invoice.update({
            where: { id: existingInvoice.id },
            data: {
              subtotal: order.subtotal,
              cgst: 0,
              sgst: 0,
              igst: 0,
              totalGst: 0,
              transportCharge: order.transportCharge,
              totalAmount: order.totalAmount,
              outstanding: isInactiveOrderStatus(order.status) ? 0 : order.outstanding,
              paidAmount: order.paidAmount,
              status: isInactiveOrderStatus(order.status)
                ? 'CANCELLED'
                : order.outstanding === 0
                ? 'PAID'
                : order.paidAmount > 0
                ? 'PARTIAL'
                : existingInvoice.status,
            },
          });
        } else if (order.status === 'DELIVERED') {
          await tx.invoice.create({
            data: {
              invoiceNumber: `INV-${order.orderNumber}`,
              orderId: order.id,
              customerId: order.customerId,
              subtotal: order.subtotal,
              cgst: 0,
              sgst: 0,
              igst: 0,
              totalGst: 0,
              transportCharge: order.transportCharge,
              totalAmount: order.totalAmount,
              outstanding: order.outstanding,
              paidAmount: order.paidAmount,
              status: 'ISSUED',
            },
          });
        }

        return order;
      },
      { maxWait: 10000, timeout: 30000 }
    );

    return jsonResponse(result, 200, 'Sales order updated successfully');
  } catch (err: any) {
    if (err instanceof InventoryError) {
      return errorResponse(err.message, err.statusCode, { detail: err.message, code: err.code });
    }
    return errorResponse(err.message || 'Failed to update sales order', 400);
  }
}

export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { user, error } = await authenticateRequest(req);
  if (error) return error;

  try {
    const { id } = await params;

    await prisma.$transaction(
      async (tx) => SalesStockService.deleteSalesOrders(tx, [id], user.id),
      { maxWait: 10000, timeout: 30000 }
    );

    return jsonResponse(null, 200, 'Sales order deleted successfully');
  } catch (err: any) {
    if (err instanceof InventoryError) {
      return errorResponse(err.message, err.statusCode);
    }
    return errorResponse(err.message || 'Failed to delete sales order', 400);
  }
}
