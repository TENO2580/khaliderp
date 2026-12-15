import { NextRequest } from 'next/server';
import crypto from 'crypto';
import prisma from '@/lib/db';
import { authenticateRequest, jsonResponse, errorResponse } from '@/lib/middleware-server';
import {
  buildFieldRoutesData,
  CustomerStockHint,
  FieldRouteDefinition,
  findByDestination,
  formatLocationLabel,
  normalizeLocationKey,
  sanitizeRouteStops,
} from '@/lib/field-routes';
import { loadCustomerPredictionsFromDb } from '@/lib/services/StockAlertNotificationService';

export const dynamic = 'force-dynamic';

const ROUTE_SETTING_KEY = 'field_route_definitions';

function parseRouteDefinitions(rawValue: string | null | undefined): FieldRouteDefinition[] {
  if (!rawValue) return [];
  try {
    const parsed = JSON.parse(rawValue);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((r) => r && typeof r.id === 'string' && typeof r.name === 'string')
      .map((r) => ({
        id: r.id,
        name: r.name.trim(),
        stops: Array.isArray(r.stops) ? sanitizeRouteStops(r.stops.map(String)) : [],
        notes: typeof r.notes === 'string' ? r.notes : '',
        updatedAt: typeof r.updatedAt === 'string' ? r.updatedAt : new Date().toISOString(),
      }));
  } catch {
    return [];
  }
}

export async function GET(req: NextRequest) {
  const { error } = await authenticateRequest(req);
  if (error) return error;

  try {
    const { searchParams } = new URL(req.url);
    const destination = (searchParams.get('destination') || '').trim();

    const [setting, customers, predResult] = await Promise.all([
      prisma.setting.findUnique({ where: { key: ROUTE_SETTING_KEY } }),
      prisma.customer.findMany({
        orderBy: { name: 'asc' },
        select: {
          id: true,
          customerId: true,
          name: true,
          ownerName: true,
          phone: true,
          whatsapp: true,
          district: true,
          route: true,
          address: true,
          state: true,
          type: true,
          status: true,
          outstanding: true,
          lastPurchaseDate: true,
          nextFollowupDate: true,
        },
      }),
      loadCustomerPredictionsFromDb().catch(() => ({ predictions: [] as any[], summary: null })),
    ]);

    const stockHints = new Map<string, CustomerStockHint>();
    for (const p of predResult.predictions || []) {
      stockHints.set(p.id, {
        status: p.status,
        daysUntilRunOut: p.daysUntilRunOut,
        recommendedOrderKg: p.recommendedOrderKg,
        whatsappMessage: p.whatsappMessage,
      });
    }

    const routeDefinitions = parseRouteDefinitions(setting?.value);
    const { routes, areas, unassignedCustomers } = buildFieldRoutesData({
      routeDefinitions,
      customers,
      stockHints,
    });

    const destinationResult = destination
      ? findByDestination(destination, routes, areas)
      : null;

    const totalMappedIds = new Set<string>();
    for (const a of areas) {
      for (const s of a.shops) totalMappedIds.add(s.id);
    }

    return jsonResponse(
      {
        routes,
        areas,
        unassignedCustomers,
        destinationResult,
        summary: {
          definedRouteCount: routes.length,
          areaCount: areas.length,
          mappedShopCount: totalMappedIds.size,
          unassignedShopCount: unassignedCustomers.length,
        },
      },
      200,
      'Routes fetched successfully'
    );
  } catch (err: any) {
    return errorResponse(err.message || 'Failed to fetch routes', 500);
  }
}

export async function POST(req: NextRequest) {
  const { user, error } = await authenticateRequest(req);
  if (error) return error;

  try {
    const body = await req.json();
    const name = String(body?.name || '').trim();
    const rawStops = Array.isArray(body?.stops) ? body.stops.map(String) : [];
    const stops = sanitizeRouteStops(rawStops);
    const notes = typeof body?.notes === 'string' ? body.notes.trim() : '';

    if (!name) {
      return errorResponse('Route name is required', 400);
    }
    if (stops.length === 0) {
      return errorResponse('Add at least one location stop to the route', 400);
    }

    const created = await prisma.$transaction(async (tx) => {
      const existingSetting = await tx.setting.findUnique({ where: { key: ROUTE_SETTING_KEY } });
      const current = parseRouteDefinitions(existingSetting?.value);

      const nameKey = normalizeLocationKey(name);
      if (current.some((r) => normalizeLocationKey(r.name) === nameKey)) {
        throw new Error(`DUPLICATE:Route "${name}" already exists`);
      }

      const nextRoute: FieldRouteDefinition = {
        id: `rte_${crypto.randomBytes(6).toString('hex')}`,
        name,
        stops,
        notes,
        updatedAt: new Date().toISOString(),
      };

      const updatedList = [...current, nextRoute];
      await tx.setting.upsert({
        where: { key: ROUTE_SETTING_KEY },
        create: {
          key: ROUTE_SETTING_KEY,
          value: JSON.stringify(updatedList),
          group: 'routes',
          label: 'Field Delivery Routes',
          type: 'json',
        },
        update: {
          value: JSON.stringify(updatedList),
        },
      });

      await tx.auditLog.create({
        data: {
          userId: user.id,
          action: 'CREATE_FIELD_ROUTE',
          entity: 'FieldRoute',
          entityId: nextRoute.id,
          newData: nextRoute as any,
        },
      });

      return nextRoute;
    });

    return jsonResponse(created, 201, 'Delivery route created successfully');
  } catch (err: any) {
    const msg = String(err?.message || '');
    if (msg.startsWith('DUPLICATE:')) {
      return errorResponse(msg.replace('DUPLICATE:', ''), 409);
    }
    return errorResponse(msg || 'Failed to create route', 500);
  }
}

export async function PUT(req: NextRequest) {
  const { user, error } = await authenticateRequest(req);
  if (error) return error;

  try {
    const body = await req.json();
    const id = String(body?.id || '').trim();
    const name = String(body?.name || '').trim();
    const rawStops = Array.isArray(body?.stops) ? body.stops.map(String) : [];
    const stops = sanitizeRouteStops(rawStops);
    const notes = typeof body?.notes === 'string' ? body.notes.trim() : '';

    if (!id) return errorResponse('Route id is required', 400);
    if (!name) return errorResponse('Route name is required', 400);
    if (stops.length === 0) return errorResponse('Add at least one location stop to the route', 400);

    const updated = await prisma.$transaction(async (tx) => {
      const existingSetting = await tx.setting.findUnique({ where: { key: ROUTE_SETTING_KEY } });
      const current = parseRouteDefinitions(existingSetting?.value);
      const targetIndex = current.findIndex((r) => r.id === id);
      if (targetIndex === -1) {
        throw new Error('NOT_FOUND:Delivery route not found');
      }

      const nameKey = normalizeLocationKey(name);
      if (current.some((r) => r.id !== id && normalizeLocationKey(r.name) === nameKey)) {
        throw new Error(`DUPLICATE:Another route named "${name}" already exists`);
      }

      const oldRoute = current[targetIndex];
      const nextRoute: FieldRouteDefinition = {
        ...oldRoute,
        name,
        stops,
        notes,
        updatedAt: new Date().toISOString(),
      };

      const nextList = [...current];
      nextList[targetIndex] = nextRoute;

      await tx.setting.upsert({
        where: { key: ROUTE_SETTING_KEY },
        create: {
          key: ROUTE_SETTING_KEY,
          value: JSON.stringify(nextList),
          group: 'routes',
          label: 'Field Delivery Routes',
          type: 'json',
        },
        update: {
          value: JSON.stringify(nextList),
        },
      });

      await tx.auditLog.create({
        data: {
          userId: user.id,
          action: 'UPDATE_FIELD_ROUTE',
          entity: 'FieldRoute',
          entityId: nextRoute.id,
          oldData: oldRoute as any,
          newData: nextRoute as any,
        },
      });

      return nextRoute;
    });

    return jsonResponse(updated, 200, 'Delivery route updated successfully');
  } catch (err: any) {
    const msg = String(err?.message || '');
    if (msg.startsWith('NOT_FOUND:')) return errorResponse(msg.replace('NOT_FOUND:', ''), 404);
    if (msg.startsWith('DUPLICATE:')) return errorResponse(msg.replace('DUPLICATE:', ''), 409);
    return errorResponse(msg || 'Failed to update route', 500);
  }
}

export async function DELETE(req: NextRequest) {
  const { user, error } = await authenticateRequest(req);
  if (error) return error;

  try {
    const { searchParams } = new URL(req.url);
    let id = searchParams.get('id') || '';
    if (!id) {
      const body = await req.json().catch(() => ({}));
      id = String(body?.id || '').trim();
    }
    if (!id) return errorResponse('Route id is required', 400);

    await prisma.$transaction(async (tx) => {
      const existingSetting = await tx.setting.findUnique({ where: { key: ROUTE_SETTING_KEY } });
      const current = parseRouteDefinitions(existingSetting?.value);
      const removed = current.find((r) => r.id === id);
      if (!removed) {
        throw new Error('NOT_FOUND:Delivery route not found');
      }

      const nextList = current.filter((r) => r.id !== id);
      await tx.setting.upsert({
        where: { key: ROUTE_SETTING_KEY },
        create: {
          key: ROUTE_SETTING_KEY,
          value: JSON.stringify(nextList),
          group: 'routes',
          label: 'Field Delivery Routes',
          type: 'json',
        },
        update: {
          value: JSON.stringify(nextList),
        },
      });

      await tx.auditLog.create({
        data: {
          userId: user.id,
          action: 'DELETE_FIELD_ROUTE',
          entity: 'FieldRoute',
          entityId: id,
          oldData: removed as any,
        },
      });
    });

    return jsonResponse(null, 200, 'Delivery route deleted successfully');
  } catch (err: any) {
    const msg = String(err?.message || '');
    if (msg.startsWith('NOT_FOUND:')) return errorResponse(msg.replace('NOT_FOUND:', ''), 404);
    return errorResponse(msg || 'Failed to delete route', 500);
  }
}

export async function PATCH(req: NextRequest) {
  const { user, error } = await authenticateRequest(req);
  if (error) return error;

  try {
    const body = await req.json();
    const customerId = String(body?.customerId || '').trim();
    const rawLocation = String(body?.location || '').trim();

    if (!customerId) return errorResponse('customerId is required', 400);
    if (!rawLocation) return errorResponse('location is required', 400);

    const formattedLocation = formatLocationLabel(rawLocation);
    const existing = await prisma.customer.findUnique({
      where: { id: customerId },
      select: { id: true, name: true, district: true, route: true },
    });
    if (!existing) return errorResponse('Customer not found', 404);

    const updated = await prisma.$transaction(async (tx) => {
      const customer = await tx.customer.update({
        where: { id: customerId },
        data: {
          district: formattedLocation,
          ...(typeof body?.routeTag === 'string' ? { route: body.routeTag.trim() || null } : {}),
        },
        select: { id: true, customerId: true, name: true, district: true, route: true },
      });

      await tx.auditLog.create({
        data: {
          userId: user.id,
          action: 'ASSIGN_CUSTOMER_LOCATION',
          entity: 'Customer',
          entityId: customerId,
          oldData: { district: existing.district, route: existing.route },
          newData: { district: customer.district, route: customer.route },
        },
      });

      return customer;
    });

    return jsonResponse(updated, 200, `Updated location for ${updated.name} to ${formattedLocation}`);
  } catch (err: any) {
    return errorResponse(err.message || 'Failed to update customer location', 500);
  }
}
