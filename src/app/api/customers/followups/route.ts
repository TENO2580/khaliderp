import { NextRequest } from 'next/server';
import prisma from '@/lib/db';
import { authenticateRequest, jsonResponse, errorResponse } from '@/lib/middleware-server';
import { FollowupType } from '@prisma/client';

export const dynamic = 'force-dynamic';

const VALID_TYPES: FollowupType[] = ['CALL', 'VISIT', 'EMAIL', 'WHATSAPP', 'MEETING', 'OTHER'];

function parseFollowupDate(nextDate?: string | null, snoozeDays?: number | null): Date | null {
  if (nextDate && typeof nextDate === 'string' && nextDate.trim()) {
    const raw = nextDate.trim();
    const parsed = new Date(raw.length === 10 ? `${raw}T00:00:00.000Z` : raw);
    if (!isNaN(parsed.getTime()) && parsed.getUTCFullYear() >= 2000) {
      return parsed;
    }
  }
  if (typeof snoozeDays === 'number' && Number.isFinite(snoozeDays) && snoozeDays > 0) {
    const now = new Date();
    const target = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    target.setUTCDate(target.getUTCDate() + Math.min(365, Math.round(snoozeDays)));
    return target;
  }
  return null;
}

export async function GET(req: NextRequest) {
  const { error } = await authenticateRequest(req);
  if (error) return error;

  try {
    const { searchParams } = new URL(req.url);
    const customerId = searchParams.get('customerId') || '';
    const limit = Math.min(200, Math.max(1, parseInt(searchParams.get('limit') || '50', 10) || 50));

    const followups = await prisma.customerFollowup.findMany({
      where: customerId ? { customerId } : undefined,
      orderBy: { createdAt: 'desc' },
      take: limit,
      include: {
        customer: {
          select: {
            id: true,
            customerId: true,
            name: true,
            phone: true,
            whatsapp: true,
            nextFollowupDate: true,
          },
        },
      },
    });

    return jsonResponse(followups, 200, 'Customer followups fetched');
  } catch (err: any) {
    return errorResponse(err.message || 'Failed to fetch followups', 500);
  }
}

export async function POST(req: NextRequest) {
  const { user, error } = await authenticateRequest(req);
  if (error) return error;

  try {
    const body = await req.json();
    const customerId = String(body?.customerId || '').trim();
    if (!customerId) {
      return errorResponse('customerId is required', 400);
    }

    const customer = await prisma.customer.findUnique({
      where: { id: customerId },
      select: { id: true, customerId: true, name: true, nextFollowupDate: true },
    });

    if (!customer) {
      return errorResponse('Customer not found', 404);
    }

    const requestedType = String(body?.type || 'CALL').toUpperCase() as FollowupType;
    const type: FollowupType = VALID_TYPES.includes(requestedType) ? requestedType : 'CALL';
    const notes = typeof body?.notes === 'string' && body.notes.trim() ? body.notes.trim() : null;
    const snoozeDays = body?.snoozeDays !== undefined && body?.snoozeDays !== null
      ? Number(body.snoozeDays)
      : null;
    const resolvedNextDate = parseFollowupDate(body?.nextDate, snoozeDays);
    const markPreviousCompleted = body?.markPreviousCompleted !== false;

    const result = await prisma.$transaction(async (tx) => {
      if (markPreviousCompleted) {
        await tx.customerFollowup.updateMany({
          where: { customerId: customer.id, completedAt: null },
          data: { completedAt: new Date() },
        });
      }

      const followup = await tx.customerFollowup.create({
        data: {
          customerId: customer.id,
          type,
          notes,
          nextDate: resolvedNextDate,
          completedAt: resolvedNextDate ? null : new Date(),
          createdBy: user.name || user.email,
        },
      });

      const updatedCustomer = await tx.customer.update({
        where: { id: customer.id },
        data: { nextFollowupDate: resolvedNextDate },
        select: { id: true, name: true, customerId: true, nextFollowupDate: true },
      });

      await tx.auditLog.create({
        data: {
          userId: user.id,
          action: 'CREATE_CUSTOMER_FOLLOWUP',
          entity: 'CustomerFollowup',
          entityId: followup.id,
          newData: {
            customerId: customer.id,
            customerCode: customer.customerId,
            customerName: customer.name,
            type,
            notes,
            nextDate: resolvedNextDate,
          },
        },
      });

      return { followup, customer: updatedCustomer };
    });

    return jsonResponse(result, 201, resolvedNextDate ? 'Follow-up reminder scheduled' : 'Follow-up logged');
  } catch (err: any) {
    return errorResponse(err.message || 'Failed to log follow-up', 500);
  }
}

export async function PATCH(req: NextRequest) {
  const { user, error } = await authenticateRequest(req);
  if (error) return error;

  try {
    const body = await req.json();
    const customerId = String(body?.customerId || '').trim();
    const action = String(body?.action || '').trim();

    if (!customerId) {
      return errorResponse('customerId is required', 400);
    }

    const customer = await prisma.customer.findUnique({
      where: { id: customerId },
      select: { id: true, name: true, nextFollowupDate: true },
    });

    if (!customer) {
      return errorResponse('Customer not found', 404);
    }

    const nextDate =
      action === 'clearReminder'
        ? null
        : parseFollowupDate(body?.nextDate, body?.snoozeDays ? Number(body.snoozeDays) : null);

    if (action === 'reschedule' && !nextDate) {
      return errorResponse('A valid future reminder date is required', 400);
    }

    const updated = await prisma.$transaction(async (tx) => {
      if (action === 'clearReminder') {
        await tx.customerFollowup.updateMany({
          where: { customerId: customer.id, completedAt: null },
          data: { completedAt: new Date() },
        });
      }

      const updatedCustomer = await tx.customer.update({
        where: { id: customer.id },
        data: { nextFollowupDate: nextDate },
        select: { id: true, name: true, nextFollowupDate: true },
      });

      await tx.auditLog.create({
        data: {
          userId: user.id,
          action: action === 'clearReminder' ? 'CLEAR_CUSTOMER_REMINDER' : 'RESCHEDULE_CUSTOMER_REMINDER',
          entity: 'Customer',
          entityId: customer.id,
          oldData: { nextFollowupDate: customer.nextFollowupDate },
          newData: { nextFollowupDate: nextDate },
        },
      });

      return updatedCustomer;
    });

    return jsonResponse(
      updated,
      200,
      action === 'clearReminder' ? 'Reminder cleared' : 'Reminder rescheduled'
    );
  } catch (err: any) {
    return errorResponse(err.message || 'Failed to update reminder', 500);
  }
}
