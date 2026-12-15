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
      unitPrice,
      discount,
      discountPercent,
      transportCharge,
      gstRate,
      items,
      paymentMethod,
      paidAmount,
      creditAmount,
      expectedStockVersion,
      expectedUpdatedAt,
    } = body;

    const parseOptionalNonNegative = (raw: unknown, fieldName: string): number | undefined => {
      if (raw === undefined || raw === null || raw === '') return undefined;
      const num = Number(raw);
      if (!Number.isFinite(num) || num < 0) {
        throw new InventoryError(`${fieldName} must be a valid non-negative number`, 400);
      }
      return num;
    };

    const validatedUnitPrice = parseOptionalNonNegative(unitPrice, 'unitPrice');
    const validatedDiscount = parseOptionalNonNegative(discount, 'discount');
    const validatedDiscountPercent = parseOptionalNonNegative(discountPercent, 'discountPercent');
    if (validatedDiscountPercent !== undefined && validatedDiscountPercent > 100) {
      return errorResponse('discountPercent must be between 0 and 100', 400);
    }
    const validatedTransportCharge = parseOptionalNonNegative(transportCharge, 'transportCharge');
    const validatedGstRate = parseOptionalNonNegative(gstRate, 'gstRate');
    const validatedQuantity = parseOptionalNonNegative(quantity, 'quantity');
    if (validatedQuantity !== undefined && validatedQuantity <= 0) {
      return errorResponse('quantity must be greater than zero', 400);
    }
    const validatedWeightPerUnit = parseOptionalNonNegative(weightPerUnit, 'weightPerUnit');
    const validatedReturnedQty = parseOptionalNonNegative(returnedQty, 'returnedQty');
    const validatedTotalAmount = parseOptionalNonNegative(totalAmount, 'totalAmount');
    const validatedOutstanding = parseOptionalNonNegative(outstanding, 'outstanding');
    const validatedPaidAmount = parseOptionalNonNegative(paidAmount, 'paidAmount');
    const validatedCreditAmount = parseOptionalNonNegative(creditAmount, 'creditAmount');
    let validatedExpectedStockVersion: number | undefined;
    if (expectedStockVersion !== undefined && expectedStockVersion !== null && expectedStockVersion !== '') {
      const sv = Number(expectedStockVersion);
      if (!Number.isInteger(sv) || sv < 0) {
        return errorResponse('expectedStockVersion must be a non-negative integer', 400);
      }
      validatedExpectedStockVersion = sv;
    }

    let validatedItems: any[] | undefined;
    if (items !== undefined) {
      if (!Array.isArray(items) || items.length === 0) {
        return errorResponse('items must be a non-empty array when provided', 400);
      }
      validatedItems = items.map((it: any, idx: number) => {
        const q = Number(it.quantity);
        const p = Number(it.unitPrice);
        const d = it.discount !== undefined ? Number(it.discount) : undefined;
        const g = it.gstRate !== undefined ? Number(it.gstRate) : undefined;
        const w = it.weightPerUnit !== undefined ? Number(it.weightPerUnit) : undefined;
        if (!Number.isFinite(q) || q <= 0) {
          throw new InventoryError(`items[${idx}].quantity must be greater than zero`, 400);
        }
        if (!Number.isFinite(p) || p < 0) {
          throw new InventoryError(`items[${idx}].unitPrice must be a valid non-negative number`, 400);
        }
        if (d !== undefined && (!Number.isFinite(d) || d < 0)) {
          throw new InventoryError(`items[${idx}].discount must be a non-negative number`, 400);
        }
        if (g !== undefined && (!Number.isFinite(g) || g < 0)) {
          throw new InventoryError(`items[${idx}].gstRate must be a non-negative number`, 400);
        }
        return {
          ...(it.id ? { id: String(it.id) } : {}),
          ...(it.productId ? { productId: String(it.productId) } : {}),
          quantity: q,
          ...(w !== undefined && Number.isFinite(w) && w > 0 ? { weightPerUnit: w } : {}),
          unitPrice: p,
          ...(d !== undefined ? { discount: d } : {}),
          ...(g !== undefined ? { gstRate: g } : {}),
        };
      });
    }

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
          quantity: validatedQuantity,
          weightPerUnit: validatedWeightPerUnit,
          returnedQty: validatedReturnedQty,
          unitPrice: validatedUnitPrice,
          discount: validatedDiscount,
          discountPercent: validatedDiscountPercent,
          transportCharge: validatedTransportCharge,
          gstRate: validatedGstRate,
          items: validatedItems,
          totalAmount: validatedTotalAmount,
          outstanding: validatedOutstanding,
          paidAmount: validatedPaidAmount,
          creditAmount: validatedCreditAmount,
          paymentMethod,
          notes,
          expectedStockVersion: validatedExpectedStockVersion,
          expectedUpdatedAt,
        });

        const existingInvoice = await tx.invoice.findUnique({ where: { orderId: order.id } });
        if (existingInvoice) {
          await tx.invoice.update({
            where: { id: existingInvoice.id },
            data: {
              subtotal: order.subtotal,
              cgst: order.cgst,
              sgst: order.sgst,
              igst: order.igst,
              totalGst: order.totalGst,
              transportCharge: order.transportCharge,
              totalAmount: order.totalAmount,
              outstanding: isInactiveOrderStatus(order.status) ? 0 : order.outstanding,
              paidAmount: order.paidAmount,
              status: isInactiveOrderStatus(order.status)
                ? 'CANCELLED'
                : order.outstanding <= 0.009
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
              cgst: order.cgst,
              sgst: order.sgst,
              igst: order.igst,
              totalGst: order.totalGst,
              transportCharge: order.transportCharge,
              totalAmount: order.totalAmount,
              outstanding: order.outstanding,
              paidAmount: order.paidAmount,
              status: order.outstanding <= 0.009 ? 'PAID' : order.paidAmount > 0 ? 'PARTIAL' : 'ISSUED',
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
