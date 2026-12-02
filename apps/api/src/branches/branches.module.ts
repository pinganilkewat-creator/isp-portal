import { BadRequestException, Body, ConflictException, Controller, Get, Injectable, Module, NotFoundException, Param, Patch, Post, Req } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { IsBoolean, IsOptional, IsString, Length, Matches, MaxLength } from 'class-validator';
import type { Request } from 'express';
import type { BranchDto } from '@isp/shared';
import { AuditService } from '../audit/audit.service';
import { CurrentUser, RequirePermissions } from '../auth/decorators';
import type { AuthUser } from '../auth/types';
import { PrismaService } from '../prisma/prisma.service';

class BranchInput {
  @IsOptional() @IsString() @Length(2, 80) name?: string;
  @IsOptional() @Matches(/^[A-Za-z0-9-]{1,12}$/, { message: 'Code: up to 12 letters, numbers or dashes' }) code?: string | null;
  @IsOptional() @IsString() @MaxLength(255) address?: string | null;
  @IsOptional() @IsString() @MaxLength(20) phone?: string | null;
  @IsOptional() @IsBoolean() isActive?: boolean;
}
class CreateBranchInput extends BranchInput {
  @IsString() @Length(2, 80) declare name: string;
}

@Injectable()
export class BranchesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async list(): Promise<BranchDto[]> {
    const rows = await this.prisma.branch.findMany({ orderBy: { name: 'asc' }, include: { _count: { select: { customers: true, staff: true, resellers: true, plans: true } } } });
    return rows.map((b) => ({ id: b.id, name: b.name, code: b.code, address: b.address, phone: b.phone, isActive: b.isActive, customers: b._count.customers, staff: b._count.staff, resellers: b._count.resellers, plans: b._count.plans }));
  }

  private clean(input: BranchInput) {
    const out: Prisma.BranchUpdateInput = {};
    if (input.name !== undefined) out.name = input.name.trim();
    if (input.code !== undefined) out.code = input.code ? input.code.toUpperCase() : null;
    if (input.address !== undefined) out.address = input.address?.trim() || null;
    if (input.phone !== undefined) out.phone = input.phone?.trim() || null;
    if (input.isActive !== undefined) out.isActive = input.isActive;
    return out;
  }

  private conflict(e: unknown): never {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new ConflictException('A branch with that name or code already exists');
    throw e;
  }

  async create(actor: AuthUser, input: CreateBranchInput, ip: string | null) {
    if (!input.name?.trim()) throw new BadRequestException('Enter a name');
    try {
      const b = await this.prisma.branch.create({ data: this.clean(input) as Prisma.BranchCreateInput });
      await this.audit.log({ actor, action: 'branch.create', entityType: 'branch', entityId: b.id, meta: { name: b.name }, ip });
      return (await this.list()).find((x) => x.id === b.id)!;
    } catch (e) {
      this.conflict(e);
    }
  }

  async update(actor: AuthUser, id: string, input: BranchInput, ip: string | null) {
    if (!(await this.prisma.branch.findUnique({ where: { id } }))) throw new NotFoundException('Branch not found');
    try {
      await this.prisma.branch.update({ where: { id }, data: this.clean(input) });
    } catch (e) {
      this.conflict(e);
    }
    await this.audit.log({ actor, action: 'branch.update', entityType: 'branch', entityId: id, meta: { fields: Object.keys(this.clean(input)) }, ip });
    return (await this.list()).find((x) => x.id === id)!;
  }
}

const ip = (r: Request) => r.ip ?? null;

@Controller('branches')
export class BranchesController {
  constructor(private readonly branches: BranchesService) {}

  @Get() @RequirePermissions('customers.read')
  list() {
    return this.branches.list();
  }

  @Post() @RequirePermissions('billing.admin')
  create(@CurrentUser() u: AuthUser, @Body() dto: CreateBranchInput, @Req() r: Request) {
    return this.branches.create(u, dto, ip(r));
  }

  @Patch(':id') @RequirePermissions('billing.admin')
  update(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: BranchInput, @Req() r: Request) {
    return this.branches.update(u, id, dto, ip(r));
  }
}

@Module({ controllers: [BranchesController], providers: [BranchesService] })
export class BranchesModule {}
