/**
 * Customer equipment: what each customer holds (router/ONT serial, drop wire metres), replacing a damaged
 * router with a remark, closing items (collected, faulty, lost, charged, wire left/removed), the recovery
 * list of expired or terminated customers who still hold equipment, and pickup jobs for technicians.
 */
import { BadRequestException, Body, Controller, ForbiddenException, Get, HttpCode, Injectable, Logger, NotFoundException, OnModuleInit, Param, Post, Query, Req } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsIn, IsInt, IsNumber, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import type { Request } from 'express';
import { normalizeOntSerial, type EquipmentDto, type EquipmentKind, type EquipmentStatus, type RecoveryReport, type RecoveryRow } from '@isp/shared';
import { AuditService } from '../audit/audit.service';
import { CurrentUser, RequirePermissions } from '../auth/decorators';
import type { AuthUser } from '../auth/types';
import { BillingService } from '../billing/billing.service';
import { PrismaService } from '../prisma/prisma.service';
import { closeEquipmentBySerial, customerLine, itemLine, kindFor, openEquipment } from './equipment-records';
import { InventoryService } from './inventory.service';
import { TicketsService } from './tickets.service';
import { TelegramHub, type Digest } from '../telegram/telegram.module';

const DAY = 86_400_000;
const DEVICE_KINDS: EquipmentKind[] = ['ONT', 'ROUTER', 'OTHER'];
type Row = Prisma.CustomerEquipmentGetPayload<{ include: { events: true } }>;

@Injectable()
export class EquipmentService implements OnModuleInit {
  private readonly log = new Logger('Equipment');

  constructor(
    private readonly prisma: PrismaService,
    private readonly inventory: InventoryService,
    private readonly billing: BillingService,
    private readonly tickets: TicketsService,
    private readonly audit: AuditService,
    private readonly hub: TelegramHub,
  ) {
    hub.registerDigest('equipment_recovery', () => this.digest());
  }

  /** Staff member's name for alerts (sign-in label as a fallback). */
  private async me(actor: AuthUser) {
    return (await this.staffNames([actor.id])).get(actor.id) ?? actor.label;
  }

  /** Posts to the Telegram group set for "Router / equipment recovery" (if one is set). Never blocks the action. */
  private tg(text: string) {
    void this.hub.event('equipment_recovery', text).catch(() => undefined);
  }

  private async digest(): Promise<Digest> {
    const r = await this.recovery({ days: 0 });
    const rows: (string | number | null)[][] = [
      ...r.awaiting.map((a) => ['In staff hands', a.item.serial ? `${a.item.itemName ?? a.item.kind} SN ${a.item.serial}` : (a.item.itemName ?? a.item.kind), `${a.customer.name} (${a.customer.username})`, a.pickedUpBy, a.pickedUpAt?.slice(0, 10) ?? null]),
      ...r.rows.flatMap((row) => row.items.map((i) => ['To collect', i.kind === 'DROP_WIRE' ? `${i.itemName ?? 'Drop wire'} ${i.quantity} m` : `${i.itemName ?? i.kind}${i.serial ? ` SN ${i.serial}` : ''}`, `${row.customer.name} (${row.customer.username})`, row.openJob ? `${row.openJob.number}${row.openJob.assignedTo ? ` · ${row.openJob.assignedTo}` : ''}` : 'no job', row.customer.status])),
    ];
    return {
      title: '📦 Router / equipment recovery',
      lines: [
        `To collect: <b>${r.summary.customers}</b> customers · <b>${r.summary.devices}</b> routers/ONTs · <b>${r.summary.wireMetres}</b> m wire`,
        `Picked up, not yet received in office: <b>${r.summary.awaitingReceipt}</b>`,
        `This month: <b>${r.summary.recoveredThisMonth}</b> back in office · <b>${r.summary.lostOrChargedThisMonth}</b> lost / charged`,
      ],
      headers: ['State', 'Item', 'Customer', 'Job / picked up by', 'Status / date'],
      rows,
      empty: 'Nothing out with expired or terminated customers, and nothing waiting at the office.',
      file: 'equipment-recovery',
    };
  }

  /** Once: records for equipment already given out before this feature existed. */
  async onModuleInit() {
    try {
      const serials = await this.prisma.inventorySerial.findMany({ where: { status: 'ASSIGNED', customerId: { not: null } }, include: { item: true } });
      let n = 0;
      for (const s of serials) {
        if (await this.prisma.customerEquipment.findFirst({ where: { serial: s.serial, customerId: s.customerId! } })) continue;
        await this.prisma.$transaction((tx) => openEquipment(tx, { customerId: s.customerId!, kind: kindFor(s.item.category, s.item.unit), itemId: s.itemId, itemName: s.item.name, serial: s.serial, remark: 'Recorded from stock (given out earlier)' }));
        n++;
      }
      const wires = await this.prisma.stockMovement.groupBy({ by: ['customerId', 'itemId'], where: { reason: 'ISSUE', customerId: { not: null }, serial: null, item: { category: 'CABLE' } }, _sum: { change: true } });
      for (const w of wires) {
        if (await this.prisma.customerEquipment.findFirst({ where: { customerId: w.customerId!, itemId: w.itemId, kind: 'DROP_WIRE' } })) continue;
        const item = await this.prisma.inventoryItem.findUnique({ where: { id: w.itemId } });
        await this.prisma.$transaction((tx) => openEquipment(tx, { customerId: w.customerId!, kind: 'DROP_WIRE', itemId: w.itemId, itemName: item?.name ?? 'Drop wire', quantity: Math.abs(Number(w._sum.change ?? 0)), remark: 'Recorded from stock (given out earlier)' }));
        n++;
      }
      if (n) this.log.log(`Recorded ${n} pieces of equipment given out before equipment records existed`);
    } catch (e) {
      this.log.warn(`equipment backfill skipped: ${(e as Error).message}`);
    }
  }

  private async staffNames(ids: (string | null)[]) {
    const list = [...new Set(ids.filter((x): x is string => Boolean(x)))];
    return new Map((await this.prisma.staff.findMany({ where: { id: { in: list } }, select: { id: true, name: true } })).map((s) => [s.id, s.name]));
  }

  private async dtos(rows: Row[]): Promise<EquipmentDto[]> {
    const names = await this.staffNames(rows.flatMap((r) => [r.issuedById, r.closedById, ...r.events.map((e) => e.staffId)]));
    const items = new Map((await this.prisma.inventoryItem.findMany({ where: { id: { in: rows.map((r) => r.itemId).filter((x): x is string => Boolean(x)) } }, select: { id: true, unitCost: true } })).map((i) => [i.id, i.unitCost]));
    return rows.map((r) => {
      const cost = r.itemId ? items.get(r.itemId) : null;
      return {
        id: r.id,
        customerId: r.customerId,
        kind: r.kind as EquipmentKind,
        itemName: r.itemName,
        serial: r.serial,
        quantity: Number(r.quantity),
        status: r.status as EquipmentStatus,
        outsideStock: r.outsideStock,
        issuedAt: r.issuedAt.toISOString(),
        issuedBy: r.issuedById ? (names.get(r.issuedById) ?? null) : null,
        closedAt: r.closedAt?.toISOString() ?? null,
        closedBy: r.closedById ? (names.get(r.closedById) ?? null) : null,
        remark: r.remark,
        replacedById: r.replacedById,
        invoiceId: r.invoiceId,
        ticketId: r.ticketId,
        valueNpr: cost ? Math.round(Number(cost) * Number(r.quantity) * 100) / 100 : null,
        events: r.events
          .sort((a, b) => b.at.getTime() - a.at.getTime())
          .map((e) => ({ id: e.id, action: e.action as EquipmentDto['events'][number]['action'], remark: e.remark, staff: e.staffId ? (names.get(e.staffId) ?? null) : null, at: e.at.toISOString(), lat: e.lat, lng: e.lng })),
      };
    });
  }

  async forCustomer(customerId: string) {
    const rows = await this.prisma.customerEquipment.findMany({ where: { customerId }, include: { events: true }, orderBy: [{ issuedAt: 'desc' }] });
    return this.dtos(rows);
  }

  private async one(id: string) {
    const r = await this.prisma.customerEquipment.findUnique({ where: { id }, include: { events: true } });
    if (!r) throw new NotFoundException('Equipment record not found');
    return r;
  }

  /** Links the ONT in ONT devices (GenieACS) to the customer when we know its serial. */
  private async linkAcs(serial: string, customerId: string, unlinkSerial?: string | null) {
    const hex = normalizeOntSerial(serial);
    const devs = await this.prisma.device.findMany({ where: { missingSince: null }, select: { id: true, serialNumber: true, customerId: true } });
    const match = (s: string, x: string) => s.toUpperCase() === x.toUpperCase() || (normalizeOntSerial(x) !== null && normalizeOntSerial(x) === normalizeOntSerial(s));
    if (unlinkSerial) {
      const old = devs.find((d) => d.customerId === customerId && match(unlinkSerial, d.serialNumber));
      if (old) await this.prisma.device.update({ where: { id: old.id }, data: { customerId: null } });
    }
    const dev = devs.find((d) => match(serial, d.serialNumber) || (hex !== null && normalizeOntSerial(d.serialNumber) === hex));
    if (!dev || (dev.customerId && dev.customerId !== customerId)) return false;
    const other = devs.find((d) => d.customerId === customerId && d.id !== dev.id);
    if (other) await this.prisma.device.update({ where: { id: other.id }, data: { customerId: null } });
    await this.prisma.device.update({ where: { id: dev.id }, data: { customerId } });
    return true;
  }

  /** Gives a router/ONT (by serial) and/or drop wire (metres) to a customer. */
  async issue(actor: AuthUser, customerId: string, d: IssueDto, ip: string | null) {
    const c = await this.prisma.customer.findUnique({ where: { id: customerId }, select: { id: true, code: true } });
    if (!c) throw new NotFoundException('Customer not found');
    const serial = d.serial?.trim().toUpperCase().replace(/\s+/g, '');
    const metres = d.dropWireMetres ?? 0;
    if (!serial && !metres) throw new BadRequestException('Enter a router/ONT serial number or drop wire metres');
    const remark = d.remark?.trim() || null;
    const created: string[] = [];
    if (serial) {
      if (!/^[A-Z0-9:-]{4,64}$/.test(serial)) throw new BadRequestException('That does not look like a serial number');
      const hex = normalizeOntSerial(serial);
      const stock = await this.prisma.inventorySerial.findFirst({ where: { OR: [{ serial }, ...(hex ? [{ serial: hex }] : [])] }, include: { item: true } });
      if (stock) {
        if (stock.status !== 'IN_STOCK') throw new BadRequestException(`Serial ${stock.serial} is ${stock.status.toLowerCase().replace('_', ' ')} in stock records`);
        await this.inventory.issue(actor, { itemId: stock.itemId, serial: stock.serial, customerId, note: remark }, ip);
        const eq = await this.prisma.customerEquipment.findFirst({ where: { customerId, serial: stock.serial, status: 'WITH_CUSTOMER' }, orderBy: { issuedAt: 'desc' } });
        if (eq) created.push(eq.id);
      } else {
        const dup = await this.prisma.customerEquipment.findFirst({ where: { serial, status: 'WITH_CUSTOMER' } });
        if (dup) throw new BadRequestException(`Serial ${serial} is already recorded with another customer`);
        const kind: EquipmentKind = d.kind ?? (hex ? 'ONT' : 'ROUTER');
        const eq = await this.prisma.$transaction((tx) => openEquipment(tx, { customerId, kind, itemName: d.itemName?.trim() || (kind === 'ONT' ? 'ONT' : 'Router'), serial, staffId: actor.id, remark, outsideStock: true }));
        created.push(eq.id);
      }
      await this.linkAcs(serial, customerId).catch(() => false);
    }
    if (metres > 0) {
      const cable = d.cableItemId ? await this.prisma.inventoryItem.findUnique({ where: { id: d.cableItemId } }) : await this.prisma.inventoryItem.findFirst({ where: { category: 'CABLE', trackSerials: false }, orderBy: { quantity: 'desc' } });
      if (cable && Number(cable.quantity) >= metres) {
        await this.inventory.issue(actor, { itemId: cable.id, quantity: metres, customerId, note: remark }, ip);
        const eq = await this.prisma.customerEquipment.findFirst({ where: { customerId, itemId: cable.id, kind: 'DROP_WIRE' }, orderBy: { createdAt: 'desc' } });
        if (eq) created.push(eq.id);
      } else {
        // No cable stock tracked (or not enough): still record the metres on the customer
        const eq = await this.prisma.$transaction((tx) => openEquipment(tx, { customerId, kind: 'DROP_WIRE', itemId: cable?.id ?? null, itemName: cable?.name ?? 'Drop wire', quantity: metres, staffId: actor.id, remark, outsideStock: true }));
        created.push(eq.id);
      }
    }
    await this.audit.log({ actor, action: 'equipment.issue', entityType: 'customer', entityId: customerId, meta: { code: c.code, serial: serial ?? null, metres: metres || null }, ip });
    return this.forCustomer(customerId);
  }

  /** A damaged router/ONT swapped for another while the customer stays active. */
  async replace(actor: AuthUser, id: string, d: ReplaceDto, ip: string | null) {
    const old = await this.one(id);
    if (old.status !== 'WITH_CUSTOMER') throw new BadRequestException('Only equipment the customer has now can be replaced');
    if (!DEVICE_KINDS.includes(old.kind as EquipmentKind)) throw new BadRequestException('Drop wire is not replaced this way: add the new length instead');
    const remark = d.remark.trim();
    if (remark.length < 3) throw new BadRequestException('Write what happened (for example: power surge, LAN port dead)');
    // The old unit is now with the staff member (picked up, to be received in the office), or left with the customer
    const taken = d.oldCondition !== 'LEFT';
    await this.prisma.$transaction(async (tx) => {
      await tx.customerEquipment.update({ where: { id }, data: taken ? { status: 'PICKED_UP', remark } : { status: 'REPLACED', closedAt: new Date(), closedById: actor.id, remark } });
      await tx.customerEquipmentEvent.create({ data: { equipmentId: id, customerId: old.customerId, action: 'REPLACED', remark, staffId: actor.id } });
      if (taken) await tx.customerEquipmentEvent.create({ data: { equipmentId: id, customerId: old.customerId, action: 'PICKED_UP', remark: `Old unit taken back (${d.oldCondition === 'FAULTY' ? 'faulty' : 'working'}), to hand in at the office`, staffId: actor.id } });
    });
    const list = await this.issue(actor, old.customerId, { serial: d.newSerial, kind: old.kind as EquipmentKind, itemName: d.itemName ?? undefined, remark: `Replacement for ${old.serial ?? 'old unit'}: ${remark}` }, ip);
    const fresh = list.find((e) => e.status === 'WITH_CUSTOMER' && e.serial && e.id !== id && e.events.some((ev) => ev.remark?.startsWith('Replacement for')));
    if (fresh) await this.prisma.customerEquipment.update({ where: { id }, data: { replacedById: fresh.id } });
    if (old.serial) await this.linkAcs(d.newSerial.trim().toUpperCase(), old.customerId, old.serial).catch(() => false);
    this.tg(`🔁 Router replaced by ${await this.me(actor)}\n${await customerLine(this.prisma, old.customerId)}\nOld: ${itemLine(old)} → New: ${d.newSerial.trim().toUpperCase()}\nRemark: ${remark}${taken ? `\nOld unit ${d.oldCondition === 'FAULTY' ? '(faulty)' : '(working)'} picked up by ${await this.me(actor)}, to be received in office.` : '\nOld unit left with the customer.'}`);
    await this.audit.log({ actor, action: 'equipment.replace', entityType: 'customer', entityId: old.customerId, meta: { old: old.serial, new: d.newSerial, oldCondition: d.oldCondition, remark }, ip });
    return this.forCustomer(old.customerId);
  }

  /** Closes an item: collected (good / faulty), lost, charged to the customer, wire left / removed. */
  async close(actor: AuthUser, id: string, d: CloseDto, ip: string | null) {
    const eq = await this.one(id);
    const wire = eq.kind === 'DROP_WIRE';
    // Lost on the way back is still possible after a pickup
    if (!(eq.status === 'WITH_CUSTOMER' || (eq.status === 'PICKED_UP' && (d.status === 'LOST' || d.status === 'CHARGED')))) throw new BadRequestException(`Already ${eq.status.toLowerCase().replace('_', ' ')}`);
    const allowed: EquipmentStatus[] = wire ? ['WIRE_REMOVED', 'WIRE_LEFT', 'CHARGED'] : ['PICKED_UP', 'LOST', 'CHARGED'];
    if (d.status === 'COLLECTED' || d.status === 'FAULTY') throw new BadRequestException('Mark it "picked up"; the office receives it into stock');
    if (!allowed.includes(d.status)) throw new BadRequestException(`For ${wire ? 'drop wire' : 'a device'} choose: ${allowed.join(', ').toLowerCase()}`);
    const remark = d.remark?.trim() || null;
    if ((d.status === 'LOST' || d.status === 'CHARGED' || d.status === 'WIRE_LEFT' || d.status === 'PICKED_UP') && !remark) throw new BadRequestException('Add a remark for this');
    if (d.status === 'PICKED_UP') {
      const cond = d.condition === 'FAULTY' ? 'looks faulty' : d.condition === 'GOOD' ? 'looks working' : 'condition not checked';
      await this.prisma.$transaction([
        this.prisma.customerEquipment.update({ where: { id }, data: { status: 'PICKED_UP', remark } }),
        this.prisma.customerEquipmentEvent.create({ data: { equipmentId: id, customerId: eq.customerId, action: 'PICKED_UP', remark: `${remark} (${cond})`, staffId: actor.id, lat: d.lat ?? null, lng: d.lng ?? null } }),
      ]);
      this.tg(`🚚 Collected by staff: ${await this.me(actor)}\n${itemLine(eq)} (${cond})\nFrom: ${await customerLine(this.prisma, eq.customerId)}\nRemark: ${remark}${d.lat != null && d.lng != null ? `\nGPS: https://maps.google.com/?q=${d.lat},${d.lng}` : ''}\nWaiting to be received in office.`);
      await this.audit.log({ actor, action: 'equipment.picked_up', entityType: 'customer', entityId: eq.customerId, meta: { serial: eq.serial, kind: eq.kind, remark, condition: d.condition ?? null }, ip });
      return this.forCustomer(eq.customerId);
    }
    let invoiceId: string | null = null;
    if (d.status === 'CHARGED') {
      if (!actor.permissions?.includes('billing.write')) throw new ForbiddenException('Charging a customer needs the "Take payments" permission');
      const unit = eq.itemId ? Number((await this.prisma.inventoryItem.findUnique({ where: { id: eq.itemId }, select: { unitCost: true } }))?.unitCost ?? 0) : 0;
      const amount = d.amount ?? Math.round(unit * Number(eq.quantity) * 100) / 100;
      if (!(amount > 0)) throw new BadRequestException('Enter the amount to charge');
      const inv = await this.billing.createManualInvoice(actor, { customerId: eq.customerId, items: [{ description: `Unreturned ${eq.itemName ?? eq.kind.toLowerCase()}${eq.serial ? ` ${eq.serial}` : ''}${wire ? ` (${Number(eq.quantity)} m)` : ''}`.slice(0, 200), quantity: 1, unitPrice: amount }], notes: remark }, ip);
      invoiceId = (inv as { id?: string }).id ?? null;
    }
    const stock = eq.serial && !eq.outsideStock ? await this.prisma.inventorySerial.findUnique({ where: { serial: eq.serial } }) : null;
    {
      await this.prisma.$transaction(async (tx) => {
        if (stock && stock.status === 'ASSIGNED' && (d.status === 'LOST' || d.status === 'CHARGED')) {
          await tx.inventorySerial.update({ where: { id: stock.id }, data: { status: 'RETIRED', note: `${d.status === 'LOST' ? 'Lost' : 'Kept by customer'}: ${remark ?? ''}`.slice(0, 255) } });
          await tx.stockMovement.create({ data: { itemId: stock.itemId, serial: stock.serial, change: new Prisma.Decimal(0), reason: 'LOST', customerId: eq.customerId, note: remark, staffId: actor.id } });
        }
        {
          await tx.customerEquipment.update({ where: { id }, data: { status: d.status, closedAt: new Date(), closedById: actor.id, invoiceId, ...(remark ? { remark } : {}) } });
          await tx.customerEquipmentEvent.create({ data: { equipmentId: id, customerId: eq.customerId, action: d.status, remark: invoiceId ? `${remark ?? ''} (bill created)`.trim() : remark, staffId: actor.id, lat: d.lat ?? null, lng: d.lng ?? null } });
        }
      });
    }
    if (invoiceId) await this.prisma.customerEquipment.update({ where: { id }, data: { invoiceId } });
    const what = { LOST: '❌ Not found / lost', CHARGED: '💰 Charged to customer (kept it)', WIRE_LEFT: '🪢 Drop wire left on pole', WIRE_REMOVED: '🪢 Drop wire removed' }[d.status as 'LOST'] ?? d.status;
    this.tg(`${what}: ${itemLine(eq)}\n${await customerLine(this.prisma, eq.customerId)}\nBy ${await this.me(actor)}${remark ? ` · ${remark}` : ''}${d.status === 'CHARGED' && d.amount ? ` · NPR ${d.amount}` : ''}`);
    await this.audit.log({ actor, action: `equipment.${d.status.toLowerCase()}`, entityType: 'customer', entityId: eq.customerId, meta: { serial: eq.serial, kind: eq.kind, remark, invoiceId }, ip });
    return this.forCustomer(eq.customerId);
  }

  /** The office accepts an item: picked up by staff, or brought in by the customer. Only now does it go back into stock. */
  async receive(actor: AuthUser, id: string, d: ReceiveDto, ip: string | null) {
    const eq = await this.one(id);
    if (eq.kind === 'DROP_WIRE') throw new BadRequestException('Drop wire is closed as removed or left on the pole');
    if (eq.status !== 'PICKED_UP' && eq.status !== 'WITH_CUSTOMER') throw new BadRequestException(`Already ${eq.status.toLowerCase().replace('_', ' ')}`);
    const remark = d.remark?.trim() || null;
    const picked = [...eq.events].filter((e) => e.action === 'PICKED_UP').sort((a, b) => b.at.getTime() - a.at.getTime())[0];
    const by = picked?.staffId ? ((await this.staffNames([picked.staffId])).get(picked.staffId) ?? 'staff') : null;
    const how = eq.status === 'PICKED_UP' ? `handed in by ${by ?? 'staff'}${picked ? ` (picked up ${picked.at.toISOString().slice(0, 10)})` : ''}` : 'brought to the office by the customer';
    const faulty = d.condition === 'FAULTY';
    const stock = eq.serial && !eq.outsideStock ? await this.prisma.inventorySerial.findUnique({ where: { serial: eq.serial } }) : null;
    await this.prisma.customerEquipmentEvent.create({ data: { equipmentId: id, customerId: eq.customerId, action: 'RECEIVED', remark: `${faulty ? 'Faulty' : 'Working'}, ${how}${remark ? `: ${remark}` : ''}`, staffId: actor.id } });
    if (stock && stock.status === 'ASSIGNED') {
      await this.inventory.returnSerial(actor, stock.serial, faulty, `Received in office (${how})${remark ? `: ${remark}` : ''}`.slice(0, 255), ip);
    } else {
      await this.prisma.$transaction([
        this.prisma.customerEquipment.update({ where: { id }, data: { status: faulty ? 'FAULTY' : 'COLLECTED', closedAt: new Date(), closedById: actor.id, ...(remark ? { remark } : {}) } }),
        this.prisma.customerEquipmentEvent.create({ data: { equipmentId: id, customerId: eq.customerId, action: faulty ? 'FAULTY' : 'COLLECTED', remark, staffId: actor.id } }),
      ]);
    }
    await this.prisma.customerEquipment.update({ where: { id }, data: { closedById: actor.id } });
    this.tg(`✅ Received in office by ${await this.me(actor)}\n${itemLine(eq)}: ${faulty ? 'faulty, to faulty stock' : 'working, back in stock'}\nFrom: ${await customerLine(this.prisma, eq.customerId)}\n${eq.status === 'PICKED_UP' ? `Collected by ${by ?? 'staff'}${picked ? ` on ${picked.at.toISOString().slice(0, 10)}` : ''}` : 'Brought in by the customer'}${remark ? `\nRemark: ${remark}` : ''}`);
    await this.audit.log({ actor, action: 'equipment.received', entityType: 'customer', entityId: eq.customerId, meta: { serial: eq.serial, condition: d.condition, pickedUpBy: by, remark }, ip });
    return this.forCustomer(eq.customerId);
  }

  async note(actor: AuthUser, id: string, remark: string) {
    const eq = await this.one(id);
    if (remark.trim().length < 2) throw new BadRequestException('Write the note');
    await this.prisma.customerEquipmentEvent.create({ data: { equipmentId: id, customerId: eq.customerId, action: 'NOTE', remark: remark.trim().slice(0, 500), staffId: actor.id } });
    return this.forCustomer(eq.customerId);
  }

  /** Expired (for more than `days`) or terminated customers who still hold equipment. */
  async recovery(q: { days: number; q?: string }): Promise<RecoveryReport> {
    const cutoff = new Date(Date.now() - q.days * DAY);
    const term = q.q?.trim();
    const customers = await this.prisma.customer.findMany({
      where: {
        AND: [
          { OR: [{ status: 'TERMINATED' }, { status: { in: ['EXPIRED', 'SUSPENDED'] }, expiresAt: { lt: cutoff } }] },
          ...(term ? [{ OR: [{ pppoeUsername: { contains: term } }, { fullName: { contains: term } }, { address: { contains: term } }, { code: { contains: term } }] }] : []),
        ],
      },
      select: { id: true, code: true, fullName: true, pppoeUsername: true, phone: true, address: true, status: true, expiresAt: true, lat: true, lng: true },
    });
    const eq = await this.prisma.customerEquipment.findMany({ where: { customerId: { in: customers.map((c) => c.id) }, status: 'WITH_CUSTOMER' }, include: { events: true } });
    const dtos = await this.dtos(eq);
    const jobs = await this.prisma.ticket.findMany({ where: { customerId: { in: customers.map((c) => c.id) }, category: 'RECOVERY', status: { in: ['OPEN', 'IN_PROGRESS', 'WAITING_CUSTOMER'] } }, select: { id: true, number: true, customerId: true, assignedToId: true, workStatus: true } });
    const names = await this.staffNames(jobs.map((j) => j.assignedToId));
    const rows: RecoveryRow[] = customers
      .map((c) => {
        const items = dtos.filter((d) => d.customerId === c.id);
        const job = jobs.find((j) => j.customerId === c.id);
        return {
          customer: { id: c.id, code: c.code, name: c.fullName, username: c.pppoeUsername, phone: c.phone, address: c.address, status: c.status, expiresAt: c.expiresAt?.toISOString() ?? null, lat: c.lat, lng: c.lng },
          daysSinceEnd: c.expiresAt ? Math.max(0, Math.floor((Date.now() - c.expiresAt.getTime()) / DAY)) : null,
          items,
          valueNpr: items.reduce((s, i) => s + (i.valueNpr ?? 0), 0),
          openJob: job ? { id: job.id, number: job.number, assignedTo: job.assignedToId ? (names.get(job.assignedToId) ?? null) : null, workStatus: job.workStatus } : null,
        };
      })
      .filter((r) => r.items.length)
      .sort((a, b) => (b.daysSinceEnd ?? 9999) - (a.daysSinceEnd ?? 9999));
    const monthStart = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 1));
    const [recovered, lost] = await Promise.all([
      this.prisma.customerEquipment.count({ where: { status: { in: ['COLLECTED', 'FAULTY', 'WIRE_REMOVED'] }, closedAt: { gte: monthStart } } }),
      this.prisma.customerEquipment.count({ where: { status: { in: ['LOST', 'CHARGED', 'WIRE_LEFT'] }, closedAt: { gte: monthStart } } }),
    ]);
    const all = rows.flatMap((r) => r.items);
    const pickedRows = await this.prisma.customerEquipment.findMany({ where: { status: 'PICKED_UP' }, include: { events: true }, orderBy: { updatedAt: 'asc' } });
    const pickedDtos = await this.dtos(pickedRows);
    const pc = new Map((await this.prisma.customer.findMany({ where: { id: { in: pickedRows.map((p) => p.customerId) } }, select: { id: true, code: true, fullName: true, pppoeUsername: true } })).map((c) => [c.id, c]));
    const awaiting = pickedDtos.map((item) => {
      const ev = item.events.find((e) => e.action === 'PICKED_UP');
      const c = pc.get(item.customerId);
      return { item, customer: { id: item.customerId, code: c?.code ?? '', name: c?.fullName ?? '', username: c?.pppoeUsername ?? '' }, pickedUpBy: ev?.staff ?? null, pickedUpAt: ev?.at ?? null, remark: ev?.remark ?? null };
    });
    return {
      awaiting,
      days: q.days,
      summary: {
        customers: rows.length,
        devices: all.filter((i) => i.kind !== 'DROP_WIRE').length,
        wireMetres: all.filter((i) => i.kind === 'DROP_WIRE').reduce((s, i) => s + i.quantity, 0),
        valueNpr: Math.round(rows.reduce((s, r) => s + r.valueNpr, 0)),
        recoveredThisMonth: recovered,
        lostOrChargedThisMonth: lost,
        awaitingReceipt: awaiting.length,
      },
      rows,
    };
  }

  /** One pickup job (ticket, category RECOVERY) per customer, listing what to collect. */
  async pickups(actor: AuthUser, d: PickupDto, ip: string | null) {
    const out: { customerId: string; ticket: string | null; error: string | null }[] = [];
    for (const customerId of [...new Set(d.customerIds)]) {
      try {
        const open = await this.prisma.ticket.findFirst({ where: { customerId, category: 'RECOVERY', status: { in: ['OPEN', 'IN_PROGRESS', 'WAITING_CUSTOMER'] } } });
        if (open) throw new BadRequestException(`Already has pickup job ${open.number}`);
        const items = await this.prisma.customerEquipment.findMany({ where: { customerId, status: 'WITH_CUSTOMER' } });
        if (!items.length) throw new BadRequestException('Nothing to collect');
        const c = await this.prisma.customer.findUniqueOrThrow({ where: { id: customerId }, select: { address: true } });
        const lines = items.map((i) => `- ${i.itemName ?? i.kind}${i.serial ? ` ${i.serial}` : ''}${i.kind === 'DROP_WIRE' ? ` (${Number(i.quantity)} m drop wire)` : ''}`);
        const t = await this.tickets.create(actor, {
          customerId,
          subject: `Collect equipment: ${items.map((i) => (i.kind === 'DROP_WIRE' ? `${Number(i.quantity)} m wire` : (i.serial ?? i.kind))).join(', ')}`.slice(0, 160),
          category: 'RECOVERY',
          priority: 'NORMAL',
          body: `Please collect our equipment:\n${lines.join('\n')}${d.note ? `\n\n${d.note}` : ''}\n\nMark each item in the job (picked up / not found / wire removed / left on pole), then hand the routers in at the office so they are received back into stock.`,
          source: 'SYSTEM',
          assignedToId: d.assignedToId ?? null,
          scheduledFor: d.scheduledFor ?? null,
          site: c.address,
          notifyCustomer: false,
        }, ip);
        await this.prisma.$transaction([
          this.prisma.customerEquipment.updateMany({ where: { id: { in: items.map((i) => i.id) } }, data: { ticketId: t.id } }),
          ...items.map((i) => this.prisma.customerEquipmentEvent.create({ data: { equipmentId: i.id, customerId, action: 'PICKUP', remark: `Job ${t.number}`, staffId: actor.id } })),
        ]);
        const who = d.assignedToId ? (await this.staffNames([d.assignedToId])).get(d.assignedToId) : null;
        this.tg(`📦 Router to be collected — job ${t.number}${who ? ` for ${who}` : ' (not assigned yet)'}${d.scheduledFor ? ` on ${d.scheduledFor.slice(0, 10)}` : ''}\n${await customerLine(this.prisma, customerId)}\n${items.map((i) => `• ${itemLine(i)}`).join('\n')}`);
        out.push({ customerId, ticket: t.number, error: null });
      } catch (e) {
        out.push({ customerId, ticket: null, error: (e as Error).message });
      }
    }
    return { created: out.filter((o) => o.ticket).length, results: out };
  }

  /** Items on a pickup job (for the field app). */
  async forTicket(ticketId: string) {
    const t = await this.prisma.ticket.findUnique({ where: { id: ticketId }, select: { customerId: true } });
    if (!t?.customerId) return [];
    const rows = await this.prisma.customerEquipment.findMany({ where: { customerId: t.customerId, OR: [{ status: { in: ['WITH_CUSTOMER', 'PICKED_UP'] } }, { ticketId }] }, include: { events: true }, orderBy: { issuedAt: 'desc' } });
    return this.dtos(rows);
  }
}

// ───────────────────────── Controller ─────────────────────────

class IssueDto {
  @IsOptional() @IsString() @MaxLength(64) serial?: string;
  @IsOptional() @IsIn(['ONT', 'ROUTER', 'OTHER']) kind?: EquipmentKind;
  @IsOptional() @IsString() @MaxLength(120) itemName?: string;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(0) @Max(5000) dropWireMetres?: number;
  @IsOptional() @IsString() cableItemId?: string;
  @IsOptional() @IsString() @MaxLength(500) remark?: string;
}
class ReplaceDto {
  @IsString() @MaxLength(64) newSerial: string;
  @IsIn(['FAULTY', 'GOOD', 'LEFT']) oldCondition: 'FAULTY' | 'GOOD' | 'LEFT';
  @IsString() @MaxLength(500) remark: string;
  @IsOptional() @IsString() @MaxLength(120) itemName?: string;
}
class ReceiveDto {
  @IsIn(['GOOD', 'FAULTY']) condition: 'GOOD' | 'FAULTY';
  @IsOptional() @IsString() @MaxLength(500) remark?: string;
}
class CloseDto {
  @IsIn(['PICKED_UP', 'LOST', 'CHARGED', 'WIRE_LEFT', 'WIRE_REMOVED']) status: EquipmentStatus;
  /** For a pickup: how it looked when the technician took it */
  @IsOptional() @IsIn(['GOOD', 'FAULTY']) condition?: 'GOOD' | 'FAULTY';
  @IsOptional() @IsString() @MaxLength(500) remark?: string;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(0) @Max(1_000_000) amount?: number;
  @IsOptional() @IsNumber() @Min(-90) @Max(90) lat?: number;
  @IsOptional() @IsNumber() @Min(-180) @Max(180) lng?: number;
}
class NoteDto {
  @IsString() @MaxLength(500) remark: string;
}
class RecoveryQuery {
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(3650) days = 30;
  @IsOptional() @IsString() @MaxLength(80) q?: string;
}
class PickupDto {
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(200) @IsString({ each: true }) customerIds: string[];
  @IsOptional() @IsString() assignedToId?: string;
  @IsOptional() @IsString() scheduledFor?: string;
  @IsOptional() @IsString() @MaxLength(500) note?: string;
}
const ip = (r: Request) => r.ip ?? null;

@Controller()
export class EquipmentController {
  constructor(private readonly s: EquipmentService) {}

  @Get('customers/:id/equipment') @RequirePermissions('customers.read') list(@Param('id') id: string) { return this.s.forCustomer(id); }
  @Post('customers/:id/equipment') @RequirePermissions('inventory.write') issue(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() d: IssueDto, @Req() r: Request) { return this.s.issue(u, id, d, ip(r)); }
  @Post('equipment/:id/replace') @HttpCode(200) @RequirePermissions('inventory.write') replace(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() d: ReplaceDto, @Req() r: Request) { return this.s.replace(u, id, d, ip(r)); }
  @Post('equipment/:id/close') @HttpCode(200) @RequirePermissions('inventory.write') close(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() d: CloseDto, @Req() r: Request) { return this.s.close(u, id, d, ip(r)); }
  @Post('equipment/:id/receive') @HttpCode(200) @RequirePermissions('equipment.receive') receive(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() d: ReceiveDto, @Req() r: Request) { return this.s.receive(u, id, d, ip(r)); }
  @Post('equipment/:id/note') @HttpCode(200) @RequirePermissions('customers.read') note(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() d: NoteDto) { return this.s.note(u, id, d.remark); }
  @Get('equipment/recovery') @RequirePermissions('inventory.read') recovery(@Query() q: RecoveryQuery) { return this.s.recovery(q); }
  @Post('equipment/pickups') @RequirePermissions('jobs.assign') pickups(@CurrentUser() u: AuthUser, @Body() d: PickupDto, @Req() r: Request) { return this.s.pickups(u, d, ip(r)); }
  @Get('tickets/:id/equipment') @RequirePermissions('tickets.read') forTicket(@Param('id') id: string) { return this.s.forTicket(id); }
}
