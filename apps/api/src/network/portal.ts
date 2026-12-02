import { Controller, Get, Injectable } from '@nestjs/common';
import type { PortalSummary } from '@isp/shared';
import { Audience, CurrentUser } from '../auth/decorators';
import type { AuthUser } from '../auth/types';
import { PrismaService } from '../prisma/prisma.service';
import { CustomersService } from './customers';
import { hasAccess } from './radius-sync.service';
import { SessionControlService } from './session-control.service';

/** What a signed-in customer sees about their own connection. */
@Injectable()
export class PortalService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly customers: CustomersService,
    private readonly sessions: SessionControlService,
  ) {}

  async summary(customerId: string): Promise<PortalSummary> {
    const c = await this.prisma.customer.findUniqueOrThrow({ where: { id: customerId }, include: { plan: true } });
    const [open, usage] = await Promise.all([
      this.sessions.openSessions(c.pppoeUsername),
      this.customers.usageSince(c.pppoeUsername, this.customers.cycleStart(c)),
    ]);
    const s = open[0];
    return {
      status: c.status,
      hasAccess: hasAccess(c),
      plan: c.plan
        ? { name: c.plan.name, downloadKbps: c.plan.downloadKbps, uploadKbps: c.plan.uploadKbps, dataLimitMb: c.plan.dataLimitMb }
        : null,
      expiresAt: c.expiresAt?.toISOString() ?? null,
      fupActive: c.fupActive,
      cycleUsageBytes: usage,
      online: s
        ? {
            ip: s.framedipaddress || null,
            uptimeSec: s.acctstarttime ? Math.floor((Date.now() - s.acctstarttime.getTime()) / 1000) : null,
          }
        : null,
    };
  }
}

@Controller('portal')
@Audience('customer')
export class PortalController {
  constructor(private readonly portal: PortalService) {}

  @Get('summary')
  summary(@CurrentUser() user: AuthUser) {
    return this.portal.summary(user.id);
  }
}
