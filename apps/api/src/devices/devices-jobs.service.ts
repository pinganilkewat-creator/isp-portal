import { Injectable, Logger } from '@nestjs/common';
import { NotificationsService } from '../notifications/notifications.service';
import { Cron, CronExpression } from '@nestjs/schedule';
import { env } from '../config/env';
import { AcsService } from './acs.service';
import { AcsSuiteService } from './acs-suite';
import { DevicesService } from './devices.service';
import { FirmwareService } from './firmware.service';
import { ProfilesService } from './profiles.service';

@Injectable()
export class DevicesJobsService {
  private readonly logger = new Logger(DevicesJobsService.name);
  private running = new Set<string>();
  private provisionInstalled = false;

  constructor(
    private readonly acs: AcsService,
    private readonly devices: DevicesService,
    private readonly firmware: FirmwareService,
    private readonly profiles: ProfilesService,
    private readonly notify: NotificationsService,
    private readonly suite: AcsSuiteService,
  ) {}

  private async once(name: string, fn: () => Promise<void>) {
    if (!env().jobsEnabled || !this.acs.enabled || this.running.has(name)) return;
    this.running.add(name);
    try {
      await fn();
    } catch (e) {
      this.logger.warn(`Job ${name} failed: ${(e as Error).message}`);
    } finally {
      this.running.delete(name);
    }
  }

  /** Every minute, check whether a sync is due (Devices → Settings, default every 5 minutes): copy device state and faults from GenieACS. */
  @Cron(CronExpression.EVERY_MINUTE)
  sync() {
    return this.once('device-sync', async () => {
      if (!(await this.suite.syncDue())) return;
      if (!this.provisionInstalled) {
        await this.profiles.pushRefreshProvision();
        this.provisionInstalled = true;
      }
      const r = await this.suite.runSync();
      if (r.linked || r.missing) this.logger.log(`Device sync: ${r.devices} ONTs, ${r.linked} newly linked, ${r.missing} missing`);
      const n = await this.notify.ontOfflineNotices();
      if (n) this.logger.log(`Told ${n} customers their router is offline`);
    });
  }

  /** Every minute: advance running firmware campaigns. */
  @Cron(CronExpression.EVERY_MINUTE)
  campaigns() {
    return this.once('firmware', () => this.firmware.tick());
  }
}
