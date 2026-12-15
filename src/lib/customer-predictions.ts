export type PredictionStatus = 'CRITICAL' | 'WARNING' | 'HEALTHY' | 'DORMANT';
export type PredictionConfidence = 'HIGH' | 'MEDIUM' | 'LOW';
export type StockAlertStage =
  | 'FOLLOWUP_DUE'
  | 'STOCK_OVERDUE'
  | 'FINISHING_SOON'
  | 'EARLY_WARNING'
  | 'VIP_SLIPPING';

export interface PredictionOrderItemInput {
  quantity: number;
  returnedQty?: number | null;
  weightPerUnit?: number | null;
  totalWeightKg?: number | null;
  product?: {
    name?: string | null;
    unit?: string | null;
    weightKg?: number | null;
  } | null;
}

export interface PredictionOrderInput {
  id?: string;
  orderNumber?: string | null;
  status: string;
  orderDate: Date | string;
  deliveryDate?: Date | string | null;
  totalAmount?: number | null;
  items: PredictionOrderItemInput[];
}

export interface PredictionFollowupInput {
  id: string;
  type: string;
  notes?: string | null;
  nextDate?: Date | string | null;
  completedAt?: Date | string | null;
  createdBy?: string | null;
  createdAt: Date | string;
}

export interface PredictionCustomerInput {
  id: string;
  customerId?: string | null;
  name: string;
  ownerName?: string | null;
  type?: string | null;
  status?: string | null;
  phone?: string | null;
  whatsapp?: string | null;
  route?: string | null;
  district?: string | null;
  nextFollowupDate?: Date | string | null;
  lastPurchaseDate?: Date | string | null;
  salesOrders: PredictionOrderInput[];
  followups?: PredictionFollowupInput[];
}

export interface PredictionVisitRecord {
  date: string;
  kg: number;
  units: number;
  productSummary: string;
  orderCount: number;
}

export interface CustomerStockPrediction {
  id: string;
  customerCode: string | null;
  name: string;
  ownerName: string | null;
  customerType: string;
  route: string | null;
  district: string | null;
  phone: string | null;
  whatsapp: string | null;
  callNumber: string | null;
  whatsappNumber: string | null;
  lastOrderDate: string;
  lastOrderQty: number;
  lastOrderKg: number;
  lastOrderUnits: number;
  unitLabel: 'kg';
  productSummary: string;
  daysSinceLastOrder: number;
  dailyConsumptionRate: number;
  avgCycleDays: number | null;
  recommendedOrderKg: number;
  estimatedStockDays: number;
  estimatedRunOutDate: string;
  daysUntilRunOut: number;
  status: PredictionStatus;
  confidence: PredictionConfidence;
  alertStage: StockAlertStage | null;
  vipSlipping: boolean;
  orderCount: number;
  rawOrderCount: number;
  nextFollowupDate: string | null;
  daysUntilReminder: number | null;
  isReminderDue: boolean;
  isSnoozed: boolean;
  lastFollowup: {
    id: string;
    type: string;
    notes: string | null;
    nextDate: string | null;
    completedAt: string | null;
    createdBy: string | null;
    createdAt: string;
  } | null;
  recentVisits: PredictionVisitRecord[];
  whatsappMessage: string;
}

export interface PredictionSummary {
  total: number;
  critical: number;
  warning: number;
  healthy: number;
  dormant: number;
  actionRequired: number;
  remindersDue: number;
  scheduledReminders: number;
  repeatCustomers: number;
  singleOrderCustomers: number;
  baselineDailyKgRate: number;
}

const MS_PER_DAY = 86_400_000;
const FALLBACK_MEDIAN_KG_PER_DAY = 0.9;
const MIN_VALID_YEAR = 2000;
const SAME_VISIT_MERGE_DAYS = 2;
const DORMANT_OVERDUE_THRESHOLD_DAYS = -30;
const EXCLUDED_ORDER_STATUSES = new Set(['CANCELLED', 'RETURNED']);
const EXCLUDED_CUSTOMER_STATUSES = new Set(['INACTIVE', 'LOST']);

const STATUS_PRIORITY: Record<PredictionStatus, number> = {
  CRITICAL: 0,
  WARNING: 1,
  HEALTHY: 2,
  DORMANT: 3,
};

const CONFIDENCE_PRIORITY: Record<PredictionConfidence, number> = {
  HIGH: 0,
  MEDIUM: 1,
  LOW: 2,
};

function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function toUTCStartOfDay(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
}

/**
 * Parses a date while strictly rejecting null, invalid dates, and pre-2000
 * Unix-epoch artifacts (e.g. `new Date(null)` -> 1970-01-01).
 */
export function parseValidOrderDate(value: Date | string | null | undefined): Date | null {
  if (!value) return null;
  const d = value instanceof Date ? new Date(value.getTime()) : new Date(value);
  if (isNaN(d.getTime()) || d.getUTCFullYear() < MIN_VALID_YEAR) {
    return null;
  }
  return d;
}

function calendarDaysBetween(earlier: Date, later: Date): number {
  return Math.round(
    (toUTCStartOfDay(later).getTime() - toUTCStartOfDay(earlier).getTime()) / MS_PER_DAY
  );
}

/**
 * Formats a date using Indian display conventions for WhatsApp message copy.
 */
function formatShortDate(date: Date): string {
  return date.toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

/**
 * Normalizes phone numbers for WhatsApp `wa.me` links (auto-prefixing `91` on 10-digit Indian numbers).
 */
export function normalizePhoneForWhatsApp(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let digits = raw.replace(/\D/g, '');
  if (!digits) return null;
  if (digits.length === 11 && digits.startsWith('0')) {
    digits = digits.slice(1);
  }
  if (digits.length === 10) {
    digits = `91${digits}`;
  }
  return digits.length >= 10 ? digits : null;
}

/**
 * Normalizes a phone number for `tel:` links.
 */
export function normalizePhoneForCall(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  const digits = trimmed.replace(/\D/g, '');
  if (digits.length < 7) return null;
  if (trimmed.startsWith('+')) return `+${digits}`;
  return digits.length === 10 ? `+91${digits}` : digits;
}

function summarizeProducts(prodKg: Map<string, number>): string {
  const sorted = Array.from(prodKg.entries())
    .filter(([, kg]) => kg > 0)
    .sort((a, b) => b[1] - a[1]);

  if (sorted.length === 0) return 'Candles';
  if (sorted.length === 1) return sorted[0][0];
  if (sorted.length === 2) return `${sorted[0][0]}, ${sorted[1][0]}`;
  return `${sorted[0][0]}, ${sorted[1][0]} +${sorted.length - 2} more`;
}

interface NormalizedOrder {
  orderDate: Date;
  effectiveDate: Date;
  kg: number;
  units: number;
  prodKg: Map<string, number>;
}

interface GroupedVisit {
  orderDate: Date;
  effectiveDate: Date;
  kg: number;
  units: number;
  orderCount: number;
  prodKg: Map<string, number>;
}

function groupOrdersIntoVisits(orders: PredictionOrderInput[]): {
  visits: GroupedVisit[];
  rawOrderCount: number;
} {
  const normalized: NormalizedOrder[] = [];

  for (const order of orders) {
    const status = String(order.status || '').toUpperCase();
    if (EXCLUDED_ORDER_STATUSES.has(status)) continue;

    const delivery = parseValidOrderDate(order.deliveryDate);
    const ordered = parseValidOrderDate(order.orderDate);
    const effective = delivery ?? ordered;
    if (!effective) continue;

    let kg = 0;
    let units = 0;
    const prodKg = new Map<string, number>();

    for (const item of order.items || []) {
      const qty = Number(item.quantity || 0);
      const returned = Number(item.returnedQty || 0);
      const netQty = Math.max(0, qty - returned);
      if (qty <= 0 || netQty <= 0) continue;

      const fallbackWeight =
        item.weightPerUnit && item.weightPerUnit > 0
          ? Number(item.weightPerUnit)
          : item.product?.weightKg && item.product.weightKg > 0
            ? Number(item.product.weightKg)
            : 1;

      const itemKg =
        item.totalWeightKg != null && Number(item.totalWeightKg) > 0
          ? Number(item.totalWeightKg) * (netQty / qty)
          : netQty * fallbackWeight;

      if (itemKg <= 0) continue;

      kg += itemKg;
      units += netQty;
      const productName = (item.product?.name || 'Candle').trim();
      prodKg.set(productName, (prodKg.get(productName) || 0) + itemKg);
    }

    if (kg <= 0 && units <= 0) continue;

    normalized.push({
      orderDate: ordered ?? effective,
      effectiveDate: effective,
      kg,
      units,
      prodKg,
    });
  }

  // Sort chronologically by order date first so split dispatches with mixed deliveryDate stay adjacent.
  normalized.sort(
    (a, b) =>
      a.orderDate.getTime() - b.orderDate.getTime() ||
      a.effectiveDate.getTime() - b.effectiveDate.getTime()
  );

  const visits: GroupedVisit[] = [];
  for (const entry of normalized) {
    const prev = visits[visits.length - 1];
    if (prev) {
      const orderGap = Math.abs(calendarDaysBetween(prev.orderDate, entry.orderDate));
      const effectiveGap = Math.abs(calendarDaysBetween(prev.effectiveDate, entry.effectiveDate));
      if (orderGap <= SAME_VISIT_MERGE_DAYS || effectiveGap <= SAME_VISIT_MERGE_DAYS) {
        if (entry.orderDate > prev.orderDate) prev.orderDate = entry.orderDate;
        if (entry.effectiveDate > prev.effectiveDate) prev.effectiveDate = entry.effectiveDate;
        prev.kg += entry.kg;
        prev.units += entry.units;
        prev.orderCount += 1;
        for (const [k, v] of entry.prodKg) {
          prev.prodKg.set(k, (prev.prodKg.get(k) || 0) + v);
        }
        continue;
      }
    }

    visits.push({
      orderDate: entry.orderDate,
      effectiveDate: entry.effectiveDate,
      kg: entry.kg,
      units: entry.units,
      orderCount: 1,
      prodKg: new Map(entry.prodKg),
    });
  }

  visits.sort((a, b) => a.effectiveDate.getTime() - b.effectiveDate.getTime());
  return { visits, rawOrderCount: normalized.length };
}

function getTierMultiplier(customerType: string | null | undefined): number {
  const t = String(customerType || '').toUpperCase();
  if (t === 'DISTRIBUTOR') return 1.5;
  if (t === 'WHOLESALER') return 1.25;
  return 1.0;
}

function computeRepeatStats(visits: GroupedVisit[]): {
  weightedKgRate: number;
  weightedCycleDays: number;
  avgHistoricalKg: number;
  recommendedOrderKg: number;
} {
  let weightedKg = 0;
  let weightedDays = 0;
  let weightedGap = 0;
  let weightSum = 0;

  for (let i = 1; i < visits.length; i++) {
    const gap = Math.max(1, calendarDaysBetween(visits[i - 1].effectiveDate, visits[i].effectiveDate));
    const weight = i; // Emphasize recent reorder intervals
    weightedKg += weight * visits[i - 1].kg;
    weightedDays += weight * gap;
    weightedGap += weight * gap;
    weightSum += weight;
  }

  let recWeightedOrderKg = 0;
  let recWeightTotal = 0;
  const recentSlice = visits.slice(-4);
  for (let i = 0; i < recentSlice.length; i++) {
    const w = i + 1;
    recWeightedOrderKg += w * recentSlice[i].kg;
    recWeightTotal += w;
  }
  const avgRecentKg = recWeightTotal > 0 ? recWeightedOrderKg / recWeightTotal : visits[visits.length - 1].kg;
  const recommendedOrderKg =
    avgRecentKg >= 15 ? Math.max(5, Math.round(avgRecentKg / 5) * 5) : Math.max(1, Math.round(avgRecentKg));

  return {
    weightedKgRate: weightedDays > 0 ? weightedKg / weightedDays : FALLBACK_MEDIAN_KG_PER_DAY,
    weightedCycleDays: weightSum > 0 ? weightedGap / weightSum : 30,
    avgHistoricalKg: weightSum > 0 ? weightedKg / weightSum : visits[0].kg,
    recommendedOrderKg,
  };
}

function formatSuggestedQty(kg: number): number {
  if (kg >= 15) return Math.max(5, Math.round(kg / 5) * 5);
  return Math.max(1, Math.round(kg));
}

function buildWhatsAppMessage(params: {
  customerName: string;
  lastOrderKg: number;
  recommendedOrderKg: number;
  productSummary: string;
  lastOrderDate: Date;
  estimatedRunOutDate: Date;
  daysUntilRunOut: number;
}): string {
  const lastDateStr = formatShortDate(params.lastOrderDate);
  const runOutStr = formatShortDate(params.estimatedRunOutDate);
  const qtyText = `${round2(params.lastOrderKg)} kg`;
  const recText = `~${params.recommendedOrderKg} kg`;

  if (params.daysUntilRunOut <= 0) {
    return (
      `Hello ${params.customerName}, gentle reminder from Khalid Enterprises: ` +
      `your previous delivery of ${qtyText} (${params.productSummary}) was on ${lastDateStr}. ` +
      `Your stock may now be finishing or out of stock. Would you like us to reserve your usual ${recText} order for dispatch?`
    );
  }

  return (
    `Hello ${params.customerName}, friendly reminder from Khalid Enterprises: ` +
    `your last delivery of ${qtyText} (${params.productSummary}) was on ${lastDateStr} and may finish around ${runOutStr}. ` +
    `Would you like us to book ${recText} so you stay stocked in time?`
  );
}

export function summarizePredictions(
  predictions: CustomerStockPrediction[],
  baselineDailyKgRate = FALLBACK_MEDIAN_KG_PER_DAY
): PredictionSummary {
  let critical = 0;
  let warning = 0;
  let healthy = 0;
  let dormant = 0;
  let remindersDue = 0;
  let scheduledReminders = 0;
  let repeatCustomers = 0;
  let singleOrderCustomers = 0;

  for (const p of predictions) {
    if (p.status === 'CRITICAL') critical++;
    else if (p.status === 'WARNING') warning++;
    else if (p.status === 'HEALTHY') healthy++;
    else if (p.status === 'DORMANT') dormant++;

    if (p.isReminderDue) remindersDue++;
    if (p.nextFollowupDate) scheduledReminders++;
    if (p.orderCount >= 2) repeatCustomers++;
    else singleOrderCustomers++;
  }

  return {
    total: predictions.length,
    critical,
    warning,
    healthy,
    dormant,
    actionRequired: critical + warning,
    remindersDue,
    scheduledReminders,
    repeatCustomers,
    singleOrderCustomers,
    baselineDailyKgRate: round2(baselineDailyKgRate),
  };
}

/**
 * Computes stock run-out predictions and follow-up reminder metadata for active customers.
 */
export function calculateCustomerPredictions(
  customers: PredictionCustomerInput[],
  nowInput: Date = new Date()
): {
  predictions: CustomerStockPrediction[];
  summary: PredictionSummary;
} {
  const nowDay = toUTCStartOfDay(nowInput);

  const groupedByCustomer: Array<{
    customer: PredictionCustomerInput;
    visits: GroupedVisit[];
    rawOrderCount: number;
  }> = [];

  for (const customer of customers) {
    if (EXCLUDED_CUSTOMER_STATUSES.has(String(customer.status || '').toUpperCase())) {
      continue;
    }
    const { visits, rawOrderCount } = groupOrdersIntoVisits(customer.salesOrders || []);
    if (visits.length === 0) continue;
    groupedByCustomer.push({ customer, visits, rawOrderCount });
  }

  // Derive business-wide median KG/day from actual repeat buyers so single-order baselines reflect real turnover.
  const observedRates: number[] = [];
  for (const { visits } of groupedByCustomer) {
    if (visits.length >= 2) {
      const { weightedKgRate } = computeRepeatStats(visits);
      if (weightedKgRate > 0.05 && Number.isFinite(weightedKgRate)) {
        observedRates.push(weightedKgRate);
      }
    }
  }
  observedRates.sort((a, b) => a - b);
  const globalMedianRate =
    observedRates.length > 0
      ? observedRates[Math.floor(observedRates.length / 2)]
      : FALLBACK_MEDIAN_KG_PER_DAY;

  const predictions: CustomerStockPrediction[] = groupedByCustomer.map(
    ({ customer, visits, rawOrderCount }) => {
      const lastVisit = visits[visits.length - 1];
      const lastOrderDay = toUTCStartOfDay(lastVisit.effectiveDate);
      const daysSinceLastOrder = Math.max(0, calendarDaysBetween(lastOrderDay, nowDay));
      const tierRate = Math.max(0.25, globalMedianRate * getTierMultiplier(customer.type));

      let dailyConsumptionRate = tierRate;
      let avgCycleDays: number | null = null;
      let recommendedOrderKg = formatSuggestedQty(lastVisit.kg);
      let estimatedStockDays = 30;
      let confidence: PredictionConfidence = 'LOW';

      if (visits.length >= 2) {
        const stats = computeRepeatStats(visits);
        dailyConsumptionRate = Math.max(0.1, stats.weightedKgRate);
        avgCycleDays = round2(stats.weightedCycleDays);
        recommendedOrderKg = stats.recommendedOrderKg;
        const sizeRatio = stats.avgHistoricalKg > 0 ? lastVisit.kg / stats.avgHistoricalKg : 1;

        if (sizeRatio > 3 || sizeRatio < 0.25) {
          // Guard against dramatic trial-vs-bulk shifts (e.g. 3 kg trial then 60 kg order after 114 days).
          const baselineDays = clamp(lastVisit.kg / tierRate, 10, 90);
          estimatedStockDays = Math.round(
            0.45 * Math.min(90, stats.weightedCycleDays) + 0.55 * baselineDays
          );
          dailyConsumptionRate = lastVisit.kg / Math.max(1, estimatedStockDays);
        } else {
          estimatedStockDays = Math.round(clamp(lastVisit.kg / dailyConsumptionRate, 5, 120));
        }
        confidence = visits.length >= 3 ? 'HIGH' : 'MEDIUM';
      } else {
        estimatedStockDays = Math.round(clamp(lastVisit.kg / tierRate, 14, 60));
        confidence = 'LOW';
      }

      const estimatedRunOutDate = new Date(lastOrderDay.getTime() + estimatedStockDays * MS_PER_DAY);
      const daysUntilRunOut = calendarDaysBetween(nowDay, estimatedRunOutDate);

      let status: PredictionStatus = 'HEALTHY';
      if (daysUntilRunOut < DORMANT_OVERDUE_THRESHOLD_DAYS) {
        status = 'DORMANT';
      } else if (daysUntilRunOut <= 3) {
        status = 'CRITICAL';
      } else if (daysUntilRunOut <= 10) {
        status = 'WARNING';
      }

      const sortedFollowups = [...(customer.followups || [])].sort(
        (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
      );
      const latestFollowup = sortedFollowups[0] || null;
      const explicitFollowupDate = parseValidOrderDate(customer.nextFollowupDate);
      const fallbackFollowupDate = latestFollowup ? parseValidOrderDate(latestFollowup.nextDate) : null;
      const reminderDate = explicitFollowupDate ?? fallbackFollowupDate;
      const daysUntilReminder = reminderDate ? calendarDaysBetween(nowDay, reminderDate) : null;
      const isReminderDue = daysUntilReminder !== null && daysUntilReminder <= 0;
      const isSnoozed = daysUntilReminder !== null && daysUntilReminder > 0;

      const vipSlipping =
        visits.length >= 3 &&
        avgCycleDays !== null &&
        daysSinceLastOrder >= Math.max(avgCycleDays * 1.5, 25);

      let alertStage: StockAlertStage | null = null;
      if (isReminderDue) {
        alertStage = 'FOLLOWUP_DUE';
      } else if (!isSnoozed) {
        if (daysUntilRunOut < 0 && daysUntilRunOut >= DORMANT_OVERDUE_THRESHOLD_DAYS) {
          alertStage = 'STOCK_OVERDUE';
        } else if (daysUntilRunOut >= 0 && daysUntilRunOut <= 3) {
          alertStage = 'FINISHING_SOON';
        } else if (daysUntilRunOut >= 4 && daysUntilRunOut <= 7) {
          alertStage = 'EARLY_WARNING';
        } else if (vipSlipping && status !== 'HEALTHY') {
          alertStage = 'VIP_SLIPPING';
        }
      }

      const productSummary = summarizeProducts(lastVisit.prodKg);
      const lastOrderKg = round2(lastVisit.kg);

      const recentVisits: PredictionVisitRecord[] = visits
        .slice(-6)
        .reverse()
        .map((v) => ({
          date: v.effectiveDate.toISOString(),
          kg: round2(v.kg),
          units: round2(v.units),
          productSummary: summarizeProducts(v.prodKg),
          orderCount: v.orderCount,
        }));

      const rawCallNumber = customer.phone || customer.whatsapp;
      const rawWhatsApp = customer.whatsapp || customer.phone;

      return {
        id: customer.id,
        customerCode: customer.customerId || null,
        name: customer.name.trim(),
        ownerName: customer.ownerName || null,
        customerType: customer.type || 'RETAILER',
        route: customer.route || null,
        district: customer.district || null,
        phone: customer.phone || null,
        whatsapp: customer.whatsapp || null,
        callNumber: normalizePhoneForCall(rawCallNumber),
        whatsappNumber: normalizePhoneForWhatsApp(rawWhatsApp),
        lastOrderDate: lastVisit.effectiveDate.toISOString(),
        lastOrderQty: lastOrderKg,
        lastOrderKg,
        lastOrderUnits: round2(lastVisit.units),
        unitLabel: 'kg',
        productSummary,
        daysSinceLastOrder,
        dailyConsumptionRate: round2(dailyConsumptionRate),
        avgCycleDays,
        recommendedOrderKg,
        estimatedStockDays,
        estimatedRunOutDate: estimatedRunOutDate.toISOString(),
        daysUntilRunOut,
        status,
        confidence,
        alertStage,
        vipSlipping,
        orderCount: visits.length,
        rawOrderCount,
        nextFollowupDate: reminderDate ? reminderDate.toISOString() : null,
        daysUntilReminder,
        isReminderDue,
        isSnoozed,
        lastFollowup: latestFollowup
          ? {
              id: latestFollowup.id,
              type: latestFollowup.type,
              notes: latestFollowup.notes ?? null,
              nextDate: latestFollowup.nextDate ? new Date(latestFollowup.nextDate).toISOString() : null,
              completedAt: latestFollowup.completedAt
                ? new Date(latestFollowup.completedAt).toISOString()
                : null,
              createdBy: latestFollowup.createdBy ?? null,
              createdAt: new Date(latestFollowup.createdAt).toISOString(),
            }
          : null,
        recentVisits,
        whatsappMessage: buildWhatsAppMessage({
          customerName: customer.name.trim(),
          lastOrderKg,
          recommendedOrderKg,
          productSummary,
          lastOrderDate: lastVisit.effectiveDate,
          estimatedRunOutDate,
          daysUntilRunOut,
        }),
      };
    }
  );

  // Sort by actionable urgency: due scheduled reminders first, then Critical (repeat buyers & soonest/most recent),
  // then Warning, Healthy, and finally Dormant win-back accounts.
  predictions.sort((a, b) => {
    if (a.isReminderDue !== b.isReminderDue) {
      return a.isReminderDue ? -1 : 1;
    }

    const statusDiff = STATUS_PRIORITY[a.status] - STATUS_PRIORITY[b.status];
    if (statusDiff !== 0) return statusDiff;

    if (a.status === 'CRITICAL') {
      const confDiff = CONFIDENCE_PRIORITY[a.confidence] - CONFIDENCE_PRIORITY[b.confidence];
      if (confDiff !== 0) return confDiff;
      // Within same confidence tier in CRITICAL, show accounts due right now (+3..0..-10) before older overdue
      return b.daysUntilRunOut - a.daysUntilRunOut;
    }

    if (a.status === 'DORMANT') {
      const confDiff = CONFIDENCE_PRIORITY[a.confidence] - CONFIDENCE_PRIORITY[b.confidence];
      if (confDiff !== 0) return confDiff;
      return b.daysUntilRunOut - a.daysUntilRunOut;
    }

    return a.daysUntilRunOut - b.daysUntilRunOut;
  });

  const summary = summarizePredictions(predictions, globalMedianRate);
  return { predictions, summary };
}
