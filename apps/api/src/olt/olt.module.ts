import { Body, Controller, Delete, Get, HttpCode, Module, Param, Patch, Post, Query, Req } from '@nestjs/common';
import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import type { Request } from 'express';
import { OLT_MODELS, type OltModel, type ProvisionAction, type TagMode } from '@isp/shared';
import { CurrentUser, RequirePermissions } from '../auth/decorators';
import type { AuthUser } from '../auth/types';
import { OltService } from './olt.service';

const ip = (r: Request) => r.ip ?? null;

class OltDto {
  @IsString() @MaxLength(64) name: string;
  @IsString() @MaxLength(191) host: string;
  @IsOptional() @IsInt() @Min(1) @Max(65535) sshPort?: number;
  @IsIn(Object.keys(OLT_MODELS)) model: OltModel;
  @IsOptional() @IsInt() @Min(1) @Max(1024) gponPorts?: number;
  @IsOptional() @IsString() @MaxLength(16) uplinkPort?: string;
  @IsOptional() @IsString() viaRouterId?: string | null;
}
class OltPatchDto {
  @IsOptional() @IsString() @MaxLength(64) name?: string;
  @IsOptional() @IsString() @MaxLength(191) host?: string;
  @IsOptional() @IsInt() @Min(1) @Max(65535) sshPort?: number;
  @IsOptional() @IsIn(Object.keys(OLT_MODELS)) model?: OltModel;
  @IsOptional() @IsInt() @Min(1) @Max(1024) gponPorts?: number;
  @IsOptional() @IsString() @MaxLength(16) uplinkPort?: string;
  @IsOptional() @IsString() viaRouterId?: string | null;
  @IsOptional() @IsBoolean() isActive?: boolean;
}
class CredentialsDto {
  @IsOptional() @IsString() @MaxLength(64) username?: string;
  @IsOptional() @IsString() @MaxLength(128) password?: string;
  @IsOptional() @IsString() @MaxLength(80) hostKeySha256?: string;
  @IsOptional() @IsString() @MaxLength(191) jumpHost?: string | null;
  @IsOptional() @IsInt() @Min(1) @Max(65535) jumpPort?: number;
  @IsOptional() @IsString() @MaxLength(64) jumpUsername?: string;
  @IsOptional() @IsString() @MaxLength(128) jumpPassword?: string;
  @IsOptional() @IsString() @MaxLength(80) jumpHostKeySha256?: string | null;
}
class ProvisionDto {
  @IsIn(['register', 'update', 'remove-vlans', 'deregister']) action: ProvisionAction;
  @Type(() => Number) @IsInt() @Min(0) @Max(7) frame: number;
  @Type(() => Number) @IsInt() @Min(0) @Max(21) slot: number;
  @Type(() => Number) @IsInt() @Min(0) @Max(47) port: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(255) ontId?: number | null;
  @IsOptional() @IsArray() @ArrayMaxSize(64) @IsString({ each: true }) serials?: string[];
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(8191) lineProfileId?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(8191) srvProfileId?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(1023) gemport?: number;
  @IsOptional() @IsArray() @ArrayMaxSize(16) @Type(() => Number) @IsInt({ each: true }) vlans?: number[];
  @IsOptional() @IsIn(['translate', 'transparent', 'untagged']) tagMode?: TagMode;
  @IsOptional() @Type(() => Number) @IsInt() @Min(2) @Max(4094) nativeVlan?: number | null;
  @IsOptional() @IsString() @MaxLength(64) description?: string;
  @IsOptional() @IsString() customerId?: string | null;
}
class VlanDto {
  @Type(() => Number) @IsInt() @Min(2) @Max(4094) vlan: number;
  @IsIn(['smart', 'mux', 'standard']) type: 'smart' | 'mux' | 'standard';
  @IsOptional() @IsBoolean() uplink?: boolean;
}
class ProfilesDto {
  @Type(() => Number) @IsInt() @Min(0) @Max(8191) lineProfileId: number;
  @IsOptional() @IsString() @MaxLength(32) lineProfileName?: string;
  @Type(() => Number) @IsInt() @Min(0) @Max(8191) srvProfileId: number;
  @IsOptional() @IsString() @MaxLength(32) srvProfileName?: string;
  @Type(() => Number) @IsInt() @Min(0) @Max(1023) gemport: number;
  @Type(() => Number) @IsInt() @Min(2) @Max(4094) vlan: number;
  @Type(() => Number) @IsInt() @Min(0) @Max(512) dbaProfileId: number;
  @Type(() => Number) @IsInt() @Min(0) @Max(31) tcontId: number;
}
class OntQuery {
  @IsOptional() @IsString() oltId?: string;
  @IsOptional() @IsString() @MaxLength(64) q?: string;
  @IsOptional() @IsIn(['online', 'offline']) state?: string;
}
class SerialQuery {
  @IsString() @MaxLength(32) sn: string;
  @IsOptional() @IsString() oltId?: string;
}
class SpQuery {
  @IsOptional() @IsIn(['1']) live?: string;
  @IsOptional() @Type(() => Number) @IsInt() vlan?: number;
  @IsOptional() @IsString() @MaxLength(16) fsp?: string;
}
class ActionsQuery {
  @IsOptional() @IsString() oltId?: string;
  @IsOptional() @IsString() @MaxLength(64) q?: string;
  @IsOptional() @Transform(({ value }) => value === '1' || value === true) @IsBoolean() all?: boolean;
}
class KeyQuery {
  @IsOptional() @IsIn(['olt', 'router']) which?: 'olt' | 'router';
}

@Controller('olts')
export class OltController {
  constructor(private readonly s: OltService) {}

  @Get() @RequirePermissions('network.read') list() { return this.s.list(); }
  @Get('dashboard') @RequirePermissions('network.read') dashboard() { return this.s.dashboard(); }
  @Get('onts') @RequirePermissions('network.read') onts(@Query() q: OntQuery) { return this.s.onts(q); }
  @Get('autofind') @RequirePermissions('network.read') autofind(@Query('oltId') oltId?: string) { return this.s.autofind(oltId); }
  @Get('search') @RequirePermissions('network.read') search(@Query() q: SerialQuery) { return this.s.searchSerial(q.sn, q.oltId); }
  @Get('actions') @RequirePermissions('network.read') actions(@Query() q: ActionsQuery) { return this.s.actions(q); }
  @Get('actions/:id/transcript') @RequirePermissions('olt.provision') transcript(@Param('id') id: string) { return this.s.actionTranscript(id); }

  @Post() @RequirePermissions('olt.provision') create(@CurrentUser() u: AuthUser, @Body() dto: OltDto, @Req() r: Request) { return this.s.create(u, dto, ip(r)); }
  @Patch(':id') @RequirePermissions('olt.provision') update(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: OltPatchDto, @Req() r: Request) { return this.s.update(u, id, dto, ip(r)); }
  @Delete(':id') @RequirePermissions('olt.provision') remove(@CurrentUser() u: AuthUser, @Param('id') id: string, @Req() r: Request) { return this.s.remove(u, id, ip(r)); }
  @Post(':id/credentials') @HttpCode(200) @RequirePermissions('olt.provision') credentials(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: CredentialsDto, @Req() r: Request) { return this.s.setCredentials(u, id, dto, ip(r)); }
  @Get(':id/host-key') @RequirePermissions('olt.provision') hostKey(@Param('id') id: string, @Query() q: KeyQuery) { return this.s.readHostKey(id, q.which ?? 'olt'); }
  @Post(':id/poll') @HttpCode(200) @RequirePermissions('network.read') poll(@Param('id') id: string) { return this.s.poll(id); }
  @Post(':id/autofind') @HttpCode(200) @RequirePermissions('network.read') liveAutofind(@Param('id') id: string) { return this.s.liveAutofind(id); }
  @Get(':id/service-ports') @RequirePermissions('network.read') servicePorts(@Param('id') id: string, @Query() q: SpQuery) { return this.s.servicePorts(id, q.live === '1', { vlan: q.vlan, fsp: q.fsp }); }
  @Get(':id/vlans') @RequirePermissions('network.read') vlans(@Param('id') id: string) { return this.s.vlans(id); }

  @Post(':id/provision/preview') @HttpCode(200) @RequirePermissions('olt.provision') preview(@Param('id') id: string, @Body() dto: ProvisionDto) { return this.s.preview(id, dto); }
  @Post(':id/provision/run') @HttpCode(200) @RequirePermissions('olt.provision') run(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: ProvisionDto, @Req() r: Request) { return this.s.run(u, id, dto, ip(r)); }
  @Post(':id/vlans/preview') @HttpCode(200) @RequirePermissions('olt.provision') vlanPreview(@Param('id') id: string, @Body() dto: VlanDto) { return this.s.vlanPreview(id, dto.vlan, dto.type, dto.uplink ?? true); }
  @Post(':id/vlans') @HttpCode(200) @RequirePermissions('olt.provision') createVlan(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: VlanDto, @Req() r: Request) { return this.s.createVlan(u, id, dto.vlan, dto.type, dto.uplink ?? true, ip(r)); }
  @Post(':id/profiles/preview') @HttpCode(200) @RequirePermissions('olt.provision') profilesPreview(@Param('id') id: string, @Body() dto: ProfilesDto) { return this.s.profilesPreview(id, dto); }
  @Post(':id/profiles') @HttpCode(200) @RequirePermissions('olt.provision') createProfiles(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: ProfilesDto, @Req() r: Request) { return this.s.createProfiles(u, id, dto, ip(r)); }
}

@Module({ controllers: [OltController], providers: [OltService], exports: [OltService] })
export class OltModule {}
