import { BadRequestException, Body, ConflictException, Controller, Delete, Get, HttpCode, Injectable, Module, NotFoundException, Param, Patch, Post, Req } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { ArrayMaxSize, IsArray, IsOptional, IsString, Length } from 'class-validator';
import type { Request } from 'express';
import { PERMISSIONS, ROLE_PERMISSIONS, STAFF_ROLE_LABELS, STAFF_ROLES, type CustomRoleDto, type Permission } from '@isp/shared';
import { AuditService } from '../audit/audit.service';
import { CurrentUser, RequirePermissions } from '../auth/decorators';
import type { AuthUser } from '../auth/types';
import { PrismaService } from '../prisma/prisma.service';

class RoleInput {
  @IsOptional() @IsString() @Length(2, 60) name?: string;
  @IsOptional() @IsArray() @ArrayMaxSize(100) @IsString({ each: true }) permissions?: string[];
}
class CreateRoleInput extends RoleInput {
  @IsString() @Length(2, 60) declare name: string;
}

@Injectable()
export class RolesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /** Built-in roles (read-only presets) and the ISP's own roles. */
  async list(): Promise<{ builtIn: CustomRoleDto[]; custom: CustomRoleDto[] }> {
    const counts = await this.prisma.staff.groupBy({ by: ['role'], where: { customRoleId: null }, _count: { _all: true } });
    const builtIn = STAFF_ROLES.map((r) => ({
      id: r,
      name: STAFF_ROLE_LABELS[r],
      permissions: [...ROLE_PERMISSIONS[r]],
      staffCount: counts.find((c) => c.role === r)?._count._all ?? 0,
      builtIn: true,
      updatedAt: null,
    }));
    const rows = await this.prisma.customRole.findMany({ orderBy: { name: 'asc' }, include: { _count: { select: { staff: true } } } });
    const custom = rows.map((r) => ({ id: r.id, name: r.name, permissions: this.clean(r.permissions as string[]), staffCount: r._count.staff, builtIn: false, updatedAt: r.updatedAt.toISOString() }));
    return { builtIn, custom };
  }

  private clean(perms: unknown): Permission[] {
    if (!Array.isArray(perms)) return [];
    const unknown = perms.filter((p) => !(PERMISSIONS as readonly string[]).includes(p));
    if (unknown.length) throw new BadRequestException(`Unknown permission: ${unknown.join(', ')}`);
    return [...new Set(perms as Permission[])];
  }

  private conflict(e: unknown): never {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new ConflictException('A role with that name already exists');
    throw e;
  }

  async create(actor: AuthUser, input: CreateRoleInput, ip: string | null) {
    const permissions = this.clean(input.permissions ?? []);
    if ((STAFF_ROLES as readonly string[]).some((r) => STAFF_ROLE_LABELS[r as keyof typeof STAFF_ROLE_LABELS].toLowerCase() === input.name.trim().toLowerCase())) {
      throw new ConflictException('That name belongs to a built-in role');
    }
    try {
      const r = await this.prisma.customRole.create({ data: { name: input.name.trim(), permissions } });
      await this.audit.log({ actor, action: 'role.create', entityType: 'role', entityId: r.id, meta: { name: r.name, permissions }, ip });
      return r.id;
    } catch (e) {
      this.conflict(e);
    }
  }

  async update(actor: AuthUser, id: string, input: RoleInput, ip: string | null) {
    const before = await this.prisma.customRole.findUnique({ where: { id } });
    if (!before) throw new NotFoundException('Role not found');
    const permissions = input.permissions !== undefined ? this.clean(input.permissions) : undefined;
    try {
      await this.prisma.customRole.update({ where: { id }, data: { ...(input.name ? { name: input.name.trim() } : {}), ...(permissions ? { permissions } : {}) } });
    } catch (e) {
      this.conflict(e);
    }
    const old = new Set(before.permissions as string[]);
    const added = permissions?.filter((p) => !old.has(p)) ?? [];
    const removed = permissions ? [...old].filter((p) => !permissions.includes(p as Permission)) : [];
    await this.audit.log({ actor, action: 'role.update', entityType: 'role', entityId: id, meta: { name: input.name ?? before.name, renamedFrom: input.name && input.name !== before.name ? before.name : undefined, added, removed }, ip });
  }

  async remove(actor: AuthUser, id: string, ip: string | null) {
    const r = await this.prisma.customRole.findUnique({ where: { id }, include: { _count: { select: { staff: true } } } });
    if (!r) throw new NotFoundException('Role not found');
    if (r._count.staff) throw new ConflictException(`${r._count.staff} staff use this role; give them another role first`);
    await this.prisma.customRole.delete({ where: { id } });
    await this.audit.log({ actor, action: 'role.delete', entityType: 'role', entityId: id, meta: { name: r.name, permissions: r.permissions }, ip });
  }

  /** Changes to roles, newest first (from the audit log). */
  async history(id?: string) {
    const rows = await this.prisma.auditLog.findMany({
      where: { action: { in: ['role.create', 'role.update', 'role.delete'] }, ...(id ? { entityId: id } : {}) },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
    return rows.map((r) => ({ id: r.id.toString(), action: r.action, by: r.actorLabel, meta: r.meta, at: r.createdAt.toISOString() }));
  }
}

const ip = (r: Request) => r.ip ?? null;

@Controller('roles')
@RequirePermissions('staff.manage')
export class RolesController {
  constructor(private readonly roles: RolesService) {}

  @Get() list() {
    return this.roles.list();
  }
  @Get('history') history() {
    return this.roles.history();
  }
  @Post() async create(@CurrentUser() u: AuthUser, @Body() dto: CreateRoleInput, @Req() r: Request) {
    return { id: await this.roles.create(u, dto, ip(r)) };
  }
  @Patch(':id') @HttpCode(204) update(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: RoleInput, @Req() r: Request) {
    return this.roles.update(u, id, dto, ip(r));
  }
  @Delete(':id') @HttpCode(204) remove(@CurrentUser() u: AuthUser, @Param('id') id: string, @Req() r: Request) {
    return this.roles.remove(u, id, ip(r));
  }
}

@Module({ controllers: [RolesController], providers: [RolesService] })
export class RolesModule {}
