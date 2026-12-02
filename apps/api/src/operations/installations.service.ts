import { kindFor, openEquipment } from './equipment-records';
import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import type { Installation, Prisma } from '@prisma/client';
import { INSTALL_STATUS_LABELS, INSTALL_STEPS, normalizeNepalMobile, type InstallationDto, type InstallStatus, type Paginated } from '@isp/shared';
import { AuditService } from '../audit/audit.service';
import type { AuthUser } from '../auth/types';
import { fmt } from '../billing/money';
import { nextDocumentNumber } from '../billing/sequence';
import { PrismaService } from '../prisma/prisma.service';
import { InventoryService, type IssueInput } from './inventory.service';

export interface InstallInput {
  name: string;
  phone: string;
  address: string;
  location?: string | null;
  planId?: string | null;
  notes?: string | null;
  assignedToId?: string | null;
  scheduledAt?: string | null;
}

/**
 * New-connection jobs: requested → surveyed → scheduled → installed → activated.
 * Activation links the job to the customer account created for it.
 */
@Injectable()
export class InstallationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly inventory: InventoryService,
    private readonly audit: AuditService,
  ) {}

  private async toDto(i: Installation): Promise<InstallationDto> {
    const [plan, staff, moves] = await Promise.all([
      i.planId ? this.prisma.plan.findUnique({ where: { id: i.planId }, select: { name: true } }) : null,
      i.assignedToId ? this.prisma.staff.findUnique({ where: { id: i.assignedToId }, select: { name: true } }) : null,
      this.prisma.stockMovement.findMany({ where: { installationId: i.id, reason: 'ISSUE' }, include: { item: { select: { name: true, unit: true } } } }),
    ]);
    return {
      id: i.id,
      number: i.number,
      name: i.name,
      phone: i.phone,
      address: i.address,
      location: i.location,
      planId: i.planId,
      planName: plan?.name ?? null,
      status: i.status,
      assignedToId: i.assignedToId,
      assignedToName: staff?.name ?? null,
      scheduledAt: i.scheduledAt?.toISOString() ?? null,
      installedAt: i.installedAt?.toISOString() ?? null,
      customerId: i.customerId,
      notes: i.notes,
      cancelReason: i.cancelReason,
      createdAt: i.createdAt.toISOString(),
      materials: moves.map((m) => ({ itemName: m.item.name, serial: m.serial, quantity: fmt(m.change.negated()), unit: m.item.unit })),
    };
  }

  private async find(id: string) {
    const i = await this.prisma.installation.findUnique({ where: { id } });
    if (!i) throw new NotFoundException('Installation not found');
    return i;
  }

  async list(q: { status?: string; q?: string; assignedToId?: string; page: number; pageSize: number }): Promise<Paginated<InstallationDto>> {
    const term = q.q?.trim();
    const where: Prisma.InstallationWhereInput = {
      ...(q.status === 'ACTIVE' ? { status: { in: ['REQUESTED', 'SURVEYED', 'SCHEDULED', 'INSTALLED'] } } : q.status ? { status: q.status as InstallStatus } : {}),
      ...(q.assignedToId ? { assignedToId: q.assignedToId } : {}),
      ...(term ? { OR: [{ name: { contains: term } }, { phone: { contains: term } }, { number: { contains: term } }, { address: { contains: term } }] } : {}),
    };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.installation.findMany({ where, orderBy: [{ scheduledAt: 'asc' }, { createdAt: 'desc' }], skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
      this.prisma.installation.count({ where }),
    ]);
    return { items: await Promise.all(rows.map((r) => this.toDto(r))), total, page: q.page, pageSize: q.pageSize };
  }

  async get(id: string) {
    return this.toDto(await this.find(id));
  }

  async create(actor: AuthUser, input: InstallInput, ip: string | null) {
    const phone = normalizeNepalMobile(input.phone);
    if (!phone) throw new BadRequestException('Enter a mobile number like 98XXXXXXXX');
    const i = await this.prisma.$transaction(async (tx) =>
      tx.installation.create({
        data: {
          number: await nextDocumentNumber(tx, 'NEW'),
          name: input.name.trim(),
          phone,
          address: input.address.trim(),
          location: input.location || null,
          planId: input.planId || null,
          notes: input.notes || null,
          assignedToId: input.assignedToId || null,
          scheduledAt: input.scheduledAt ? new Date(input.scheduledAt) : null,
          status: input.scheduledAt ? 'SCHEDULED' : 'REQUESTED',
          createdById: actor.id,
        },
      }),
    );
    await this.audit.log({ actor, action: 'installation.create', entityType: 'installation', entityId: i.id, meta: { number: i.number }, ip });
    return this.toDto(i);
  }

  async update(actor: AuthUser, id: string, input: Partial<InstallInput> & { status?: InstallStatus; cancelReason?: string | null }, ip: string | null) {
    const i = await this.find(id);
    if (i.status === 'ACTIVATED' || i.status === 'CANCELLED') throw new ConflictException(`This job is ${i.status.toLowerCase()}`);
    const data: Prisma.InstallationUncheckedUpdateInput = {};
    for (const k of ['location', 'notes', 'planId', 'assignedToId'] as const) if (input[k] !== undefined) data[k] = input[k] || null;
    if (input.name !== undefined) data.name = input.name.trim();
    if (input.address !== undefined) data.address = input.address.trim();
    if (input.phone !== undefined) {
      const p = normalizeNepalMobile(input.phone);
      if (!p) throw new BadRequestException('Enter a mobile number like 98XXXXXXXX');
      data.phone = p;
    }
    if (input.scheduledAt !== undefined) data.scheduledAt = input.scheduledAt ? new Date(input.scheduledAt) : null;
    if (input.status && input.status !== i.status) {
      if (input.status === 'ACTIVATED') throw new BadRequestException('Activate by creating the customer account for this job');
      if (input.status === 'CANCELLED') {
        if (!input.cancelReason?.trim()) throw new BadRequestException('Give a reason for cancelling');
        data.cancelReason = input.cancelReason.trim();
      } else if (INSTALL_STEPS.indexOf(input.status) < INSTALL_STEPS.indexOf(i.status)) {
        throw new BadRequestException(`Can't move back from ${INSTALL_STATUS_LABELS[i.status]} to ${INSTALL_STATUS_LABELS[input.status]}`);
      }
      if (input.status === 'SCHEDULED' && !(data.scheduledAt ?? i.scheduledAt)) throw new BadRequestException('Pick a date to schedule the job');
      if (input.status === 'INSTALLED') data.installedAt = new Date();
      data.status = input.status;
    }
    const updated = await this.prisma.installation.update({ where: { id }, data });
    await this.audit.log({ actor, action: 'installation.update', entityType: 'installation', entityId: id, meta: { fields: Object.keys(data) }, ip });
    return this.toDto(updated);
  }

  async issueMaterial(actor: AuthUser, id: string, input: Omit<IssueInput, 'installationId' | 'customerId'>, ip: string | null) {
    const i = await this.find(id);
    if (i.status === 'CANCELLED') throw new ConflictException('This job is cancelled');
    await this.inventory.issue(actor, { ...input, installationId: id, customerId: i.customerId }, ip);
    return this.get(id);
  }

  /** Links the job to its new customer, marks it activated, and moves its serials onto that customer. */
  async activate(actor: AuthUser, id: string, customerId: string, ip: string | null) {
    const i = await this.find(id);
    if (i.status === 'CANCELLED') throw new ConflictException('This job is cancelled');
    if (i.customerId && i.customerId !== customerId) throw new ConflictException('This job is already linked to another customer');
    const c = await this.prisma.customer.findUnique({ where: { id: customerId } });
    if (!c) throw new NotFoundException('Customer not found');
    await this.prisma.$transaction([
      this.prisma.installation.update({ where: { id }, data: { customerId, status: 'ACTIVATED', installedAt: i.installedAt ?? new Date() } }),
      this.prisma.inventorySerial.updateMany({ where: { installationId: id, status: 'ASSIGNED' }, data: { customerId } }),
      this.prisma.stockMovement.updateMany({ where: { installationId: id, customerId: null }, data: { customerId } }),
    ]);
    // What the technician issued to the job now belongs to the customer's equipment record
    await this.prisma.$transaction(async (tx) => {
      const moves = await tx.stockMovement.findMany({ where: { installationId: id, reason: 'ISSUE' }, include: { item: true } });
      for (const m of moves) {
        const kind = kindFor(m.item.category, m.item.unit);
        if (kind === 'OTHER' && !m.serial) continue;
        const exists = await tx.customerEquipment.findFirst({ where: { customerId, itemId: m.itemId, ...(m.serial ? { serial: m.serial } : { kind }) } });
        if (!exists) await openEquipment(tx, { customerId, kind, itemId: m.itemId, itemName: m.item.name, serial: m.serial, quantity: m.serial ? 1 : Math.abs(Number(m.change)), staffId: m.staffId, remark: `New connection ${i.number}` });
      }
    });
    await this.audit.log({ actor, action: 'installation.activate', entityType: 'installation', entityId: id, meta: { customer: c.code }, ip });
    return this.get(id);
  }
}
