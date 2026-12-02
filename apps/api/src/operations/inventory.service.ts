import { closeEquipmentBySerial, kindFor, openEquipment } from './equipment-records';
import { BadRequestException, ForbiddenException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, type InventoryItem } from '@prisma/client';
import type { InventoryCategory, InventoryItemDto, Paginated, SerialDto, StockMovementDto } from '@isp/shared';
import { AuditService } from '../audit/audit.service';
import type { AuthUser } from '../auth/types';
import { fmt, money } from '../billing/money';
import { PrismaService } from '../prisma/prisma.service';

type Tx = Prisma.TransactionClient;

export interface IssueInput {
  itemId: string;
  serial?: string | null;
  quantity?: number;
  customerId?: string | null;
  installationId?: string | null;
  note?: string | null;
}

/**
 * Stock of ONTs, routers, cable and fittings. Serial-tracked items are counted from their serials;
 * everything else from a quantity. Every change is recorded as a stock movement.
 */
@Injectable()
export class InventoryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  private async toDto(i: InventoryItem): Promise<InventoryItemDto> {
    const counts = i.trackSerials ? await this.prisma.inventorySerial.groupBy({ by: ['status'], where: { itemId: i.id }, _count: { _all: true } }) : [];
    const n = (s: string) => counts.find((c) => c.status === s)?._count._all ?? 0;
    const inStock = i.trackSerials ? money(n('IN_STOCK')) : i.quantity;
    return {
      id: i.id,
      sku: i.sku,
      name: i.name,
      category: i.category as InventoryCategory,
      unit: i.unit,
      trackSerials: i.trackSerials,
      inStock: i.trackSerials ? String(n('IN_STOCK')) : fmt(i.quantity),
      assigned: n('ASSIGNED'),
      faulty: n('FAULTY'),
      reorderLevel: fmt(i.reorderLevel),
      lowStock: i.reorderLevel.greaterThan(0) && inStock.lessThanOrEqualTo(i.reorderLevel),
      unitCost: i.unitCost ? fmt(i.unitCost) : null,
    };
  }

  async items(): Promise<InventoryItemDto[]> {
    const rows = await this.prisma.inventoryItem.findMany({ orderBy: [{ category: 'asc' }, { name: 'asc' }] });
    return Promise.all(rows.map((r) => this.toDto(r)));
  }

  async createItem(actor: AuthUser, input: { sku: string; name: string; category: InventoryCategory; unit: string; trackSerials: boolean; reorderLevel?: number; unitCost?: number | null }, ip: string | null) {
    try {
      const i = await this.prisma.inventoryItem.create({
        data: { sku: input.sku.trim().toUpperCase(), name: input.name.trim(), category: input.category, unit: input.trackSerials ? 'pcs' : input.unit, trackSerials: input.trackSerials, reorderLevel: money(input.reorderLevel ?? 0), unitCost: input.unitCost === null || input.unitCost === undefined ? null : money(input.unitCost) },
      });
      await this.audit.log({ actor, action: 'inventory.item_create', entityType: 'inventory_item', entityId: i.id, meta: { sku: i.sku }, ip });
      return this.toDto(i);
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new ConflictException('An item with that SKU exists');
      throw e;
    }
  }

  async updateItem(actor: AuthUser, id: string, input: { name?: string; reorderLevel?: number; unitCost?: number | null }, ip: string | null) {
    const i = await this.prisma.inventoryItem.update({
      where: { id },
      data: { name: input.name?.trim(), reorderLevel: input.reorderLevel === undefined ? undefined : money(input.reorderLevel), unitCost: input.unitCost === undefined ? undefined : input.unitCost === null ? null : money(input.unitCost) },
    }).catch(() => {
      throw new NotFoundException('Item not found');
    });
    await this.audit.log({ actor, action: 'inventory.item_update', entityType: 'inventory_item', entityId: id, ip });
    return this.toDto(i);
  }

  private async item(tx: Tx, id: string) {
    await tx.$queryRaw`SELECT id FROM inventory_items WHERE id = ${id} FOR UPDATE`;
    const i = await tx.inventoryItem.findUnique({ where: { id } });
    if (!i) throw new NotFoundException('Item not found');
    return i;
  }

  /** Stock received from a supplier: a quantity, or a list of serial numbers. */
  async receive(actor: AuthUser, input: { itemId: string; quantity?: number; serials?: string[]; note?: string | null }, ip: string | null) {
    const result = await this.prisma.$transaction(async (tx) => {
      const i = await this.item(tx, input.itemId);
      if (i.trackSerials) {
        const serials = [...new Set((input.serials ?? []).map((s) => s.trim()).filter(Boolean))];
        if (!serials.length) throw new BadRequestException('Enter at least one serial number');
        const existing = await tx.inventorySerial.findMany({ where: { serial: { in: serials } }, select: { serial: true } });
        if (existing.length) throw new ConflictException(`Already in stock records: ${existing.map((e) => e.serial).slice(0, 5).join(', ')}`);
        await tx.inventorySerial.createMany({ data: serials.map((serial) => ({ itemId: i.id, serial })) });
        await tx.stockMovement.createMany({ data: serials.map((serial) => ({ itemId: i.id, serial, change: money(1), reason: 'PURCHASE', note: input.note ?? null, staffId: actor.id })) });
        return { received: serials.length };
      }
      const qty = money(input.quantity ?? 0);
      if (qty.lessThanOrEqualTo(0)) throw new BadRequestException('Enter a quantity above zero');
      await tx.inventoryItem.update({ where: { id: i.id }, data: { quantity: i.quantity.plus(qty) } });
      await tx.stockMovement.create({ data: { itemId: i.id, change: qty, reason: 'PURCHASE', note: input.note ?? null, staffId: actor.id } });
      return { received: qty.toNumber() };
    });
    await this.audit.log({ actor, action: 'inventory.receive', entityType: 'inventory_item', entityId: input.itemId, meta: result, ip });
    return result;
  }

  /** Hands stock to a customer or an installation job. */
  async issue(actor: AuthUser, input: IssueInput, ip: string | null, txIn?: Tx) {
    if (!input.customerId && !input.installationId) throw new BadRequestException('Issue stock to a customer or an installation');
    const run = async (tx: Tx) => {
      const i = await this.item(tx, input.itemId);
      if (i.trackSerials) {
        const serial = input.serial?.trim();
        if (!serial) throw new BadRequestException(`${i.name} is tracked by serial number; enter one`);
        const s = await tx.inventorySerial.findUnique({ where: { serial } });
        if (!s || s.itemId !== i.id) throw new NotFoundException(`Serial ${serial} isn't a ${i.name} in stock records`);
        if (s.status !== 'IN_STOCK') throw new ConflictException(`Serial ${serial} is ${s.status.toLowerCase().replace('_', ' ')}`);
        await tx.inventorySerial.update({ where: { id: s.id }, data: { status: 'ASSIGNED', customerId: input.customerId ?? null, installationId: input.installationId ?? null, assignedAt: new Date() } });
        await tx.stockMovement.create({ data: { itemId: i.id, serial, change: money(-1), reason: 'ISSUE', customerId: input.customerId ?? null, installationId: input.installationId ?? null, note: input.note ?? null, staffId: actor.id } });
        if (input.customerId) await openEquipment(tx, { customerId: input.customerId, kind: kindFor(i.category, i.unit), itemId: i.id, itemName: i.name, serial, staffId: actor.id, remark: input.note ?? null });
        return { item: i.name, serial, quantity: '1' };
      }
      const qty = money(input.quantity ?? 0);
      if (qty.lessThanOrEqualTo(0)) throw new BadRequestException('Enter a quantity above zero');
      if (i.quantity.lessThan(qty)) throw new ConflictException(`Only ${fmt(i.quantity)} ${i.unit} of ${i.name} in stock`);
      await tx.inventoryItem.update({ where: { id: i.id }, data: { quantity: i.quantity.minus(qty) } });
      await tx.stockMovement.create({ data: { itemId: i.id, change: qty.negated(), reason: 'ISSUE', customerId: input.customerId ?? null, installationId: input.installationId ?? null, note: input.note ?? null, staffId: actor.id } });
      // Drop wire and other things worth getting back are recorded on the customer (connectors and clips are not)
      const kind = kindFor(i.category, i.unit);
      if (input.customerId && (kind === 'DROP_WIRE' || kind === 'ONT' || kind === 'ROUTER')) await openEquipment(tx, { customerId: input.customerId, kind, itemId: i.id, itemName: i.name, quantity: Number(qty), staffId: actor.id, remark: input.note ?? null });
      return { item: i.name, serial: null, quantity: fmt(qty) };
    };
    const r = txIn ? await run(txIn) : await this.prisma.$transaction(run);
    await this.audit.log({ actor, action: 'inventory.issue', entityType: 'inventory_item', entityId: input.itemId, meta: { ...r, customerId: input.customerId, installationId: input.installationId }, ip });
    return r;
  }

  /** A serial coming back: into stock, or marked faulty. */
  /** Customer-held serials are returned by someone allowed to accept equipment in the office. */
  async assertCanReturn(actor: AuthUser, serial: string) {
    const open = await this.prisma.customerEquipment.findFirst({ where: { serial: serial.trim(), status: { in: ['WITH_CUSTOMER', 'PICKED_UP'] } } });
    if (open && !actor.permissions?.includes('equipment.receive')) throw new ForbiddenException('This unit is on a customer\'s record: only staff who can accept returned equipment (admin / super admin) can take it back into stock');
  }

  async returnSerial(actor: AuthUser, serial: string, faulty: boolean, note: string | null, ip: string | null, where?: { lat?: number | null; lng?: number | null }) {
    const r = await this.prisma.$transaction(async (tx) => {
      const s = await tx.inventorySerial.findUnique({ where: { serial: serial.trim() } });
      if (!s) throw new NotFoundException('Serial not found');
      if (s.status === 'IN_STOCK' && !faulty) throw new ConflictException('This serial is already in stock');
      await tx.inventorySerial.update({ where: { id: s.id }, data: { status: faulty ? 'FAULTY' : 'IN_STOCK', customerId: null, installationId: null, assignedAt: null, note } });
      await tx.stockMovement.create({ data: { itemId: s.itemId, serial: s.serial, change: money(faulty && s.status === 'IN_STOCK' ? -1 : faulty ? 0 : 1), reason: faulty ? 'FAULTY' : 'RETURN', customerId: s.customerId, note, staffId: actor.id } });
      await closeEquipmentBySerial(tx, s.serial, faulty ? 'FAULTY' : 'COLLECTED', { staffId: actor.id, remark: note, lat: where?.lat, lng: where?.lng });
      return { serial: s.serial, status: faulty ? 'FAULTY' : 'IN_STOCK', previousCustomerId: s.customerId };
    });
    await this.audit.log({ actor, action: faulty ? 'inventory.faulty' : 'inventory.return', entityType: 'inventory_serial', entityId: r.serial, meta: r, ip });
    return r;
  }

  async adjust(actor: AuthUser, itemId: string, change: number, note: string, ip: string | null) {
    const r = await this.prisma.$transaction(async (tx) => {
      const i = await this.item(tx, itemId);
      if (i.trackSerials) throw new BadRequestException('Serial-tracked stock is adjusted by receiving, returning or marking serials');
      const next = i.quantity.plus(change);
      if (next.isNegative()) throw new BadRequestException(`Only ${fmt(i.quantity)} ${i.unit} in stock`);
      await tx.inventoryItem.update({ where: { id: i.id }, data: { quantity: next } });
      await tx.stockMovement.create({ data: { itemId: i.id, change: money(change), reason: 'ADJUST', note, staffId: actor.id } });
      return { quantity: fmt(next) };
    });
    await this.audit.log({ actor, action: 'inventory.adjust', entityType: 'inventory_item', entityId: itemId, meta: { change, note }, ip });
    return r;
  }

  async serials(q: { itemId?: string; status?: string; q?: string; customerId?: string; page: number; pageSize: number }): Promise<Paginated<SerialDto>> {
    const where: Prisma.InventorySerialWhereInput = {
      ...(q.itemId ? { itemId: q.itemId } : {}),
      ...(q.status ? { status: q.status as SerialDto['status'] } : {}),
      ...(q.customerId ? { customerId: q.customerId } : {}),
      ...(q.q?.trim() ? { serial: { contains: q.q.trim() } } : {}),
    };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.inventorySerial.findMany({ where, orderBy: { updatedAt: 'desc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
      this.prisma.inventorySerial.count({ where }),
    ]);
    const customers = new Map((await this.prisma.customer.findMany({ where: { id: { in: rows.map((r) => r.customerId).filter((x): x is string => Boolean(x)) } }, select: { id: true, fullName: true } })).map((c) => [c.id, c.fullName]));
    const devices = new Map((await this.prisma.device.findMany({ where: { serialNumber: { in: rows.map((r) => r.serial) } }, select: { id: true, serialNumber: true } })).map((d) => [d.serialNumber, d.id]));
    return {
      items: rows.map((s) => ({
        id: s.id,
        serial: s.serial,
        status: s.status,
        customerId: s.customerId,
        customerName: s.customerId ? (customers.get(s.customerId) ?? null) : null,
        installationId: s.installationId,
        assignedAt: s.assignedAt?.toISOString() ?? null,
        note: s.note,
        deviceId: devices.get(s.serial) ?? null,
      })),
      total,
      page: q.page,
      pageSize: q.pageSize,
    };
  }

  async movements(q: { itemId?: string; customerId?: string; installationId?: string; page: number; pageSize: number }): Promise<Paginated<StockMovementDto>> {
    const where: Prisma.StockMovementWhereInput = { ...(q.itemId ? { itemId: q.itemId } : {}), ...(q.customerId ? { customerId: q.customerId } : {}), ...(q.installationId ? { installationId: q.installationId } : {}) };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.stockMovement.findMany({ where, include: { item: { select: { name: true } } }, orderBy: { createdAt: 'desc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
      this.prisma.stockMovement.count({ where }),
    ]);
    const ids = (k: 'customerId' | 'staffId') => rows.map((r) => r[k]).filter((x): x is string => Boolean(x));
    const customers = new Map((await this.prisma.customer.findMany({ where: { id: { in: ids('customerId') } }, select: { id: true, fullName: true } })).map((c) => [c.id, c.fullName]));
    const staff = new Map((await this.prisma.staff.findMany({ where: { id: { in: ids('staffId') } }, select: { id: true, name: true } })).map((c) => [c.id, c.name]));
    return {
      items: rows.map((m) => ({
        id: m.id,
        itemName: m.item.name,
        serial: m.serial,
        change: fmt(m.change),
        reason: m.reason,
        customerName: m.customerId ? (customers.get(m.customerId) ?? null) : null,
        note: m.note,
        staffName: m.staffId ? (staff.get(m.staffId) ?? null) : null,
        createdAt: m.createdAt.toISOString(),
      })),
      total,
      page: q.page,
      pageSize: q.pageSize,
    };
  }
}
