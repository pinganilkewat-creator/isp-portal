import { BadRequestException, Body, Controller, Delete, Get, HttpCode, NotFoundException, Param, Patch, Post, Put, Query, Req } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsIn, IsInt, IsNumber, IsOptional, IsString, Length, Max, MaxLength, Min, ValidateNested } from 'class-validator';
import type { Request } from 'express';
import { INFORM_BUCKETS, type DeviceProfileFields, type InformBucket, type TemplateParam, type WifiBand, type WifiSecurity } from '@isp/shared';
import { Audience, CurrentUser, RequirePermissions } from '../auth/decorators';
import type { AuthUser } from '../auth/types';
import { AcsSuiteService } from './acs-suite';
import { DevicesService, type TaskInput } from './devices.service';
import { FirmwareService } from './firmware.service';
import { ProfilesService } from './profiles.service';
import { TemplatesService, type TemplateInput } from './templates.service';

class ListDto {
  @IsOptional() @IsString() @MaxLength(80) q?: string;
  @IsOptional() @IsIn(['online', 'offline', 'weak', 'maintenance', 'unlinked', 'missing']) status?: string;
  @IsOptional() @IsIn(INFORM_BUCKETS.map((b) => b.key)) seen?: InformBucket;
  @IsOptional() @IsIn(['good', 'maintenance', 'weak', 'overload', 'unknown']) signal?: string;
  @IsOptional() @IsString() @MaxLength(120) model?: string;
  @IsOptional() @IsString() @MaxLength(64) tag?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page = 1;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(500) pageSize = 50;
}
class TaskDto {
  @IsIn(['reboot', 'factoryReset', 'refresh', 'refreshHosts', 'setParameter', 'getParameter', 'download', 'wifi', 'wan']) type: TaskInput['type'];
  @IsOptional() @IsBoolean() enabled?: boolean;
  @IsOptional() @IsInt() @Min(0) @Max(200) channel?: number;
  @IsOptional() @IsIn(['open', 'wpa2', 'wpa-wpa2', 'wpa3', 'wpa2-wpa3']) security?: WifiSecurity;
  @IsOptional() @IsBoolean() nat?: boolean;
  @IsOptional() @IsString() @MaxLength(20) connectionType?: string;
  @IsOptional() @IsString() @MaxLength(40) services?: string;
  @IsOptional() @IsString() @MaxLength(60) dns?: string;
  @IsOptional() @IsString() @MaxLength(64) name?: string;
  @IsOptional() @IsBoolean() broadcast?: boolean;
  @IsOptional() @IsString() @MaxLength(191) fileId?: string;
  @IsOptional() @IsString() @MaxLength(255) path?: string;
  @IsOptional() @IsString() @MaxLength(255) value?: string;
  @IsOptional() @IsIn(['xsd:string', 'xsd:unsignedInt', 'xsd:int', 'xsd:boolean']) valueType?: string;
  @IsOptional() @IsIn(['2.4', '5']) band?: WifiBand;
  @IsOptional() @IsString() @MaxLength(64) ssid?: string;
  @IsOptional() @IsString() @MaxLength(64) password?: string;
  @IsOptional() @IsString() @MaxLength(255) connection?: string;
  @IsOptional() @IsInt() @Min(1) @Max(4094) vlan?: number;
  @IsOptional() @IsString() @MaxLength(64) username?: string;
  @IsOptional() @IsBoolean() useCustomerLogin?: boolean;
  /** Must be "FACTORY RESET" for factory resets */
  @IsOptional() @IsString() confirm?: string;
}
class WifiDto {
  @IsIn(['2.4', '5']) band: WifiBand;
  @IsOptional() @IsString() @MaxLength(64) ssid?: string;
  @IsOptional() @IsString() @MaxLength(64) password?: string;
  @IsOptional() @IsBoolean() enabled?: boolean;
  @IsOptional() @IsBoolean() broadcast?: boolean;
  @IsOptional() @IsInt() @Min(0) @Max(200) channel?: number;
  /** Customers can't switch to an open network */
  @IsOptional() @IsIn(['wpa2', 'wpa-wpa2', 'wpa3', 'wpa2-wpa3']) security?: WifiSecurity;
}
class LinkDto {
  @IsOptional() @IsString() customerId?: string | null;
}
class MoveDto {
  @IsString() @MaxLength(40) customerId: string;
  @IsString() @MaxLength(255) connection: string;
}

class BulkDto {
  @IsString() @MaxLength(200_000) text: string;
}
class DaysDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(90) days = 30;
}
class SettingsDto {
  @IsOptional() @IsNumber() @Min(0.25) @Max(168) offlineAfterHours?: number;
  @IsOptional() @IsInt() @Min(1) @Max(1440) onlineMinutes?: number;
  @IsOptional() @IsInt() @Min(1) @Max(1440) syncMinutes?: number;
}
class CampaignDto {
  @IsString() @Length(2, 120) name: string;
  @IsString() fileId: string;
  @IsString() @Length(1, 120) targetVersion: string;
  @IsString() @Length(1, 120) manufacturerPattern: string;
  @IsOptional() @IsString() productClassPattern?: string | null;
  @IsInt() @Min(1) @Max(500) batchSize: number;
}
class StatusDto {
  @IsIn(['RUNNING', 'PAUSED', 'CANCELLED']) status: 'RUNNING' | 'PAUSED' | 'CANCELLED';
}
class TemplateParamDto {
  @IsString() @MaxLength(255) path: string;
  @IsString() @MaxLength(255) value: string;
  @IsIn(['xsd:string', 'xsd:unsignedInt', 'xsd:int', 'xsd:boolean', 'xsd:dateTime']) type: TemplateParam['type'];
}
class TemplateDto {
  @IsString() name: string;
  @IsOptional() @IsString() description?: string | null;
  @IsOptional() @IsString() manufacturerPattern?: string | null;
  @IsOptional() @IsString() productClassPattern?: string | null;
  @IsIn(['BOOTSTRAP', 'ALWAYS']) trigger: 'BOOTSTRAP' | 'ALWAYS';
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(50) @ValidateNested({ each: true }) @Type(() => TemplateParamDto) parameters: TemplateParamDto[];
  @IsBoolean() enabled: boolean;
}

const ip = (r: Request) => r.ip ?? null;

function toTask(dto: TaskDto): TaskInput {
  switch (dto.type) {
    case 'factoryReset':
      if (dto.confirm !== 'FACTORY RESET') throw new BadRequestException('Type FACTORY RESET to confirm; this erases the customer’s settings');
      return { type: 'factoryReset' };
    case 'setParameter':
      if (!dto.path || dto.value === undefined || !dto.valueType) throw new BadRequestException('Give a path, value and type');
      return { type: 'setParameter', path: dto.path, value: dto.value, valueType: dto.valueType };
    case 'wifi':
      if (!dto.band) throw new BadRequestException('Choose a band');
      return { type: 'wifi', band: dto.band, ssid: dto.ssid, password: dto.password, enabled: dto.enabled, channel: dto.channel, security: dto.security, broadcast: dto.broadcast };
    case 'getParameter':
      if (!dto.path) throw new BadRequestException('Give a parameter path');
      return { type: 'getParameter', path: dto.path };
    case 'download':
      if (!dto.fileId) throw new BadRequestException('Choose a firmware file');
      return { type: 'download', fileId: dto.fileId };
    case 'wan':
      if (!dto.connection) throw new BadRequestException('Choose a WAN connection');
      return { type: 'wan', connection: dto.connection, vlan: dto.vlan, username: dto.username, password: dto.password, useCustomerLogin: dto.useCustomerLogin, nat: dto.nat, enabled: dto.enabled, connectionType: dto.connectionType, services: dto.services, dns: dto.dns, name: dto.name };
    default:
      return { type: dto.type } as TaskInput;
  }
}

@Controller()
export class DevicesController {
  constructor(
    private readonly devices: DevicesService,
    private readonly profiles: ProfilesService,
    private readonly firmware: FirmwareService,
    private readonly templates: TemplatesService,
  ) {}

  @Get('devices') @RequirePermissions('devices.read')
  list(@Query() q: ListDto) { return this.devices.list(q); }

  @Get('devices/alerts') @RequirePermissions('devices.read')
  alerts() { return this.devices.alerts(); }

  @Post('devices/sync') @HttpCode(200) @RequirePermissions('devices.write')
  sync() { return this.devices.sync(); }

  @Post('devices/bulk-link') @HttpCode(200) @RequirePermissions('devices.write')
  bulk(@CurrentUser() u: AuthUser, @Body() dto: BulkDto, @Req() r: Request) { return this.devices.bulkLink(u, dto.text, ip(r)); }

  @Get('devices/settings') @RequirePermissions('devices.read')
  getSettings() { return this.devices.getSettings(); }

  @Put('devices/settings') @RequirePermissions('devices.write')
  setSettings(@CurrentUser() u: AuthUser, @Body() dto: SettingsDto, @Req() r: Request) { return this.devices.setSettings(u, dto, ip(r)); }

  @Get('devices/:id') @RequirePermissions('devices.read')
  detail(@Param('id') id: string) { return this.devices.detail(id); }

  @Get('devices/:id/parameters') @RequirePermissions('devices.read')
  params(@Param('id') id: string, @Query('path') path = '') { return this.devices.parameters(id, path); }

  @Get('devices/:id/history') @RequirePermissions('devices.read')
  history(@Param('id') id: string, @Query() q: DaysDto) { return this.devices.history(id, q.days); }

  @Get('devices/:id/clients') @RequirePermissions('devices.read')
  clients(@CurrentUser() u: AuthUser, @Param('id') id: string, @Query('refresh') refresh?: string) { return this.devices.clients(id, refresh === '1', u); }

  @Post('devices/:id/link') @HttpCode(200) @RequirePermissions('devices.write')
  link(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: LinkDto, @Req() r: Request) { return this.devices.link(u, id, dto.customerId ?? null, ip(r)); }

  @Post('devices/:id/move-to-portal') @HttpCode(200) @RequirePermissions('devices.write', 'customers.write')
  moveToPortal(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: MoveDto, @Req() r: Request) { return this.devices.moveToPortal(u, id, dto.customerId, dto.connection, ip(r)); }

  @Post('devices/:id/tasks') @HttpCode(200) @RequirePermissions('devices.write')
  task(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: TaskDto, @Req() r: Request) { return this.devices.runTask(u, id, toTask(dto), ip(r)); }

  @Get('customers/:id/device') @RequirePermissions('customers.read')
  async customerDevice(@Param('id') id: string) {
    const deviceId = await this.devices.deviceIdForCustomer(id);
    return deviceId ? this.devices.detail(deviceId) : null;
  }

  // Vendor profiles
  @Get('device-profiles') @RequirePermissions('devices.read')
  profilesList() { return this.profiles.all(); }

  @Post('device-profiles') @RequirePermissions('devices.write')
  profileCreate(@CurrentUser() u: AuthUser, @Body() dto: DeviceProfileFields, @Req() r: Request) { return this.profiles.create(u, dto, ip(r)); }

  @Patch('device-profiles/:id') @RequirePermissions('devices.write')
  profileUpdate(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: Partial<DeviceProfileFields>, @Req() r: Request) { return this.profiles.update(u, id, dto, ip(r)); }

  @Delete('device-profiles/:id') @HttpCode(204) @RequirePermissions('devices.write')
  profileDelete(@CurrentUser() u: AuthUser, @Param('id') id: string, @Req() r: Request) { return this.profiles.remove(u, id, ip(r)); }

  @Post('device-profiles/install-refresh') @HttpCode(200) @RequirePermissions('devices.write')
  installRefresh() { return this.profiles.pushRefreshProvision(); }

  // Firmware
  @Get('firmware/files') @RequirePermissions('devices.read')
  files() { return this.firmware.files(); }

  @Get('firmware/campaigns') @RequirePermissions('devices.read')
  campaigns() { return this.firmware.list(); }

  @Get('firmware/campaigns/:id/targets') @RequirePermissions('devices.read')
  targets(@Param('id') id: string) { return this.firmware.targets(id); }

  @Post('firmware/campaigns') @RequirePermissions('devices.write')
  campaignCreate(@CurrentUser() u: AuthUser, @Body() dto: CampaignDto, @Req() r: Request) { return this.firmware.create(u, dto, ip(r)); }

  @Post('firmware/campaigns/:id/status') @HttpCode(200) @RequirePermissions('devices.write')
  campaignStatus(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: StatusDto, @Req() r: Request) { return this.firmware.setStatus(u, id, dto.status, ip(r)); }

  // Provisioning templates
  @Get('provision-templates') @RequirePermissions('devices.read')
  tpls() { return this.templates.list(); }

  @Post('provision-templates') @RequirePermissions('devices.write')
  tplCreate(@CurrentUser() u: AuthUser, @Body() dto: TemplateDto, @Req() r: Request) { return this.templates.create(u, dto as TemplateInput, ip(r)); }

  @Put('provision-templates/:id') @RequirePermissions('devices.write')
  tplUpdate(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: TemplateDto, @Req() r: Request) { return this.templates.update(u, id, dto as TemplateInput, ip(r)); }

  @Delete('provision-templates/:id') @HttpCode(204) @RequirePermissions('devices.write')
  tplDelete(@CurrentUser() u: AuthUser, @Param('id') id: string, @Req() r: Request) { return this.templates.remove(u, id, ip(r)); }
}

/** The signed-in customer's own ONT. */
@Controller('portal/device')
@Audience('customer')
export class PortalDeviceController {
  constructor(
    private readonly devices: DevicesService,
    private readonly suite: AcsSuiteService,
  ) {}

  private async mine(u: AuthUser) {
    const id = await this.devices.deviceIdForCustomer(u.id);
    if (!id) throw new NotFoundException('No router is linked to your account yet');
    return id;
  }
  private actor(u: AuthUser) {
    return { kind: 'customer' as const, id: u.id, label: u.label };
  }

  @Get()
  summary(@CurrentUser() u: AuthUser) { return this.devices.portalDevice(u.id); }

  @Get('history')
  async history(@CurrentUser() u: AuthUser, @Query() q: DaysDto) { return this.devices.history(await this.mine(u), q.days); }

  @Get('clients')
  @Throttle({ default: { limit: 6, ttl: 60_000 } })
  async clients(@CurrentUser() u: AuthUser, @Query('refresh') refresh?: string) { return this.devices.clients(await this.mine(u), refresh === '1', this.actor(u)); }

  @Post('wifi')
  @HttpCode(200)
  @Throttle({ default: { limit: 5, ttl: 600_000 } })
  async wifi(@CurrentUser() u: AuthUser, @Body() dto: WifiDto, @Req() r: Request) {
    return this.devices.runTask(this.actor(u), await this.mine(u), { type: 'wifi', band: dto.band, ssid: dto.ssid, password: dto.password, enabled: dto.enabled, broadcast: dto.broadcast, channel: dto.channel, security: dto.security }, ip(r));
  }

  /** Both Wi-Fi bands as the router last reported them (no passwords). */
  @Get('wifi')
  async wifiState(@CurrentUser() u: AuthUser) { return this.suite.wifi(await this.mine(u)); }

  /** Phones and laptops on the Wi-Fi with signal strength. */
  @Get('wifi-clients')
  @Throttle({ default: { limit: 6, ttl: 60_000 } })
  async wifiClients(@CurrentUser() u: AuthUser, @Query('refresh') refresh?: string) { return this.suite.wifiClients(await this.mine(u), refresh === '1'); }

  @Post('reboot')
  @HttpCode(200)
  @Throttle({ default: { limit: 2, ttl: 600_000 } })
  async reboot(@CurrentUser() u: AuthUser, @Req() r: Request) { return this.devices.runTask(this.actor(u), await this.mine(u), { type: 'reboot' }, ip(r)); }
}
