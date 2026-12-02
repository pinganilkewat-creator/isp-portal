import { Module } from '@nestjs/common';
import { SettingsModule } from '../settings/settings.module';
import { AcsSuiteController, AcsSuiteService } from './acs-suite';
import { AcsService } from './acs.service';
import { DevicesController, PortalDeviceController } from './devices.controller';
import { DevicesJobsService } from './devices-jobs.service';
import { DevicesService } from './devices.service';
import { FirmwareService } from './firmware.service';
import { ProfilesService } from './profiles.service';
import { TemplatesService } from './templates.service';

@Module({
  imports: [SettingsModule],
  controllers: [AcsSuiteController, DevicesController, PortalDeviceController],
  providers: [AcsService, ProfilesService, DevicesService, FirmwareService, TemplatesService, AcsSuiteService, DevicesJobsService],
  exports: [DevicesService, AcsService],
})
export class DevicesModule {}
