import { NextRequest } from 'next/server';
import prisma from '@/lib/db';
import { authenticateRequest, jsonResponse } from '@/lib/middleware-server';
import { buildConsistentInvoiceSummary, round2 } from '@/lib/sales-pricing';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

export async function GET(req: NextRequest) {
  const { user, error } = await authenticateRequest(req);
  if (error) return error;

  const url = new URL(req.url);
  const page = parseInt(url.searchParams.get('page') || '1');
  const limit = parseInt(url.searchParams.get('limit') || '10');
  const search = url.searchParams.get('search') || '';
  const status = url.searchParams.get('status');
  const startDate = url.searchParams.get('startDate');
  const endDate = url.searchParams.get('endDate');
  const skip = (page - 1) * limit;
  const where: any = {};

  if (search) {
    where.OR = [
      { invoiceNumber: { contains: search, mode: 'insensitive' } },
      { customer: { name: { contains: search, mode: 'insensitive' } } },
    ];
  }

  if (status) {
    where.status = status;
  }
  
  if (startDate) {
    const d = new Date(startDate);
    if (!isNaN(d.getTime())) {
      where.invoiceDate = { ...where.invoiceDate, gte: new Date(d.setHours(0, 0, 0, 0)) };
    }
  }

  if (endDate) {
    const d = new Date(endDate);
    if (!isNaN(d.getTime())) {
      where.invoiceDate = { ...where.invoiceDate, lte: new Date(d.setHours(23, 59, 59, 999)) };
    }
  }

  const [data, total] = await Promise.all([
    prisma.invoice.findMany({
      where,
      orderBy: { invoiceDate: 'desc' },
      skip,
      take: limit,
      include: { 
        order: {
          include: { items: { include: { product: true } } }
        },
        customer: true 
      },
    }),
    prisma.invoice.count({ where }),
  ]);

  // Format data for the frontend table using shared sales-pricing calculations
  const formattedData = data.map((inv: any) => {
    let parsedNotes: Record<string, any> = {};
    if (inv.order?.notes && typeof inv.order.notes === 'string') {
      try {
        const p = JSON.parse(inv.order.notes);
        if (p && typeof p === 'object') parsedNotes = p;
      } catch {
        parsedNotes = {};
      }
    } else if (inv.order?.notes && typeof inv.order.notes === 'object') {
      parsedNotes = inv.order.notes;
    }

    const summary = inv.order ? buildConsistentInvoiceSummary(inv.order, parsedNotes) : null;
    const summaryTaxable = summary
      ? Math.max(0, round2(summary.subtotal - summary.discount))
      : Number(inv.subtotal || 0);

    return {
      id: inv.id,
      invoiceNumber: inv.invoiceNumber,
      orderNumber: inv.order?.orderNumber,
      customerName: inv.customer?.name,
      customerAddress: inv.customer?.address,
      customerPhone: inv.customer?.phone,
      customerGst: inv.customer?.gstin,
      ownerName: inv.customer?.ownerName,
      invoiceDate: inv.invoiceDate,
      dueDate: inv.dueDate,
      gstAmount: summary ? summary.totalGst : inv.totalGst,
      totalAmount: inv.totalAmount || summary?.grandTotal || 0,
      taxableAmount: summary ? summaryTaxable : inv.subtotal,
      cgstTotal: inv.cgst,
      sgstTotal: inv.sgst,
      transportCharge: summary ? summary.transportCharge : inv.transportCharge,
      status: inv.status,
      customer: inv.customer,
      order: inv.order,
      items: summary
        ? summary.items.map((line: any, idx: number) => {
            const rawItem = inv.order?.items?.[idx];
            const gstAmt = Number(line.gstAmount || 0);
            const cgst = round2(gstAmt / 2);
            const sgst = round2(gstAmt - cgst);
            return {
              name: rawItem?.product?.name || line.description,
              hsn: rawItem?.product?.hsnCode || '34060010',
              qty: line.quantity,
              price: line.rate,
              discount: line.discount,
              taxable: line.amount,
              cgst,
              sgst,
              gstRate: line.gstRate,
              total: round2(line.amount + gstAmt),
            };
          })
        : [],
    };
  });

  return jsonResponse({
    data: formattedData,
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit) || 1,
    },
  });
}
