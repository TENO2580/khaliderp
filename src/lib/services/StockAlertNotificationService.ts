import prisma from '@/lib/db';
import {
  calculateCustomerPredictions,
  CustomerStockPrediction,
  parseValidOrderDate,
  PredictionSummary,
  StockAlertStage,
} from '@/lib/customer-predictions';
import { NotificationPriority, UserRole } from '@prisma/client';

export async function loadCustomerPredictionsFromDb(): Promise<{
  predictions: CustomerStockPrediction[];
  summary: PredictionSummary;
}> {
  const customers = await prisma.customer.findMany({
    where: {
      status: { notIn: ['INACTIVE', 'LOST'] },
    },
    select: {
      id: true,
      customerId: true,
      name: true,
      ownerName: true,
      type: true,
      status: true,
      phone: true,
      whatsapp: true,
      route: true,
      district: true,
      nextFollowupDate: true,
      lastPurchaseDate: true,
      salesOrders: {
        where: { status: { notIn: ['CANCELLED', 'RETURNED'] } },
        orderBy: { orderDate: 'asc' },
        select: {
          id: true,
          orderNumber: true,
          status: true,
          orderDate: true,
          deliveryDate: true,
          totalAmount: true,
          items: {
            select: {
              quantity: true,
              returnedQty: true,
              weightPerUnit: true,
              totalWeightKg: true,
              product: {
                select: {
                  name: true,
                  unit: true,
                  weightKg: true,
                },
              },
            },
          },
        },
      },
      followups: {
        orderBy: { createdAt: 'desc' },
        take: 3,
        select: {
          id: true,
          type: true,
          notes: true,
          nextDate: true,
          completedAt: true,
          createdBy: true,
          createdAt: true,
        },
      },
    },
  });

  return calculateCustomerPredictions(customers);
}

function buildAlertContent(c: CustomerStockPrediction, stage: StockAlertStage): {
  title: string;
  message: string;
  priority: NotificationPriority;
  icon: string;
  color: string;
} {
  const runOutValid = parseValidOrderDate(c.estimatedRunOutDate);
  const runOutText = runOutValid
    ? runOutValid.toLocaleDateString('en-IN', {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
        timeZone: 'UTC',
      })
    : 'soon';

  const recText = `Suggested order: ~${c.recommendedOrderKg} kg (${c.productSummary}).`;

  switch (stage) {
    case 'FOLLOWUP_DUE':
      return {
        title: `Follow-Up Due: ${c.name}`,
        message: `Scheduled reminder due today. Last delivery: ${c.lastOrderQty} kg (${c.productSummary}). ${recText}`,
        priority: 'CRITICAL',
        icon: 'alert',
        color: 'red',
      };
    case 'STOCK_OVERDUE': {
      const overdueDays = Math.abs(c.daysUntilRunOut);
      return {
        title: `Stock May Be Over: ${c.name}`,
        message: `${c.lastOrderQty} kg (${c.productSummary}) estimated finished ${overdueDays === 1 ? '1 day' : `${overdueDays} days`} ago (around ${runOutText}). ${recText}`,
        priority: c.confidence === 'HIGH' || overdueDays <= 7 ? 'CRITICAL' : 'HIGH',
        icon: 'alert',
        color: 'red',
      };
    }
    case 'FINISHING_SOON':
      return {
        title:
          c.daysUntilRunOut <= 0
            ? `Stock Finishing Today: ${c.name}`
            : `Stock Finishing in ${c.daysUntilRunOut}d: ${c.name}`,
        message: `Last delivery ${c.lastOrderQty} kg (~${c.dailyConsumptionRate} kg/day) estimated to finish on ${runOutText}. ${recText}`,
        priority: 'HIGH',
        icon: 'alert',
        color: 'orange',
      };
    case 'EARLY_WARNING':
      return {
        title: `Low Stock in ${c.daysUntilRunOut} Days: ${c.name}`,
        message: `Send advance reminder to ${c.name}: ${c.lastOrderQty} kg delivery may run out around ${runOutText}. ${recText}`,
        priority: 'MEDIUM',
        icon: 'package',
        color: 'orange',
      };
    case 'VIP_SLIPPING':
      return {
        title: `Repeat Buyer Delay: ${c.name}`,
        message: `${c.name} usually reorders every ~${Math.round(c.avgCycleDays || 30)} days (${c.orderCount} orders), now ${c.daysSinceLastOrder} days since last ${c.lastOrderQty} kg order.`,
        priority: 'HIGH',
        icon: 'users',
        color: 'orange',
      };
  }
}

export interface SyncStockNotificationsResult {
  createdCount: number;
  skippedCount: number;
  candidateCount: number;
  digestCreated: boolean;
}

export async function syncStockAlertNotifications(params: {
  userId: string;
  userRole: string;
  includeWarning?: boolean;
  includeDigest?: boolean;
}): Promise<SyncStockNotificationsResult> {
  const { userId, userRole, includeWarning = true, includeDigest = true } = params;
  const { predictions } = await loadCustomerPredictionsFromDb();

  const candidates = predictions.filter((p) => {
    if (!p.alertStage) return false;
    if (p.alertStage === 'EARLY_WARNING' && !includeWarning) return false;
    return true;
  });

  const targetRole: UserRole =
    userRole === 'SALES_EXECUTIVE' ? 'SALES_EXECUTIVE' : 'ADMIN';

  const now = new Date();
  const sevenDaysAgo = new Date(now.getTime() - 7 * 86_400_000);
  const todayKey = now.toISOString().slice(0, 10);

  let createdCount = 0;
  let skippedCount = 0;
  let digestCreated = false;

  if (candidates.length > 0) {
    const recentNotifications = await prisma.notification.findMany({
      where: {
        module: 'CUSTOMERS',
        category: 'STOCK_ALERT',
        referenceType: 'CustomerStockAlert',
        referenceId: { in: candidates.map((c) => c.id) },
        createdAt: { gte: sevenDaysAgo },
        isArchived: false,
      },
      select: { referenceId: true, metadata: true },
    });

    const notifiedStageByCustomer = new Map<string, Set<string>>();
    for (const n of recentNotifications) {
      if (!n.referenceId) continue;
      const meta = (n.metadata as Record<string, any>) || {};
      const stage = String(meta.alertStage || 'LEGACY');
      if (!notifiedStageByCustomer.has(n.referenceId)) {
        notifiedStageByCustomer.set(n.referenceId, new Set());
      }
      notifiedStageByCustomer.get(n.referenceId)!.add(stage);
    }

    const toCreate = candidates.filter((c) => {
      const stages = notifiedStageByCustomer.get(c.id);
      if (!stages) return true;
      // Avoid repeating identical milestone or legacy alerts inside 7 days.
      return !stages.has(c.alertStage!) && !stages.has('LEGACY');
    });

    skippedCount = candidates.length - toCreate.length;

    if (toCreate.length > 0) {
      await prisma.notification.createMany({
        data: toCreate.map((c) => {
          const content = buildAlertContent(c, c.alertStage!);
          return {
            role: targetRole,
            module: 'CUSTOMERS' as const,
            category: 'STOCK_ALERT',
            priority: content.priority,
            title: content.title,
            message: content.message,
            referenceType: 'CustomerStockAlert',
            referenceId: c.id,
            link: `/dashboard/customers/followups?search=${encodeURIComponent(c.name)}`,
            icon: content.icon,
            color: content.color,
            createdById: userId,
            createdAt: now,
            metadata: {
              customerId: c.id,
              customerName: c.name,
              status: c.status,
              alertStage: c.alertStage,
              daysUntilRunOut: c.daysUntilRunOut,
              estimatedRunOutDate: c.estimatedRunOutDate,
              lastOrderDate: c.lastOrderDate,
              lastOrderQtyKg: c.lastOrderQty,
              recommendedOrderKg: c.recommendedOrderKg,
              productSummary: c.productSummary,
              whatsappNumber: c.whatsappNumber,
              callNumber: c.callNumber,
              whatsappMessage: c.whatsappMessage,
            },
          };
        }),
      });
      createdCount = toCreate.length;
    }
  }

  // Create at most one daily digest briefing whenever any customer requires attention today.
  if (includeDigest && candidates.length > 0) {
    const overdueCount = candidates.filter((c) => c.alertStage === 'STOCK_OVERDUE').length;
    const soonCount = candidates.filter(
      (c) => c.alertStage === 'FINISHING_SOON' || c.alertStage === 'EARLY_WARNING'
    ).length;
    const dueFollowups = candidates.filter((c) => c.alertStage === 'FOLLOWUP_DUE').length;
    const vipDelays = candidates.filter((c) => c.vipSlipping).length;

    const existingDigest = await prisma.notification.findFirst({
      where: {
        module: 'CUSTOMERS',
        category: 'DAILY_STOCK_DIGEST',
        referenceType: 'CustomerStockDigest',
        referenceId: todayKey,
        isArchived: false,
      },
      select: { id: true },
    });

    if (!existingDigest) {
      const parts: string[] = [];
      if (overdueCount > 0) parts.push(`${overdueCount} may be out of stock`);
      if (soonCount > 0) parts.push(`${soonCount} finishing within 7 days`);
      if (dueFollowups > 0) parts.push(`${dueFollowups} reminder(s) due today`);
      if (vipDelays > 0) parts.push(`${vipDelays} regular buyer(s) overdue`);

      await prisma.notification.create({
        data: {
          role: targetRole,
          module: 'CUSTOMERS',
          category: 'DAILY_STOCK_DIGEST',
          priority: overdueCount > 0 || dueFollowups > 0 ? 'HIGH' : 'MEDIUM',
          title: `Client Stock Briefing (${todayKey})`,
          message: `${parts.join(', ')}. Tap to review and send WhatsApp/Call reminders.`,
          referenceType: 'CustomerStockDigest',
          referenceId: todayKey,
          link: '/dashboard/customers/followups?status=ACTION',
          icon: 'users',
          color: overdueCount > 0 ? 'red' : 'orange',
          createdById: userId,
          metadata: {
            digestDate: todayKey,
            overdueCount,
            soonCount,
            dueFollowups,
            vipDelays,
          },
        },
      });
      digestCreated = true;
    }
  }

  return {
    createdCount,
    skippedCount,
    candidateCount: candidates.length,
    digestCreated,
  };
}
