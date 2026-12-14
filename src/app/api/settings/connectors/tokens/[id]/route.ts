import { NextRequest } from 'next/server';
import { Prisma } from '@prisma/client';
import prisma from '@/lib/db';
import { authenticateRequest, errorResponse, jsonResponse } from '@/lib/middleware-server';
import { hasPermission } from '@/lib/constants';
import { VALID_SCOPE_KEYS } from '@/lib/ai-connector/scopes';

export const dynamic = 'force-dynamic';

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { user, error } = await authenticateRequest(req);
  if (error) return error;

  if (!hasPermission(user.role, 'settings:read')) {
    return errorResponse('Insufficient permissions.', 403);
  }

  const { id } = await context.params;
  try {
    const body = await req.json();
    const existing = await prisma.aiConnectorToken.findUnique({ where: { id } });
    if (!existing) {
      return errorResponse('Connector token not found', 404);
    }

    const data: Record<string, any> = {};
    if (typeof body.isActive === 'boolean') {
      data.isActive = body.isActive;
      data.revokedAt = body.isActive ? null : new Date();
    }
    if (body.allowedScopes === null) {
      data.allowedScopes = Prisma.JsonNull;
    } else if (Array.isArray(body.allowedScopes)) {
      data.allowedScopes = body.allowedScopes.filter(
        (s: unknown): s is string => typeof s === 'string' && VALID_SCOPE_KEYS.has(s)
      );
    }

    const updated = await prisma.aiConnectorToken.update({
      where: { id },
      data,
      select: {
        id: true,
        name: true,
        platform: true,
        tokenType: true,
        tokenPrefix: true,
        allowedScopes: true,
        isActive: true,
        revokedAt: true,
      },
    });

    await prisma.auditLog.create({
      data: {
        userId: user.id,
        action: 'UPDATE_AI_CONNECTOR_TOKEN',
        entity: 'AiConnectorToken',
        entityId: id,
        oldData: { isActive: existing.isActive, allowedScopes: existing.allowedScopes },
        newData: { isActive: updated.isActive, allowedScopes: updated.allowedScopes },
      },
    });

    return jsonResponse(updated, 200, 'Connector updated');
  } catch (err: any) {
    return errorResponse(err?.message || 'Failed to update connector', 400);
  }
}

export async function DELETE(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { user, error } = await authenticateRequest(req);
  if (error) return error;

  if (!hasPermission(user.role, 'settings:read')) {
    return errorResponse('Insufficient permissions.', 403);
  }

  const { id } = await context.params;
  const existing = await prisma.aiConnectorToken.findUnique({ where: { id } });
  if (!existing) {
    return errorResponse('Connector token not found', 404);
  }

  await prisma.$transaction(async (tx) => {
    await tx.aiConnectorToken.update({
      where: { id },
      data: {
        isActive: false,
        revokedAt: new Date(),
        refreshTokenHash: null,
      },
    });

    await tx.auditLog.create({
      data: {
        userId: user.id,
        action: 'REVOKE_AI_CONNECTOR_TOKEN',
        entity: 'AiConnectorToken',
        entityId: id,
        oldData: { name: existing.name, platform: existing.platform, isActive: existing.isActive },
        newData: { isActive: false },
      },
    });
  });

  return jsonResponse({ id, revoked: true }, 200, 'Connector revoked');
}
