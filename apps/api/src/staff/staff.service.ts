import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import bcrypt from 'bcryptjs';
import { AuditService } from '../audit/audit.service';
import { toStaffProfile } from '../auth/auth.service';
import { TokenService } from '../auth/token.service';
import type { AuthUser } from '../auth/types';
import { PrismaService } from '../prisma/prisma.service';
import type { CreateStaffDto, UpdateStaffDto } from './staff.dto';

@Injectable()
export class StaffService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tokens: TokenService,
    private readonly audit: AuditService,
  ) {}

  async list() {
    const rows = await this.prisma.staff.findMany({ include: { customRole: true }, orderBy: { createdAt: 'asc' } });
    return rows.map((s) => ({ ...toStaffProfile(s), isActive: s.isActive, createdAt: s.createdAt.toISOString() }));
  }

  /** Reseller logins must point at an active reseller; other roles must not. */
  private async resellerFor(role: string, resellerId: string | null | undefined): Promise<string | null> {
    if (role !== 'RESELLER') return null;
    if (!resellerId) throw new BadRequestException('Choose which reseller this login belongs to');
    const r = await this.prisma.reseller.findUnique({ where: { id: resellerId } });
    if (!r) throw new BadRequestException('That reseller no longer exists');
    return r.id;
  }

  private async customRoleFor(id: string | null | undefined): Promise<string | null> {
    if (!id) return null;
    if (!(await this.prisma.customRole.findUnique({ where: { id } }))) throw new BadRequestException('That role no longer exists');
    return id;
  }

  /** Recent sign-ins and failed second steps for one staff member. */
  async signIns(id: string) {
    const rows = await this.prisma.auditLog.findMany({
      where: { actorId: id, action: { in: ['auth.login', 'auth.2fa_failed'] } },
      orderBy: { createdAt: 'desc' },
      take: 30,
    });
    return rows.map((r) => ({ at: r.createdAt.toISOString(), action: r.action, ip: r.ip }));
  }

  private async branchFor(branchId: string | null | undefined): Promise<string | null> {
    if (!branchId) return null;
    const b = await this.prisma.branch.findUnique({ where: { id: branchId } });
    if (!b) throw new BadRequestException('That branch no longer exists');
    return b.id;
  }

  async create(actor: AuthUser, dto: CreateStaffDto, ip: string | null) {
    const resellerId = await this.resellerFor(dto.role, dto.resellerId);
    const branchId = await this.branchFor(dto.branchId);
    const customRoleId = await this.customRoleFor(dto.customRoleId);
    try {
      const staff = await this.prisma.staff.create({ include: { customRole: true }, 
        data: {
          email: dto.email.trim().toLowerCase(),
          name: dto.name.trim(),
          role: dto.role,
          resellerId,
          branchId,
          customRoleId,
          passwordHash: await bcrypt.hash(dto.password, 12),
        },
      });
      await this.audit.log({
        actor,
        action: 'staff.create',
        entityType: 'staff',
        entityId: staff.id,
        meta: { email: staff.email, role: staff.role },
        ip,
      });
      return toStaffProfile(staff);
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        throw new ConflictException('A staff member with that email already exists');
      }
      throw e;
    }
  }

  async update(actor: AuthUser, id: string, dto: UpdateStaffDto, ip: string | null) {
    const existing = await this.prisma.staff.findUnique({ include: { customRole: true }, where: { id } });
    if (!existing) throw new NotFoundException('Staff member not found');

    const demoting = dto.role !== undefined && dto.role !== 'SUPER_ADMIN' && existing.role === 'SUPER_ADMIN';
    const deactivating = dto.isActive === false && existing.isActive;
    if (id === actor.id && (demoting || deactivating)) {
      throw new BadRequestException("You can't remove your own super admin access");
    }
    if ((demoting || deactivating) && existing.role === 'SUPER_ADMIN') {
      const others = await this.prisma.staff.count({ where: { role: 'SUPER_ADMIN', isActive: true, id: { not: id } } });
      if (others === 0) throw new BadRequestException('At least one active super admin is required');
    }

    const role = dto.role ?? existing.role;
    const resellerId = await this.resellerFor(role, dto.resellerId !== undefined ? dto.resellerId : existing.resellerId);
    const { branchId: rawBranch, customRoleId: rawRole, ...rest } = dto;
    const fields = Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined));
    const staff = await this.prisma.staff.update({ include: { customRole: true }, 
      where: { id },
      data: {
        ...fields,
        resellerId,
        ...(rawBranch !== undefined ? { branchId: await this.branchFor(rawBranch) } : {}),
        ...(rawRole !== undefined ? { customRoleId: await this.customRoleFor(rawRole) } : {}),
      },
    });
    if (role !== existing.role || resellerId !== existing.resellerId) await this.tokens.revokeAll('staff', id);
    if (deactivating) await this.tokens.revokeAll('staff', id);

    const changes: Record<string, { from: unknown; to: unknown }> = {};
    for (const key of ['name', 'role', 'isActive'] as const) {
      if (dto[key] !== undefined && dto[key] !== existing[key]) changes[key] = { from: existing[key], to: dto[key] };
    }
    await this.audit.log({ actor, action: 'staff.update', entityType: 'staff', entityId: id, meta: changes, ip });
    return { ...toStaffProfile(staff), isActive: staff.isActive };
  }

  async resetPassword(actor: AuthUser, id: string, password: string, ip: string | null) {
    const existing = await this.prisma.staff.findUnique({ include: { customRole: true }, where: { id } });
    if (!existing) throw new NotFoundException('Staff member not found');
    await this.prisma.staff.update({ include: { customRole: true }, where: { id }, data: { passwordHash: await bcrypt.hash(password, 12) } });
    await this.tokens.revokeAll('staff', id);
    await this.audit.log({ actor, action: 'staff.reset_password', entityType: 'staff', entityId: id, ip });
  }

  /** For a staff member who lost their phone. They must set up 2FA again. */
  async resetTwoFactor(actor: AuthUser, id: string, ip: string | null) {
    const existing = await this.prisma.staff.findUnique({ include: { customRole: true }, where: { id } });
    if (!existing) throw new NotFoundException('Staff member not found');
    await this.prisma.staff.update({ include: { customRole: true }, where: { id }, data: { totpEnabled: false, totpSecretEnc: null } });
    await this.tokens.revokeAll('staff', id);
    await this.audit.log({ actor, action: 'staff.reset_2fa', entityType: 'staff', entityId: id, ip });
  }
}
