import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { env } from '../config/env';

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PrismaService.name);

  constructor() {
    super({ datasources: { db: { url: env().databaseUrl } } });
  }

  async onModuleInit() {
    await this.$connect();
    const offset = await this.dbTimeOffsetSeconds();
    if (offset !== 0) {
      this.logger.warn(
        `MariaDB is not running in UTC (offset ${offset}s). FreeRADIUS writes session times in the database's ` +
          `time zone but the API reads them as UTC, so uptime, stale-session and usage numbers will be wrong. ` +
          `Set default-time-zone='+00:00' in the MariaDB config and restart it.`,
      );
    }
  }

  /** Seconds between the database session clock and UTC; 0 when the database runs in UTC. */
  async dbTimeOffsetSeconds(): Promise<number> {
    const [row] = await this.$queryRaw<{ offset_sec: bigint | number }[]>`SELECT TIMESTAMPDIFF(SECOND, UTC_TIMESTAMP(), NOW()) AS offset_sec`;
    return Number(row?.offset_sec ?? 0);
  }

  async onModuleDestroy() {
    await this.$disconnect();
  }
}
