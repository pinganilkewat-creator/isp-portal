import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { Public } from '../auth/decorators';
import { PrismaService } from '../prisma/prisma.service';

@Controller('health')
export class HealthController {
  constructor(private readonly prisma: PrismaService) {}

  @Public()
  @Get()
  async check() {
    let offset: number;
    try {
      offset = await this.prisma.dbTimeOffsetSeconds();
    } catch {
      throw new ServiceUnavailableException({ status: 'error', database: 'down' });
    }
    return {
      status: offset === 0 ? 'ok' : 'degraded',
      database: 'up',
      /** Must be true: RADIUS session times are only correct when MariaDB runs in UTC. */
      databaseUtc: offset === 0,
      time: new Date().toISOString(),
    };
  }
}
