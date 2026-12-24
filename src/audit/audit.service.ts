import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

/**
 * Admin audit log. Records every privileged action taken by an admin so the
 * platform has an immutable trace for compliance (POPIA) and incident response.
 */
@Injectable()
export class AuditService {
  constructor(private prisma: PrismaService) {}

  async log({
    actorId,
    targetId,
    action,
    reason,
    metadata,
    ip,
    userAgent,
  }: {
    actorId: string;
    targetId?: string;
    action: string;
    reason?: string;
    metadata?: Record<string, any>;
    ip?: string;
    userAgent?: string;
  }) {
    return this.prisma.adminAuditLog.create({
      data: {
        actorId,
        targetId,
        action,
        reason: reason || null,
        metadata: metadata || {},
        ip: ip || null,
        userAgent: userAgent || null,
      },
    });
  }

  async list(opts: {
    actorId?: string;
    targetId?: string;
    action?: string;
    take?: number;
    skip?: number;
  }) {
    const where: any = {};
    if (opts.actorId) where.actorId = opts.actorId;
    if (opts.targetId) where.targetId = opts.targetId;
    if (opts.action) where.action = opts.action;

    return this.prisma.adminAuditLog.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: opts.take || 50,
      skip: opts.skip || 0,
      include: {
        actor: { select: { id: true, name: true, email: true, role: true } },
        targetUser: { select: { id: true, name: true, email: true, role: true } },
      },
    });
  }
}
