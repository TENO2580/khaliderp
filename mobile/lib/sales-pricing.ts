export function round2(value: number): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0;
  return Math.round((num + Number.EPSILON) * 100) / 100;
}

export function round4(value: number): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0;
  return Math.round((num + Number.EPSILON) * 10000) / 10000;
}

export interface SalesLineCalculationInput {
  quantity: number;
  unitPrice: number;
  discount?: number;
  gstRate?: number;
}

export interface CalculatedSalesLine {
  quantity: number;
  unitPrice: number;
  lineGross: number;
  discount: number;
  amount: number;
  taxableAmount: number;
  gstRate: number;
  gstAmount: number;
  lineTotalWithTax: number;
}

export interface SalesOrderTotalsCalculation {
  items: CalculatedSalesLine[];
  subtotal: number;
  discount: number;
  discountPercent: number;
  taxableAmount: number;
  cgst: number;
  sgst: number;
  igst: number;
  totalGst: number;
  transportCharge: number;
  totalAmount: number;
}

export function computeSalesOrderTotals(params: {
  items: SalesLineCalculationInput[];
  discount?: number;
  discountPercent?: number;
  transportCharge?: number;
  isInterstate?: boolean;
}): SalesOrderTotalsCalculation {
  const rawLines = params.items.map((it) => {
    const quantity = Math.max(0, Number(it.quantity || 0));
    const unitPrice = Math.max(0, Number(it.unitPrice || 0));
    const lineGross = round2(quantity * unitPrice);
    const itemDiscount = round2(Math.max(0, Math.min(lineGross, Number(it.discount || 0))));
    const amount = round2(Math.max(0, lineGross - itemDiscount));
    const gstRate = Math.max(0, Number(it.gstRate || 0));
    return {
      quantity,
      unitPrice,
      lineGross,
      discount: itemDiscount,
      amount,
      gstRate,
    };
  });

  const subtotal = round2(rawLines.reduce((sum, l) => sum + l.amount, 0));

  let orderDiscount = 0;
  let finalDiscountPercent = 0;

  if (params.discount !== undefined && Number.isFinite(Number(params.discount))) {
    orderDiscount = round2(Math.max(0, Math.min(subtotal, Number(params.discount))));
    finalDiscountPercent = subtotal > 0 ? round2((orderDiscount / subtotal) * 100) : 0;
  } else if (params.discountPercent !== undefined && Number.isFinite(Number(params.discountPercent))) {
    const clampedPct = Math.max(0, Math.min(100, Number(params.discountPercent)));
    orderDiscount = round2((subtotal * clampedPct) / 100);
    finalDiscountPercent = round2(clampedPct);
  }

  const taxableAmount = round2(Math.max(0, subtotal - orderDiscount));
  const discountRatio = subtotal > 0 ? taxableAmount / subtotal : 1;

  let allocatedTaxableSum = 0;
  const computedItems: CalculatedSalesLine[] = rawLines.map((line, idx) => {
    let lineTaxable = 0;
    if (subtotal > 0) {
      lineTaxable =
        idx === rawLines.length - 1
          ? round2(Math.max(0, taxableAmount - allocatedTaxableSum))
          : round2(line.amount * discountRatio);
      allocatedTaxableSum = round2(allocatedTaxableSum + lineTaxable);
    }
    const gstAmount = line.gstRate > 0 ? round2((lineTaxable * line.gstRate) / 100) : 0;
    return {
      quantity: line.quantity,
      unitPrice: line.unitPrice,
      lineGross: line.lineGross,
      discount: line.discount,
      amount: line.amount,
      taxableAmount: lineTaxable,
      gstRate: line.gstRate,
      gstAmount,
      lineTotalWithTax: round2(lineTaxable + gstAmount),
    };
  });

  const totalGst = round2(computedItems.reduce((sum, l) => sum + l.gstAmount, 0));
  const cgst = params.isInterstate ? 0 : round2(totalGst / 2);
  const sgst = params.isInterstate ? 0 : round2(totalGst - cgst);
  const igst = params.isInterstate ? totalGst : 0;
  const transportCharge = round2(Math.max(0, Number(params.transportCharge || 0)));
  const totalAmount = round2(taxableAmount + totalGst + transportCharge);

  return {
    items: computedItems,
    subtotal,
    discount: orderDiscount,
    discountPercent: finalDiscountPercent,
    taxableAmount,
    cgst,
    sgst,
    igst,
    totalGst,
    transportCharge,
    totalAmount,
  };
}

export function resolveHydratedUnitPrice(params: {
  orderTotalAmount?: number | null;
  orderSubtotal?: number | null;
  orderDiscount?: number | null;
  orderTotalGst?: number | null;
  orderTransportCharge?: number | null;
  items?: Array<{
    quantity?: number | null;
    unitPrice?: number | null;
    discount?: number | null;
  }> | null;
  notes?: Record<string, any> | null;
  itemIndex?: number;
}): number {
  const idx = params.itemIndex ?? 0;
  const items = Array.isArray(params.items) ? params.items : [];
  const item = items[idx];
  const notes = params.notes || {};
  const notesUnitPriceRaw = notes.unitSellingPrice ?? notes.sellingCost;
  const notesUnitPrice =
    notesUnitPriceRaw !== undefined && notesUnitPriceRaw !== null && notesUnitPriceRaw !== ''
      ? Number(notesUnitPriceRaw)
      : NaN;

  if (item && item.unitPrice !== undefined && item.unitPrice !== null && Number.isFinite(Number(item.unitPrice))) {
    const savedItemPrice = Number(item.unitPrice);
    const distinctQty = items.reduce((s, it) => s + (Number(it.quantity) || 0), 0);
    const savedItemsSum = round2(
      items.reduce((s, it) => s + (Number(it.quantity) || 0) * (Number(it.unitPrice) || 0) - (Number(it.discount) || 0), 0)
    );
    const expectedOrderSubtotal =
      params.orderSubtotal && Number(params.orderSubtotal) > 0
        ? Number(params.orderSubtotal)
        : Math.max(
            0,
            round2(
              Number(params.orderTotalAmount || 0) -
                Number(params.orderTotalGst || 0) -
                Number(params.orderTransportCharge || 0) +
                Number(params.orderDiscount || 0)
            )
          );

    if (
      distinctQty > 0 &&
      Math.abs(savedItemsSum - expectedOrderSubtotal) > 0.05 &&
      Number.isFinite(notesUnitPrice) &&
      notesUnitPrice >= 0
    ) {
      const notesSum = round2(
        distinctQty * notesUnitPrice - items.reduce((s, it) => s + (Number(it.discount) || 0), 0)
      );
      if (Math.abs(notesSum - expectedOrderSubtotal) <= 0.05) {
        return notesUnitPrice;
      }
    }

    return savedItemPrice;
  }

  if (Number.isFinite(notesUnitPrice) && notesUnitPrice >= 0) {
    return notesUnitPrice;
  }

  return 0;
}

export function resolveOrderPaymentSummary(params: {
  paymentMethod: string;
  totalAmount: number;
  existingPaidAmount: number;
  explicitPaidAmount?: number;
  explicitOutstanding?: number;
  hasPricingFieldChange: boolean;
}) {
  const pm = String(params.paymentMethod || 'CREDIT');
  const totalAmount = round2(Math.max(0, Number(params.totalAmount || 0)));
  const existingPaid = round2(Math.max(0, Number(params.existingPaidAmount || 0)));

  if (pm !== 'CREDIT') {
    return {
      paymentMethod: pm,
      paidAmount: totalAmount,
      outstanding: 0,
      creditAmount: 0,
      paymentStatus: 'PAID' as const,
    };
  }

  let finalPaid = existingPaid;
  let finalOutstanding = round2(Math.max(0, totalAmount - finalPaid));

  if (params.explicitPaidAmount !== undefined && params.explicitOutstanding !== undefined) {
    finalPaid = round2(Math.max(0, Number(params.explicitPaidAmount)));
    finalOutstanding = round2(Math.max(0, Number(params.explicitOutstanding)));
  } else if (params.explicitPaidAmount !== undefined) {
    finalPaid = round2(Math.max(0, Number(params.explicitPaidAmount)));
    finalOutstanding = round2(Math.max(0, totalAmount - finalPaid));
  } else if (params.explicitOutstanding !== undefined) {
    finalOutstanding = round2(Math.max(0, Number(params.explicitOutstanding)));
    finalPaid = round2(Math.max(0, totalAmount - finalOutstanding));
  }

  return {
    paymentMethod: pm,
    paidAmount: finalPaid,
    outstanding: finalOutstanding,
    creditAmount: finalOutstanding,
    paymentStatus: (finalOutstanding <= 0.009 ? 'PAID' : finalPaid > 0 ? 'PARTIAL' : 'UNPAID') as
      | 'PAID'
      | 'PARTIAL'
      | 'UNPAID',
  };
}
