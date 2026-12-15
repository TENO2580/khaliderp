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
  amount: number; // Pre-tax line subtotal after item discount: round2(quantity * unitPrice - itemDiscount)
  taxableAmount: number; // After proportional order-level discount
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

/**
 * Compute authoritative SalesOrder & SalesOrderItem financial totals:
 *   item.amount = round2(quantity * unitPrice - itemDiscount)
 *   subtotal = round2(sum(item.amount))
 *   taxableAmount = round2(max(0, subtotal - orderDiscount))
 *   totalAmount = round2(taxableAmount + totalGst + transportCharge)
 */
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

/**
 * Hydrate the editable unit selling price for an order item safely:
 * always prefers the latest persisted SalesOrderItem.unitPrice over catalog product prices,
 * and falls back cleanly on un-backfilled legacy single-item rows where notes.unitSellingPrice
 * reconciles totalAmount.
 */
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

    // Legacy un-backfilled safeguard: if a single-product order has stale item.unitPrice != order total,
    // check whether notes.unitSellingPrice/sellingCost matches the stored order total.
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

export interface ConsistentInvoiceLine {
  description: string;
  quantity: number;
  rate: number;
  discount: number;
  gstRate: number;
  gstAmount: number;
  amount: number;
  remarks?: string;
}

export interface ConsistentInvoiceSummary {
  items: ConsistentInvoiceLine[];
  subtotal: number;
  discount: number;
  totalGst: number;
  transportCharge: number;
  grandTotal: number;
}

/**
 * Build consistent line items and totals for proforma and tax invoices so
 * sum(line.amount) === subtotal and subtotal - discount + totalGst + transportCharge === grandTotal.
 */
export function buildConsistentInvoiceSummary(order: any, notes: Record<string, any> = {}): ConsistentInvoiceSummary {
  const orderDiscount = round2(Math.max(0, Number(order?.discount || 0)));
  const orderGst = round2(Math.max(0, Number(order?.totalGst || 0)));
  const orderTransport = round2(Math.max(0, Number(order?.transportCharge || 0)));
  const rawOrderTotal = Number(order?.totalAmount ?? 0);

  const rawItems = Array.isArray(order?.items) ? order.items : [];

  if (rawItems.length === 0) {
    const qty = Number(notes?.quantity ?? notes?.quantityUnits ?? order?.quantity ?? 0) || 1;
    const rate =
      Number(notes?.unitSellingPrice ?? notes?.sellingCost) ||
      (rawOrderTotal > 0 ? round2(rawOrderTotal / qty) : 0);
    const amount = rawOrderTotal > 0 ? round2(rawOrderTotal) : round2(qty * rate);
    return {
      items: [
        {
          description: notes?.type || order?.type || 'WHITE CANDLE',
          quantity: qty,
          rate: round2(rate),
          discount: 0,
          gstRate: 0,
          gstAmount: 0,
          amount,
          remarks: '',
        },
      ],
      subtotal: amount,
      discount: 0,
      totalGst: 0,
      transportCharge: 0,
      grandTotal: amount,
    };
  }

  const lines: ConsistentInvoiceLine[] = rawItems.map((i: any, index: number) => {
    const qty = Number(i.quantity) || 0;
    const rate = resolveHydratedUnitPrice({
      orderTotalAmount: order?.totalAmount,
      orderSubtotal: order?.subtotal,
      orderDiscount: order?.discount,
      orderTotalGst: order?.totalGst,
      orderTransportCharge: order?.transportCharge,
      items: rawItems,
      notes,
      itemIndex: index,
    });
    const itemDiscount = round2(Number(i.discount) || 0);
    const gstRate = Number(i.gstRate) || 0;
    const gstAmount = round2(Number(i.gstAmount) || 0);
    const lineSubtotal = round2(Math.max(0, qty * rate - itemDiscount));

    return {
      description: i.product?.name || i.rawMaterial?.name || i.description || notes?.type || 'CANDLE PACK',
      quantity: qty,
      rate: round2(rate),
      discount: itemDiscount,
      gstRate,
      gstAmount,
      amount: lineSubtotal,
      remarks: '',
    };
  });

  const subtotal = round2(lines.reduce((s, l) => s + l.amount, 0));
  const computedGrandTotal = round2(Math.max(0, subtotal - orderDiscount + orderGst + orderTransport));
  const grandTotal = rawOrderTotal > 0 ? round2(rawOrderTotal) : computedGrandTotal;

  // If historical un-backfilled discrepancy remains between computedGrandTotal and order.totalAmount
  // and no explicit discount column was stored, reflect the adjustment explicitly rather than contradicting lines.
  const unattributedDiff = round2(computedGrandTotal - grandTotal);
  const effectiveDiscount =
    orderDiscount === 0 && unattributedDiff > 0.01 ? unattributedDiff : orderDiscount;

  return {
    items: lines,
    subtotal,
    discount: effectiveDiscount,
    totalGst: orderGst,
    transportCharge: orderTransport,
    grandTotal,
  };
}

export interface HistoricalPriceDiscrepancyCheck {
  hasDiscrepancy: boolean;
  reasons: string[];
  itemAmountSum: number;
  calculatedLineSum: number;
  expectedHeaderTotal: number;
}

/**
 * Inspect a persisted SalesOrder + items + notes for pre-existing historical item/header drift
 * so callers can report discrepancies explicitly instead of silently overwriting historical rows.
 */
export function detectHistoricalOrderPriceDiscrepancy(order: {
  subtotal?: number | null;
  discount?: number | null;
  totalGst?: number | null;
  transportCharge?: number | null;
  totalAmount?: number | null;
  notes?: Record<string, any> | string | null;
  items?: Array<{
    id?: string;
    productId?: string | null;
    quantity?: number | null;
    unitPrice?: number | null;
    discount?: number | null;
    amount?: number | null;
  }> | null;
}): HistoricalPriceDiscrepancyCheck {
  const items = Array.isArray(order?.items) ? order.items : [];
  const reasons: string[] = [];

  let parsedNotes: Record<string, any> = {};
  if (order?.notes && typeof order.notes === 'object') {
    parsedNotes = order.notes;
  } else if (typeof order?.notes === 'string' && order.notes.trim().startsWith('{')) {
    try {
      const p = JSON.parse(order.notes);
      if (p && typeof p === 'object') parsedNotes = p;
    } catch {
      parsedNotes = {};
    }
  }

  let itemAmountSum = 0;
  let calculatedLineSum = 0;
  for (const it of items) {
    const qty = Number(it.quantity || 0);
    const price = Number(it.unitPrice || 0);
    const disc = Number(it.discount || 0);
    const storedAmt = round2(Number(it.amount || 0));
    const expectedLineAmt = round2(Math.max(0, qty * price - disc));
    itemAmountSum = round2(itemAmountSum + storedAmt);
    calculatedLineSum = round2(calculatedLineSum + expectedLineAmt);

    if (Math.abs(storedAmt - expectedLineAmt) > 0.05) {
      reasons.push(
        `item(${it.id || 'line'}) stored amount ₹${storedAmt} != expected qty×rate-disc ₹${expectedLineAmt}`
      );
    }
  }

  const headerSubtotal = round2(Number(order?.subtotal || 0));
  const headerDiscount = round2(Number(order?.discount || 0));
  const headerTotalGst = round2(Number(order?.totalGst || 0));
  const headerTransport = round2(Number(order?.transportCharge || 0));
  const headerTotal = round2(Number(order?.totalAmount || 0));
  const expectedHeaderTotal = round2(Math.max(0, headerSubtotal - headerDiscount) + headerTotalGst + headerTransport);

  if (items.length > 0) {
    if (Math.abs(itemAmountSum - headerSubtotal) > 0.05) {
      reasons.push(`sum(item.amount)=₹${itemAmountSum} != order.subtotal=₹${headerSubtotal}`);
    }
    if (Math.abs(calculatedLineSum - headerSubtotal) > 0.05) {
      reasons.push(`sum(qty×unitPrice-disc)=₹${calculatedLineSum} != order.subtotal=₹${headerSubtotal}`);
    }
    if (Math.abs(expectedHeaderTotal - headerTotal) > 0.05) {
      reasons.push(`expected header total ₹${expectedHeaderTotal} != order.totalAmount=₹${headerTotal}`);
    }

    const distinctProds = [...new Set(items.map((i) => i.productId).filter(Boolean))];
    const notesUnitRaw = parsedNotes.unitSellingPrice ?? parsedNotes.sellingCost;
    const notesUnit =
      notesUnitRaw !== undefined && notesUnitRaw !== null && notesUnitRaw !== '' ? Number(notesUnitRaw) : NaN;
    if (distinctProds.length <= 1 && Number.isFinite(notesUnit) && notesUnit >= 0) {
      const firstPrice = Number(items[0]?.unitPrice ?? NaN);
      if (Number.isFinite(firstPrice) && Math.abs(firstPrice - notesUnit) > 0.05) {
        reasons.push(`item.unitPrice=₹${firstPrice} != intended notes price ₹${notesUnit}`);
      }
    }
  }

  return {
    hasDiscrepancy: reasons.length > 0,
    reasons,
    itemAmountSum,
    calculatedLineSum,
    expectedHeaderTotal,
  };
}

export interface ResolvedOrderPayment {
  paymentMethod: string;
  paidAmount: number;
  outstanding: number;
  creditAmount: number;
  paymentStatus: 'PAID' | 'PARTIAL' | 'UNPAID';
}

/**
 * Resolve & validate paidAmount, outstanding, creditAmount, and paymentStatus
 * strictly according to existing payment rules across server, desktop, and mobile.
 */
export function resolveOrderPaymentSummary(params: {
  paymentMethod: string;
  totalAmount: number;
  existingPaidAmount: number;
  explicitPaidAmount?: number;
  explicitOutstanding?: number;
  explicitCreditAmount?: number;
  hasPricingFieldChange: boolean;
}): ResolvedOrderPayment {
  const pm = String(params.paymentMethod || 'CREDIT');
  const totalAmount = round2(Math.max(0, Number(params.totalAmount || 0)));
  const existingPaid = round2(Math.max(0, Number(params.existingPaidAmount || 0)));

  if (params.explicitPaidAmount !== undefined) {
    const p = Number(params.explicitPaidAmount);
    if (!Number.isFinite(p) || p < 0) {
      throw new Error('paidAmount must be a valid non-negative number');
    }
  }
  if (params.explicitOutstanding !== undefined) {
    const o = Number(params.explicitOutstanding);
    if (!Number.isFinite(o) || o < 0) {
      throw new Error('outstanding must be a valid non-negative number');
    }
  }
  if (params.explicitCreditAmount !== undefined) {
    const c = Number(params.explicitCreditAmount);
    if (!Number.isFinite(c) || c < 0) {
      throw new Error('creditAmount must be a valid non-negative number');
    }
  }

  if (pm !== 'CREDIT') {
    if (params.explicitOutstanding !== undefined && round2(Number(params.explicitOutstanding)) > 0.05) {
      throw new Error(`Non-credit payment method (${pm}) cannot have an outstanding balance`);
    }
    let finalPaid = totalAmount;
    if (params.explicitPaidAmount !== undefined) {
      const providedPaid = round2(Number(params.explicitPaidAmount));
      if (params.hasPricingFieldChange && Math.abs(providedPaid - totalAmount) > 0.05) {
        throw new Error(
          `For ${pm} orders, paidAmount (₹${providedPaid}) must match order total (₹${totalAmount})`
        );
      }
      finalPaid = providedPaid;
    }
    return {
      paymentMethod: pm,
      paidAmount: finalPaid,
      outstanding: 0,
      creditAmount: 0,
      paymentStatus: 'PAID',
    };
  }

  let finalPaid = existingPaid;
  let finalOutstanding = round2(Math.max(0, totalAmount - finalPaid));

  if (params.explicitPaidAmount !== undefined && params.explicitOutstanding !== undefined) {
    finalPaid = round2(Number(params.explicitPaidAmount));
    finalOutstanding = round2(Number(params.explicitOutstanding));
    if (finalPaid <= totalAmount + 0.05 && Math.abs(round2(finalPaid + finalOutstanding) - totalAmount) > 0.05) {
      throw new Error(
        `Inconsistent payment breakdown: paidAmount (₹${finalPaid}) + outstanding (₹${finalOutstanding}) != totalAmount (₹${totalAmount})`
      );
    }
    if (finalPaid > totalAmount + 0.05 && finalOutstanding > 0.05) {
      throw new Error(
        `Overpaid order (paidAmount ₹${finalPaid} >= totalAmount ₹${totalAmount}) cannot have positive outstanding (₹${finalOutstanding})`
      );
    }
  } else if (params.explicitPaidAmount !== undefined) {
    finalPaid = round2(Number(params.explicitPaidAmount));
    finalOutstanding = round2(Math.max(0, totalAmount - finalPaid));
  } else if (params.explicitOutstanding !== undefined) {
    finalOutstanding = round2(Number(params.explicitOutstanding));
    if (finalOutstanding > totalAmount + 0.05) {
      throw new Error(`Outstanding (₹${finalOutstanding}) cannot exceed order total (₹${totalAmount})`);
    }
    finalPaid = round2(Math.max(0, totalAmount - finalOutstanding));
  }

  const finalCreditAmount =
    params.explicitCreditAmount !== undefined ? round2(Number(params.explicitCreditAmount)) : finalOutstanding;

  if (Math.abs(finalCreditAmount - finalOutstanding) > 0.05) {
    throw new Error(
      `creditAmount (₹${finalCreditAmount}) must equal outstanding (₹${finalOutstanding})`
    );
  }

  const paymentStatus: 'PAID' | 'PARTIAL' | 'UNPAID' =
    finalOutstanding <= 0.009 ? 'PAID' : finalPaid > 0 ? 'PARTIAL' : 'UNPAID';

  return {
    paymentMethod: pm,
    paidAmount: finalPaid,
    outstanding: finalOutstanding,
    creditAmount: finalCreditAmount,
    paymentStatus,
  };
}
