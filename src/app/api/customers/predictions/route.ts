import { NextRequest } from 'next/server';
import { authenticateRequest, jsonResponse, errorResponse } from '@/lib/middleware-server';
import { CustomerStockPrediction } from '@/lib/customer-predictions';
import {
  loadCustomerPredictionsFromDb,
  syncStockAlertNotifications,
} from '@/lib/services/StockAlertNotificationService';

export const dynamic = 'force-dynamic';

function filterPredictions(
  predictions: CustomerStockPrediction[],
  params: URLSearchParams
): CustomerStockPrediction[] {
  const search = (params.get('search') || '').trim().toLowerCase();
  const statusFilter = (params.get('status') || 'ALL').trim().toUpperCase();
  const confidenceFilter = (params.get('confidence') || 'ALL').trim().toUpperCase();
  const dueRemindersOnly = params.get('dueRemindersOnly') === 'true';

  return predictions.filter((item) => {
    if (search) {
      const hay = [
        item.name,
        item.customerCode,
        item.route,
        item.district,
        item.productSummary,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      if (!hay.includes(search)) return false;
    }

    if (statusFilter === 'ACTIVE') {
      if (item.status === 'DORMANT') return false;
    } else if (statusFilter === 'ACTION') {
      if (item.status !== 'CRITICAL' && item.status !== 'WARNING' && !item.isReminderDue) {
        return false;
      }
    } else if (statusFilter === 'REMINDERS') {
      if (!item.nextFollowupDate) return false;
    } else if (statusFilter !== 'ALL') {
      if (item.status !== statusFilter) return false;
    }

    if (confidenceFilter === 'REPEAT') {
      if (item.orderCount < 2) return false;
    } else if (confidenceFilter !== 'ALL') {
      if (item.confidence !== confidenceFilter) return false;
    }

    if (dueRemindersOnly && !item.isReminderDue) {
      return false;
    }

    return true;
  });
}

export async function GET(req: NextRequest) {
  const { error } = await authenticateRequest(req);
  if (error) return error;

  try {
    const { searchParams } = new URL(req.url);
    const { predictions, summary } = await loadCustomerPredictionsFromDb();
    const filtered = filterPredictions(predictions, searchParams);
    const includeMeta = searchParams.get('includeMeta') === 'true';

    if (includeMeta) {
      return jsonResponse(
        {
          predictions: filtered,
          summary,
          generatedAt: new Date().toISOString(),
        },
        200,
        'Predictions calculated'
      );
    }

    return jsonResponse(filtered, 200, 'Predictions calculated');
  } catch (err: any) {
    return errorResponse(err.message || 'Failed to calculate predictions', 500);
  }
}

export async function POST(req: NextRequest) {
  const { user, error } = await authenticateRequest(req);
  if (error) return error;

  try {
    const body = await req.json().catch(() => ({}));
    const includeWarning = body?.includeWarning !== false;
    const includeDigest = body?.includeDigest !== false;

    const result = await syncStockAlertNotifications({
      userId: user.id,
      userRole: user.role,
      includeWarning,
      includeDigest,
    });

    const totalNew = result.createdCount + (result.digestCreated ? 1 : 0);

    return jsonResponse(
      result,
      200,
      totalNew > 0
        ? `Sent ${result.createdCount} customer stock alert(s) to Notifications`
        : result.candidateCount === 0
          ? 'No urgent customer stock alerts require notification right now'
          : 'All current customer stock alerts are already in Notifications'
    );
  } catch (err: any) {
    return errorResponse(err.message || 'Failed to sync stock alert notifications', 500);
  }
}
