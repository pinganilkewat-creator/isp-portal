import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, type ProvisionTemplate } from '@prisma/client';
import type { ProvisionTemplateDto, TemplateParam } from '@isp/shared';
import { AuditService } from '../audit/audit.service';
import type { AuthUser } from '../auth/types';
import { PrismaService } from '../prisma/prisma.service';
import { AcsService } from './acs.service';
import { templateName, templateProvisionScript } from './provision-scripts';

const PATH = /^[A-Za-z0-9_\-]+(\.[A-Za-z0-9_\-]+)+$/;
const TYPES = ['xsd:string', 'xsd:unsignedInt', 'xsd:int', 'xsd:boolean', 'xsd:dateTime'];

export interface TemplateInput {
  name: string;
  description?: string | null;
  manufacturerPattern?: string | null;
  productClassPattern?: string | null;
  trigger: 'BOOTSTRAP' | 'ALWAYS';
  parameters: TemplateParam[];
  enabled: boolean;
}

/** Provisioning templates: parameter values GenieACS sets on matching ONTs, on first contact or every session. */
@Injectable()
export class TemplatesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly acs: AcsService,
    private readonly audit: AuditService,
  ) {}

  private toDto(t: ProvisionTemplate): ProvisionTemplateDto {
    return {
      id: t.id,
      name: t.name,
      description: t.description,
      manufacturerPattern: t.manufacturerPattern,
      productClassPattern: t.productClassPattern,
      trigger: t.trigger === 'ALWAYS' ? 'ALWAYS' : 'BOOTSTRAP',
      parameters: t.parameters as unknown as TemplateParam[],
      enabled: t.enabled,
      pushedAt: t.pushedAt?.toISOString() ?? null,
      pushError: t.pushError,
    };
  }

  async list() {
    return (await this.prisma.provisionTemplate.findMany({ orderBy: { name: 'asc' } })).map((t) => this.toDto(t));
  }

  private validate(input: TemplateInput) {
    const errors: string[] = [];
    if (!/^[\w\- ]{2,60}$/.test(input.name)) errors.push('Name: 2 to 60 letters, numbers, spaces, dashes or underscores');
    if (!input.parameters.length) errors.push('Add at least one parameter');
    for (const p of input.parameters) {
      if (!PATH.test(p.path)) errors.push(`"${p.path}" isn't a full parameter path`);
      if (!TYPES.includes(p.type)) errors.push(`Unknown type ${p.type}`);
      if ((p.type === 'xsd:unsignedInt' || p.type === 'xsd:int') && !/^-?\d+$/.test(p.value)) errors.push(`${p.path} needs a whole number`);
      if (p.type === 'xsd:unsignedInt' && p.value.startsWith('-')) errors.push(`${p.path} can't be negative`);
      if (p.type === 'xsd:boolean' && !['true', 'false', '1', '0'].includes(p.value)) errors.push(`${p.path} needs true or false`);
    }
    for (const r of [input.manufacturerPattern, input.productClassPattern]) {
      if (!r) continue;
      try {
        new RegExp(r, 'i');
      } catch {
        errors.push(`"${r}" isn't a valid regular expression`);
      }
    }
    if (errors.length) throw new BadRequestException(errors);
  }

  /** Writes the template to GenieACS (or removes it when disabled) and records the outcome. */
  private async push(t: ProvisionTemplate): Promise<ProvisionTemplate> {
    const name = templateName(t.name);
    try {
      if (t.enabled) {
        await this.acs.acs.putProvision(name, templateProvisionScript({ manufacturerPattern: t.manufacturerPattern, productClassPattern: t.productClassPattern, parameters: t.parameters as unknown as TemplateParam[] }));
        await this.acs.acs.putPreset(name, {
          weight: 50,
          events: t.trigger === 'BOOTSTRAP' ? { '0 BOOTSTRAP': true } : {},
          precondition: '',
          configurations: [{ type: 'provision', name, args: null }],
        });
      } else {
        await this.acs.acs.deletePreset(name);
        await this.acs.acs.deleteProvision(name);
      }
      return this.prisma.provisionTemplate.update({ where: { id: t.id }, data: { pushedAt: new Date(), pushError: null } });
    } catch (e) {
      return this.prisma.provisionTemplate.update({ where: { id: t.id }, data: { pushError: (e as Error).message.slice(0, 255) } });
    }
  }

  async create(actor: AuthUser, input: TemplateInput, ip: string | null) {
    this.validate(input);
    try {
      const t = await this.prisma.provisionTemplate.create({ data: { ...input, parameters: input.parameters as unknown as Prisma.InputJsonValue, createdById: actor.id } });
      await this.audit.log({ actor, action: 'provision_template.create', entityType: 'provision_template', entityId: t.id, meta: { name: t.name }, ip });
      return this.toDto(await this.push(t));
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new ConflictException('A template with that name exists');
      throw e;
    }
  }

  async update(actor: AuthUser, id: string, input: TemplateInput, ip: string | null) {
    this.validate(input);
    const before = await this.prisma.provisionTemplate.findUnique({ where: { id } });
    if (!before) throw new NotFoundException('Template not found');
    if (before.name !== input.name) {
      await this.acs.acs.deletePreset(templateName(before.name)).catch(() => undefined);
      await this.acs.acs.deleteProvision(templateName(before.name)).catch(() => undefined);
    }
    const t = await this.prisma.provisionTemplate.update({ where: { id }, data: { ...input, parameters: input.parameters as unknown as Prisma.InputJsonValue } });
    await this.audit.log({ actor, action: 'provision_template.update', entityType: 'provision_template', entityId: id, meta: { name: t.name, enabled: t.enabled }, ip });
    return this.toDto(await this.push(t));
  }

  async remove(actor: AuthUser, id: string, ip: string | null) {
    const t = await this.prisma.provisionTemplate.findUnique({ where: { id } });
    if (!t) throw new NotFoundException('Template not found');
    await this.acs.acs.deletePreset(templateName(t.name));
    await this.acs.acs.deleteProvision(templateName(t.name));
    await this.prisma.provisionTemplate.delete({ where: { id } });
    await this.audit.log({ actor, action: 'provision_template.delete', entityType: 'provision_template', entityId: id, meta: { name: t.name }, ip });
  }
}
