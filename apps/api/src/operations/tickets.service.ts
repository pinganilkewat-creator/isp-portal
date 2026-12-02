import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import type { Prisma, Ticket, TicketMessage } from '@prisma/client';
import {
  TICKET_CATEGORIES,
  TICKET_SLA_HOURS,
  TICKET_STATUS_LABELS,
  type Paginated,
  type TicketCategory,
  type TicketDetail,
  type TicketListItem,
  type TicketPriority,
  type TicketStatus,
  type MyJobs,
  type WorkAction,
  type WorkReport,
  type WorkStatus,
} from '@isp/shared';
import { AuditService } from '../audit/audit.service';
import type { AuthUser } from '../auth/types';
import { nextDocumentNumber } from '../billing/sequence';
import { NotificationsService } from '../notifications/notifications.service';
import { PrismaService } from '../prisma/prisma.service';

type Row = Ticket & { customer: { id: string; fullName: string; code: string; phone?: string | null; address?: string | null } | null; messages?: Pick<TicketMessage, 'createdAt'>[] };
const CUSTOMER_REF = { select: { id: true, fullName: true, code: true, phone: true, address: true } } as const;
const OPEN_STATES: TicketStatus[] = ['OPEN', 'IN_PROGRESS', 'WAITING_CUSTOMER'];

export interface CreateTicketInput {
  customerId?: string | null;
  subject: string;
  category: TicketCategory;
  priority?: TicketPriority;
  body: string;
  source: 'PORTAL' | 'PHONE' | 'WALK_IN' | 'SYSTEM';
  assignedToId?: string | null;
  notifyCustomer?: boolean;
  scheduledFor?: string | null;
  site?: string | null;
}

@Injectable()
export class TicketsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notify: NotificationsService,
    private readonly audit: AuditService,
  ) {}

  private async staffNames(ids: (string | null)[]) {
    const list = [...new Set(ids.filter((x): x is string => Boolean(x)))];
    const rows = list.length ? await this.prisma.staff.findMany({ where: { id: { in: list } }, select: { id: true, name: true } }) : [];
    return new Map(rows.map((r) => [r.id, r.name]));
  }

  private toItem(t: Row, names: Map<string, string>, lastMessageAt: Date | null = null): TicketListItem {
    return {
      id: t.id,
      number: t.number,
      subject: t.subject,
      category: t.category as TicketCategory,
      priority: t.priority,
      status: t.status,
      source: t.source,
      customerId: t.customer?.id ?? null,
      customerName: t.customer?.fullName ?? null,
      customerCode: t.customer?.code ?? null,
      assignedToId: t.assignedToId,
      assignedToName: t.assignedToId ? (names.get(t.assignedToId) ?? null) : null,
      dueAt: t.dueAt?.toISOString() ?? null,
      overdue: Boolean(t.dueAt && t.dueAt < new Date() && OPEN_STATES.includes(t.status)),
      createdAt: t.createdAt.toISOString(),
      updatedAt: t.updatedAt.toISOString(),
      lastMessageAt: lastMessageAt?.toISOString() ?? null,
      resolvedAt: t.resolvedAt?.toISOString() ?? null,
      workStatus: t.workStatus as WorkStatus,
      assignedAt: t.assignedAt?.toISOString() ?? null,
      acceptedAt: t.acceptedAt?.toISOString() ?? null,
      startedAt: t.startedAt?.toISOString() ?? null,
      completedAt: t.completedAt?.toISOString() ?? null,
      scheduledFor: t.scheduledFor?.toISOString() ?? null,
      site: t.site ?? t.customer?.address ?? null,
      customerPhone: t.customer?.phone ?? null,
    };
  }

  /** A short snapshot of the customer's connection, so the technician doesn't have to look it up. */
  private async context(customerId: string): Promise<string | null> {
    const c = await this.prisma.customer.findUnique({ where: { id: customerId }, include: { plan: true, device: true } });
    if (!c) return null;
    const online = await this.prisma.radAcct.findFirst({ where: { username: c.pppoeUsername, acctstoptime: null }, orderBy: { acctstarttime: 'desc' } });
    const lines = [
      `Plan: ${c.plan?.name ?? 'none'} · status ${c.status.toLowerCase()}${c.expiresAt ? ` · expires ${c.expiresAt.toISOString().slice(0, 10)}` : ''}`,
      online ? `Online since ${online.acctstarttime?.toISOString().replace('T', ' ').slice(0, 16)} UTC, IP ${online.framedipaddress}` : 'Not online now',
      c.device ? `ONT ${c.device.productClass} ${c.device.serialNumber}: Rx ${c.device.rxPowerDbm ?? 'unknown'} dBm, last contact ${c.device.lastInformAt?.toISOString().replace('T', ' ').slice(0, 16) ?? 'never'} UTC` : 'No ONT linked',
    ];
    return lines.join('\n');
  }

  async create(actor: AuthUser | { kind: 'customer'; id: string; label: string }, input: CreateTicketInput, ip: string | null): Promise<TicketDetail> {
    if (!(input.category in TICKET_CATEGORIES)) throw new BadRequestException('Choose a category');
    const priority = input.priority ?? (input.category === 'NO_INTERNET' ? 'HIGH' : 'NORMAL');
    const dueAt = new Date(Date.now() + TICKET_SLA_HOURS[priority] * 3_600_000);
    const isStaff = actor.kind === 'staff';
    const customer = input.customerId ? await this.prisma.customer.findUnique({ where: { id: input.customerId } }) : null;
    if (input.customerId && !customer) throw new NotFoundException('Customer not found');
    if (isStaff && input.assignedToId) {
      const s = await this.prisma.staff.findUnique({ where: { id: input.assignedToId } });
      if (!s || !s.isActive) throw new BadRequestException('Choose an active staff member');
    }
    const context = customer ? await this.context(customer.id) : null;
    const t = await this.prisma.$transaction(async (tx) => {
      const ticket = await tx.ticket.create({
        data: {
          number: await nextDocumentNumber(tx, 'TKT'),
          customerId: customer?.id ?? null,
          subject: input.subject.trim(),
          category: input.category,
          priority,
          source: input.source,
          assignedToId: isStaff ? (input.assignedToId ?? null) : null,
          workStatus: isStaff && input.assignedToId ? 'ASSIGNED' : 'OPEN',
          assignedAt: isStaff && input.assignedToId ? new Date() : null,
          scheduledFor: input.scheduledFor ? new Date(input.scheduledFor) : null,
          site: input.site?.trim() || null,
          createdKind: actor.kind,
          createdById: actor.id,
          dueAt,
        },
      });
      await tx.ticketMessage.create({ data: { ticketId: ticket.id, authorKind: actor.kind, authorId: actor.id, authorName: isStaff ? (await this.staffNames([actor.id])).get(actor.id) ?? null : customer?.fullName ?? null, body: input.body.trim() } });
      if (context) await tx.ticketMessage.create({ data: { ticketId: ticket.id, authorKind: 'system', body: context, internal: true } });
      await tx.ticketWorkLog.create({ data: { ticketId: ticket.id, staffId: isStaff ? actor.id : null, action: 'CREATED', remark: isStaff ? null : 'From the customer portal' } });
      if (isStaff && input.assignedToId) await tx.ticketWorkLog.create({ data: { ticketId: ticket.id, staffId: actor.id, action: 'ASSIGNED', remark: `To ${(await this.staffNames([input.assignedToId])).get(input.assignedToId) ?? 'staff'}` } });
      return ticket;
    });
    await this.audit.log({ actor, action: 'ticket.create', entityType: 'ticket', entityId: t.id, meta: { number: t.number, category: t.category, source: t.source }, ip });
    if (customer && (input.source === 'PORTAL' || input.notifyCustomer)) {
      void this.notify.toCustomer('TICKET_CREATED', customer.id, { ticket: t.number }, { dedupeKey: `TKT-NEW:${t.id}` });
    }
    if (isStaff && input.assignedToId) void this.tellTeam(t.id, 'ASSIGNED');
    return this.detail(t.id, isStaff ? 'staff' : 'customer', isStaff ? undefined : actor.id);
  }

  async list(actor: AuthUser, q: { view?: string; q?: string; category?: string; assignedToId?: string; customerId?: string; sort?: string; page: number; pageSize: number }): Promise<Paginated<TicketListItem>> {
    const term = q.q?.trim();
    const views: Record<string, Prisma.TicketWhereInput> = {
      open: { status: { in: OPEN_STATES } },
      mine: { status: { in: OPEN_STATES }, assignedToId: actor.id },
      unassigned: { status: { in: OPEN_STATES }, assignedToId: null },
      overdue: { status: { in: OPEN_STATES }, dueAt: { lt: new Date() } },
      resolved: { status: { in: ['RESOLVED', 'CLOSED'] } },
      waiting: { workStatus: 'ASSIGNED' },
      working: { workStatus: { in: ['ACCEPTED', 'ONGOING'] } },
      notTaken: { workStatus: 'OPEN', status: { in: OPEN_STATES } },
      completed: { workStatus: 'COMPLETED' },
      all: {},
    };
    const where: Prisma.TicketWhereInput = {
      ...(views[q.view ?? 'open'] ?? views.open),
      ...(q.category ? { category: q.category } : {}),
      ...(q.assignedToId ? { assignedToId: q.assignedToId } : {}),
      ...(q.customerId ? { customerId: q.customerId } : {}),
      ...(term ? { OR: [{ number: { contains: term } }, { subject: { contains: term } }, { customer: { fullName: { contains: term } } }, { customer: { code: { contains: term } } }] } : {}),
    };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.ticket.findMany({
        where,
        include: { customer: CUSTOMER_REF, messages: { orderBy: { createdAt: 'desc' }, take: 1, select: { createdAt: true } } },
        orderBy: q.sort === 'newest' ? [{ createdAt: 'desc' }] : [{ priority: 'desc' }, { dueAt: 'asc' }],
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize,
      }),
      this.prisma.ticket.count({ where }),
    ]);
    const names = await this.staffNames(rows.map((r) => r.assignedToId));
    const items = rows.map((r) => this.toItem(r, names, r.messages[0]?.createdAt ?? null));
    if (q.customerId && rows.length) {
      // A customer's history: show what they first reported on each ticket.
      const first = await this.prisma.ticketMessage.findMany({
        where: { ticketId: { in: rows.map((r) => r.id) }, internal: false, authorKind: { not: 'system' } },
        orderBy: { createdAt: 'asc' },
        distinct: ['ticketId'],
        select: { ticketId: true, body: true },
      });
      const byTicket = new Map(first.map((m) => [m.ticketId, m.body.length > 240 ? `${m.body.slice(0, 239)}…` : m.body]));
      for (const it of items) it.firstMessage = byTicket.get(it.id) ?? null;
    }
    return { items, total, page: q.page, pageSize: q.pageSize };
  }

  /** Customers never see internal notes or system snapshots. */
  async detail(id: string, viewer: 'staff' | 'customer', customerId?: string): Promise<TicketDetail> {
    const t = await this.prisma.ticket.findUnique({ where: { id }, include: { customer: CUSTOMER_REF, messages: { orderBy: { createdAt: 'asc' } }, workLog: { orderBy: { at: 'asc' } } } });
    if (!t) throw new NotFoundException('Ticket not found');
    if (viewer === 'customer' && t.customerId !== customerId) throw new NotFoundException('Ticket not found');
    const names = await this.staffNames([t.assignedToId, ...t.workLog.map((w) => w.staffId)]);
    const messages = t.messages.filter((m) => viewer === 'staff' || !m.internal);
    return {
      ...this.toItem(t, names, t.messages.at(-1)?.createdAt ?? null),
      resolvedAt: t.resolvedAt?.toISOString() ?? null,
      messages: messages.map((m) => ({ id: m.id, authorKind: m.authorKind as 'staff' | 'customer' | 'system', authorName: m.authorName, body: m.body, internal: m.internal, createdAt: m.createdAt.toISOString() })),
      workLog: viewer === 'staff' ? t.workLog.map((w) => ({ id: w.id, action: w.action as WorkAction, staffName: w.staffId ? (names.get(w.staffId) ?? null) : null, remark: w.remark, at: w.at.toISOString() })) : [],
    };
  }

  // ───────────────────────── Jobs: accept, start, complete ─────────────────────────

  /** A job step: updates the ticket, writes the work log and a line in the ticket thread. */
  private async step(actor: AuthUser, t: Ticket, action: WorkAction, data: Prisma.TicketUncheckedUpdateInput, remark: string | null, ip: string | null) {
    const who = (await this.staffNames([actor.id])).get(actor.id) ?? actor.label;
    const LABEL: Record<WorkAction, string> = { CREATED: 'Created', ASSIGNED: 'Assigned', ACCEPTED: 'Accepted', DECLINED: 'Declined', STARTED: 'Started work', COMPLETED: 'Completed', REOPENED: 'Reopened', NOTE: 'Work update' };
    await this.prisma.$transaction([
      this.prisma.ticket.update({ where: { id: t.id }, data }),
      this.prisma.ticketWorkLog.create({ data: { ticketId: t.id, staffId: actor.id, action, remark } }),
      this.prisma.ticketMessage.create({ data: { ticketId: t.id, authorKind: 'system', body: `${LABEL[action]} by ${who}${remark ? `: ${remark}` : ''}`, internal: true } }),
    ]);
    await this.audit.log({ actor, action: `job.${action.toLowerCase()}`, entityType: 'ticket', entityId: t.id, meta: { number: t.number, remark: remark?.slice(0, 200) ?? null }, ip });
  }

  private async load(id: string) {
    const t = await this.prisma.ticket.findUnique({ where: { id } });
    if (!t) throw new NotFoundException('Ticket not found');
    return t;
  }

  private isBoss(actor: AuthUser) {
    return actor.permissions?.includes('jobs.assign') ?? false;
  }

  /** The person it was given to accepts it; an untaken job can be taken by anyone (only one person wins). */
  async accept(actor: AuthUser, id: string, remark: string | null, ip: string | null) {
    const t = await this.load(id);
    if (t.workStatus === 'ASSIGNED' && t.assignedToId !== actor.id) throw new ForbiddenException('This job was given to someone else');
    if (t.workStatus !== 'OPEN' && t.workStatus !== 'ASSIGNED') throw new BadRequestException('This job has already been accepted');
    const now = new Date();
    // One atomic update: if two people press Accept together, only the first matches.
    const claimed = await this.prisma.ticket.updateMany({
      where: t.workStatus === 'OPEN' ? { id, workStatus: 'OPEN' } : { id, workStatus: 'ASSIGNED', assignedToId: actor.id },
      data: { workStatus: 'ACCEPTED', assignedToId: actor.id, acceptedAt: now, ...(t.workStatus === 'OPEN' ? { assignedAt: now } : {}), ...(t.status === 'OPEN' ? { status: 'IN_PROGRESS' } : {}) },
    });
    if (!claimed.count) throw new BadRequestException('Someone else just took this job');
    await this.step(actor, t, 'ACCEPTED', { updatedAt: now }, remark, ip);
    void this.tellTeam(id, 'ACCEPTED');
    return this.detail(id, 'staff');
  }

  async decline(actor: AuthUser, id: string, remark: string | null, ip: string | null) {
    const t = await this.load(id);
    if (t.workStatus !== 'ASSIGNED' || t.assignedToId !== actor.id) throw new BadRequestException('Only the person it was given to can decline it, before accepting');
    if (!remark?.trim()) throw new BadRequestException('Say why you can’t take it');
    await this.step(actor, t, 'DECLINED', { workStatus: 'OPEN', assignedToId: null, assignedAt: null }, remark.trim(), ip);
    void this.tellTeam(id, 'DECLINED');
    return this.detail(id, 'staff');
  }

  async start(actor: AuthUser, id: string, remark: string | null, ip: string | null) {
    const t = await this.load(id);
    if (t.workStatus !== 'ACCEPTED') throw new BadRequestException(t.workStatus === 'ONGOING' ? 'Work has already started' : 'Accept the job first');
    if (t.assignedToId !== actor.id && !this.isBoss(actor)) throw new ForbiddenException('This job is someone else’s');
    await this.step(actor, t, 'STARTED', { workStatus: 'ONGOING', startedAt: new Date(), status: 'IN_PROGRESS' }, remark, ip);
    return this.detail(id, 'staff');
  }

  async complete(actor: AuthUser, id: string, remark: string | null, ip: string | null) {
    const t = await this.load(id);
    if (t.workStatus !== 'ACCEPTED' && t.workStatus !== 'ONGOING') throw new BadRequestException(t.workStatus === 'COMPLETED' ? 'Already completed' : 'Accept the job first');
    if (t.assignedToId !== actor.id && !this.isBoss(actor)) throw new ForbiddenException('This job is someone else’s');
    if (!remark?.trim() || remark.trim().length < 3) throw new BadRequestException('Write what was done (remarks)');
    const now = new Date();
    await this.step(actor, t, 'COMPLETED', { workStatus: 'COMPLETED', completedAt: now, startedAt: t.startedAt ?? now, status: 'RESOLVED', resolvedAt: now }, remark.trim(), ip);
    if (t.customerId) void this.notify.toCustomer('TICKET_RESOLVED', t.customerId, { ticket: t.number }, { dedupeKey: `TKT-RES:${t.id}:${now.getTime()}` });
    void this.tellTeam(id, 'COMPLETED');
    return this.detail(id, 'staff');
  }

  /** A progress note on the job (e.g. "waiting for a splitter", "customer not home"). */
  async note(actor: AuthUser, id: string, remark: string | null, ip: string | null) {
    const t = await this.load(id);
    if (!remark?.trim()) throw new BadRequestException('Write the update');
    if (t.assignedToId !== actor.id && !this.isBoss(actor)) throw new ForbiddenException('Only the person doing the job (or a supervisor) can add updates');
    await this.step(actor, t, 'NOTE', { updatedAt: new Date() }, remark.trim(), ip);
    return this.detail(id, 'staff');
  }

  /** Supervisor: puts a completed job back to work (to the same person). */
  async reopen(actor: AuthUser, id: string, remark: string | null, ip: string | null) {
    const t = await this.load(id);
    if (t.workStatus !== 'COMPLETED') throw new BadRequestException('Only completed jobs can be reopened');
    if (!remark?.trim()) throw new BadRequestException('Say why it is reopened');
    await this.step(actor, t, 'REOPENED', { workStatus: t.assignedToId ? 'ASSIGNED' : 'OPEN', assignedAt: t.assignedToId ? new Date() : null, acceptedAt: null, startedAt: null, completedAt: null, status: 'OPEN', resolvedAt: null }, remark.trim(), ip);
    return this.detail(id, 'staff');
  }

  /** Posts job news to the staff Telegram group, if one is set up. */
  private async tellTeam(id: string, what: 'ASSIGNED' | 'ACCEPTED' | 'DECLINED' | 'COMPLETED') {
    const t = await this.prisma.ticket.findUnique({ where: { id }, include: { customer: CUSTOMER_REF } });
    if (!t) return;
    const name = t.assignedToId ? ((await this.staffNames([t.assignedToId])).get(t.assignedToId) ?? 'staff') : 'nobody';
    const line = { ASSIGNED: `New job for ${name}`, ACCEPTED: `${name} accepted`, DECLINED: 'Declined — job is open again', COMPLETED: `${name} completed` }[what];
    const text = `${line}: ${t.number} ${t.subject}${t.customer ? ` · ${t.customer.fullName}${t.customer.phone ? ` ${t.customer.phone}` : ''}` : ''}${t.site ?? t.customer?.address ? ` · ${t.site ?? t.customer?.address}` : ''}`;
    await this.notify.sendTelegramMessage(text, 'JOB').catch(() => undefined);
  }

  async myJobs(actor: AuthUser): Promise<MyJobs> {
    const since = new Date(Date.now() - 30 * 86_400_000);
    const include = { customer: CUSTOMER_REF } as const;
    const [offered, active, pool, done] = await Promise.all([
      this.prisma.ticket.findMany({ where: { workStatus: 'ASSIGNED', assignedToId: actor.id }, include, orderBy: [{ priority: 'desc' }, { createdAt: 'asc' }] }),
      this.prisma.ticket.findMany({ where: { workStatus: { in: ['ACCEPTED', 'ONGOING'] }, assignedToId: actor.id }, include, orderBy: [{ priority: 'desc' }, { acceptedAt: 'asc' }] }),
      this.prisma.ticket.findMany({ where: { workStatus: 'OPEN', status: { in: OPEN_STATES } }, include, orderBy: [{ priority: 'desc' }, { createdAt: 'asc' }], take: 100 }),
      this.prisma.ticket.findMany({ where: { workStatus: 'COMPLETED', assignedToId: actor.id, completedAt: { gte: since } }, include, orderBy: { completedAt: 'desc' }, take: 100 }),
    ]);
    const names = await this.staffNames([actor.id]);
    const map = (rows: Row[]) => rows.map((r) => this.toItem(r, names));
    return { offered: map(offered), active: map(active), pool: map(pool), done: map(done) };
  }

  /** Staff a supervisor can give jobs to, with how many open jobs each has now. */
  async assignableStaff() {
    const [staff, open] = await Promise.all([
      this.prisma.staff.findMany({ where: { isActive: true, role: { not: 'RESELLER' } }, select: { id: true, name: true, role: true }, orderBy: { name: 'asc' } }),
      this.prisma.ticket.groupBy({ by: ['assignedToId'], where: { workStatus: { in: ['ASSIGNED', 'ACCEPTED', 'ONGOING'] }, assignedToId: { not: null } }, _count: true }),
    ]);
    const count = new Map(open.map((o) => [o.assignedToId!, o._count]));
    return staff.map((s) => ({ ...s, openJobs: count.get(s.id) ?? 0 }));
  }

  /** Per-staff job figures between two dates (by when the job was completed or is still open). */
  async workReport(q: { from?: string; to?: string; staffId?: string }): Promise<WorkReport> {
    const to = q.to ? new Date(`${q.to}T23:59:59.999+05:45`) : new Date();
    const from = q.from ? new Date(`${q.from}T00:00:00+05:45`) : new Date(to.getTime() - 30 * 86_400_000);
    const [jobs, logs, open] = await Promise.all([
      this.prisma.ticket.findMany({ where: { workStatus: 'COMPLETED', completedAt: { gte: from, lte: to }, ...(q.staffId ? { assignedToId: q.staffId } : {}) }, include: { customer: CUSTOMER_REF, workLog: { where: { action: 'COMPLETED' }, orderBy: { at: 'desc' }, take: 1 } }, orderBy: { completedAt: 'desc' }, take: 1000 }),
      this.prisma.ticketWorkLog.groupBy({ by: ['staffId', 'action'], where: { at: { gte: from, lte: to }, action: { in: ['ACCEPTED', 'DECLINED'] }, ...(q.staffId ? { staffId: q.staffId } : {}) }, _count: true }),
      this.prisma.ticket.groupBy({ by: ['assignedToId'], where: { workStatus: { in: ['ASSIGNED', 'ACCEPTED', 'ONGOING'] }, assignedToId: q.staffId ? q.staffId : { not: null } }, _count: true }),
    ]);
    const ids = new Set<string>([...jobs.map((j) => j.assignedToId!), ...logs.map((l) => l.staffId!), ...open.map((o) => o.assignedToId!)].filter(Boolean));
    const names = await this.staffNames([...ids]);
    const mins = (a: Date | null, b: Date | null) => (a && b ? (b.getTime() - a.getTime()) / 60_000 : null);
    const avg = (xs: (number | null)[]) => { const v = xs.filter((x): x is number => x !== null); return v.length ? Math.round(v.reduce((s, x) => s + x, 0) / v.length) : null; };
    const staff = [...ids].map((sid) => {
      const mine = jobs.filter((j) => j.assignedToId === sid);
      return {
        staffId: sid,
        name: names.get(sid) ?? 'Staff',
        accepted: logs.find((l) => l.staffId === sid && l.action === 'ACCEPTED')?._count ?? 0,
        declined: logs.find((l) => l.staffId === sid && l.action === 'DECLINED')?._count ?? 0,
        completed: mine.length,
        open: open.find((o) => o.assignedToId === sid)?._count ?? 0,
        avgToAccept: avg(mine.map((j) => mins(j.assignedAt ?? j.createdAt, j.acceptedAt))),
        avgWorking: avg(mine.map((j) => mins(j.startedAt ?? j.acceptedAt, j.completedAt))),
        avgTotal: avg(mine.map((j) => mins(j.createdAt, j.completedAt))),
      };
    }).sort((a, b) => b.completed - a.completed);
    return {
      from: from.toISOString(),
      to: to.toISOString(),
      staff,
      jobs: jobs.map((j) => ({ ...this.toItem(j, names), completedRemark: j.workLog[0]?.remark ?? null })),
    };
  }

  async reply(actor: AuthUser | { kind: 'customer'; id: string; label: string }, id: string, body: string, internal: boolean, ip: string | null) {
    const t = await this.prisma.ticket.findUnique({ where: { id }, include: { customer: true } });
    if (!t) throw new NotFoundException('Ticket not found');
    const isStaff = actor.kind === 'staff';
    if (!isStaff && t.customerId !== actor.id) throw new NotFoundException('Ticket not found');
    if (!isStaff && t.status === 'CLOSED') throw new ForbiddenException('This ticket is closed. Open a new one if you still need help.');
    const name = isStaff ? (await this.staffNames([actor.id])).get(actor.id) ?? null : t.customer?.fullName ?? null;
    const data: Prisma.TicketUpdateInput = {};
    if (isStaff && !internal) {
      if (!t.firstResponseAt) data.firstResponseAt = new Date();
      if (t.status === 'OPEN') data.status = 'IN_PROGRESS';
    }
    // A customer replying to a resolved or waiting ticket puts it back in the queue.
    if (!isStaff && (t.status === 'RESOLVED' || t.status === 'WAITING_CUSTOMER')) {
      data.status = 'OPEN';
      data.resolvedAt = null;
    }
    await this.prisma.$transaction([
      this.prisma.ticketMessage.create({ data: { ticketId: id, authorKind: actor.kind, authorId: actor.id, authorName: name, body: body.trim(), internal: isStaff && internal } }),
      this.prisma.ticket.update({ where: { id }, data: { ...data, updatedAt: new Date() } }),
    ]);
    if (data.status === 'OPEN' && !isStaff && t.status === 'RESOLVED') {
      await this.prisma.ticketMessage.create({ data: { ticketId: id, authorKind: 'system', body: 'Reopened by the customer' } });
    }
    await this.audit.log({ actor, action: internal ? 'ticket.note' : 'ticket.reply', entityType: 'ticket', entityId: id, ip });
    return this.detail(id, isStaff ? 'staff' : 'customer', isStaff ? undefined : actor.id);
  }

  async update(actor: AuthUser, id: string, input: { status?: TicketStatus; priority?: TicketPriority; assignedToId?: string | null; category?: TicketCategory }, ip: string | null) {
    const t = await this.prisma.ticket.findUnique({ where: { id } });
    if (!t) throw new NotFoundException('Ticket not found');
    const notes: string[] = [];
    const data: Prisma.TicketUncheckedUpdateInput = {};
    if (input.status && input.status !== t.status) {
      data.status = input.status;
      notes.push(`Status: ${TICKET_STATUS_LABELS[t.status]} → ${TICKET_STATUS_LABELS[input.status]}`);
      if (input.status === 'RESOLVED') data.resolvedAt = new Date();
      if (input.status === 'CLOSED') data.closedAt = new Date();
      if (OPEN_STATES.includes(input.status)) data.resolvedAt = null;
    }
    if (input.priority && input.priority !== t.priority) {
      data.priority = input.priority;
      data.dueAt = new Date(t.createdAt.getTime() + TICKET_SLA_HOURS[input.priority] * 3_600_000);
      notes.push(`Priority: ${t.priority.toLowerCase()} → ${input.priority.toLowerCase()}`);
    }
    if (input.category && input.category !== t.category) {
      data.category = input.category;
      notes.push(`Category: ${TICKET_CATEGORIES[t.category as TicketCategory]} → ${TICKET_CATEGORIES[input.category]}`);
    }
    let assignedTo: string | null | undefined;
    if (input.assignedToId !== undefined && input.assignedToId !== t.assignedToId) {
      if (!this.isBoss(actor)) throw new ForbiddenException('Only supervisors (Assign jobs permission) can give a job to someone. Use Accept to take an open job yourself.');
      if (t.workStatus === 'COMPLETED') throw new BadRequestException('This job is completed. Reopen it first.');
      if (input.assignedToId) {
        const s = await this.prisma.staff.findUnique({ where: { id: input.assignedToId } });
        if (!s || !s.isActive) throw new BadRequestException('Choose an active staff member');
        notes.push(`Assigned to ${s.name}`);
        assignedTo = s.name;
      } else notes.push('Unassigned');
      data.assignedToId = input.assignedToId;
      // A new person has to accept it again.
      data.workStatus = input.assignedToId ? 'ASSIGNED' : 'OPEN';
      data.assignedAt = input.assignedToId ? new Date() : null;
      data.acceptedAt = null;
      data.startedAt = null;
    }
    if (!notes.length) return this.detail(id, 'staff');
    const who = (await this.staffNames([actor.id])).get(actor.id) ?? actor.label;
    await this.prisma.$transaction([
      this.prisma.ticket.update({ where: { id }, data }),
      this.prisma.ticketMessage.create({ data: { ticketId: id, authorKind: 'system', body: `${notes.join('. ')} (by ${who})`, internal: true } }),
      ...(data.workStatus !== undefined ? [this.prisma.ticketWorkLog.create({ data: { ticketId: id, staffId: actor.id, action: 'ASSIGNED', remark: assignedTo ? `To ${assignedTo}` : 'Taken back: open for anyone' } })] : []),
    ]);
    if (assignedTo) void this.tellTeam(id, 'ASSIGNED');
    await this.audit.log({ actor, action: 'ticket.update', entityType: 'ticket', entityId: id, meta: { changes: notes }, ip });
    if (data.status === 'RESOLVED' && t.customerId) {
      void this.notify.toCustomer('TICKET_RESOLVED', t.customerId, { ticket: t.number }, { dedupeKey: `TKT-RES:${t.id}:${Date.now()}` });
    }
    return this.detail(id, 'staff');
  }

  async customerTickets(customerId: string): Promise<TicketListItem[]> {
    const rows = await this.prisma.ticket.findMany({ where: { customerId }, include: { customer: { select: { id: true, fullName: true, code: true } } }, orderBy: { createdAt: 'desc' }, take: 50 });
    return rows.map((r) => this.toItem(r, new Map()));
  }
}
