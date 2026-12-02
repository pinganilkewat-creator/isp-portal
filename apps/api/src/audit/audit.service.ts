import { AUDIT_CATEGORIES } from '@isp/shared';
import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { AuditEntry, Paginated } from '@isp/shared';
import { PrismaService } from '../prisma/prisma.service';
import type { AuthUser } from '../auth/types';

export interface AuditInput {
  actor: AuthUser | { kind: 'system' | 'staff' | 'customer'; id?: string | null; label?: string | null };
  action: string;
  entityType?: string;
  entityId?: string;
  meta?: Record<string, unknown>;
  ip?: string | null;
}

export interface AuditQuery {
  q?: string;
  category?: string;
  page: number;
  pageSize: number;
  action?: string;
  actorId?: string;
  entityType?: string;
}

@Injectable()
export class AuditService {
  private readonly logger = new Logger(AuditService.name);

  private readonly listeners: ((entry: { action: string; actorKind: string; actorLabel: string | null; entityType: string | null; entityId: string | null; meta: unknown; createdAt: Date }) => void)[] = [];

  constructor(private readonly prisma: PrismaService) {}

  /** Called after each entry is written (used to raise webhook events). Listeners must not throw. */
  subscribe(fn: (typeof this.listeners)[number]) {
    this.listeners.push(fn);
  }

  /** Never throws: a failed audit write is logged, not allowed to break the request. */
  async log(input: AuditInput): Promise<void> {
    try {
      const row = await this.prisma.auditLog.create({
        data: {
          actorKind: input.actor.kind,
          actorId: input.actor.id ?? null,
          actorLabel: input.actor.label ?? null,
          action: input.action,
          entityType: input.entityType ?? null,
          entityId: input.entityId ?? null,
          meta: (input.meta ?? undefined) as Prisma.InputJsonValue | undefined,
          ip: input.ip ?? null,
        },
      });
      for (const fn of this.listeners) {
        try {
          fn(row);
        } catch (e) {
          this.logger.warn(`Audit listener failed: ${(e as Error).message}`);
        }
      }
    } catch (e) {
      this.logger.error(`Failed to write audit entry ${input.action}`, e as Error);
    }
  }

  async list(q: AuditQuery): Promise<Paginated<AuditEntry>> {
    const where: Prisma.AuditLogWhereInput = {
      ...(q.action ? { action: { startsWith: q.action } } : {}),
      ...(q.actorId ? { actorId: q.actorId } : {}),
      ...(q.entityType ? { entityType: q.entityType } : {}),
    };
    const cat = AUDIT_CATEGORIES.find((c) => c.key === q.category);
    const and: Prisma.AuditLogWhereInput[] = [];
    if (cat) and.push({ OR: cat.prefixes.map((p) => ({ action: { startsWith: p } })) });
    const term = q.q?.trim();
    if (term) and.push({ OR: [{ actorLabel: { contains: term } }, { action: { contains: term } }, { entityId: { contains: term } }, { ip: { contains: term } }] });
    if (and.length) where.AND = and;
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.auditLog.findMany({
        where,
        orderBy: { id: 'desc' },
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize,
      }),
      this.prisma.auditLog.count({ where }),
    ]);
    return {
      total,
      page: q.page,
      pageSize: q.pageSize,
      items: rows.map((r) => ({
        id: r.id.toString(),
        actorKind: r.actorKind as AuditEntry['actorKind'],
        actorId: r.actorId,
        actorLabel: r.actorLabel,
        action: r.action,
        entityType: r.entityType,
        entityId: r.entityId,
        meta: (r.meta as Record<string, unknown> | null) ?? null,
        ip: r.ip,
        createdAt: r.createdAt.toISOString(),
      })),
    };
  }
}
