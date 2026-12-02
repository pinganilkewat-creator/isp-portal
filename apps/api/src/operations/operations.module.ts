import { Body, Controller, Get, Header, HttpCode, Module, Param, Patch, Post, Query, Req, Res } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsInt, IsISO8601, IsNumber, IsOptional, IsString, Length, Matches, Max, MaxLength, Min } from 'class-validator';
import type { Request, Response } from 'express';
import { INVENTORY_CATEGORIES, TICKET_CATEGORIES, type InventoryCategory, type InstallStatus, type TicketCategory, type TicketPriority, type TicketStatus } from '@isp/shared';
import { Audience, CurrentUser, Public, RequirePermissions } from '../auth/decorators';
import type { AuthUser } from '../auth/types';
import { IncidentsService } from './incidents.service';
import { FieldController, FieldService } from './field';
import { InstallationsService } from './installations.service';
import { InventoryService } from './inventory.service';
import { EquipmentController, EquipmentService } from './equipment';
import { BillingModule } from '../billing/billing.module';
import { ReportsService } from './reports.service';
import { TicketsService } from './tickets.service';

const CATS = Object.keys(TICKET_CATEGORIES);
const PRIORITIES = ['LOW', 'NORMAL', 'HIGH', 'URGENT'];
const ip = (r: Request) => r.ip ?? null;

class PageDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page = 1;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200) pageSize = 25;
  @IsOptional() @IsString() @MaxLength(80) q?: string;
}
class TicketQueryDto extends PageDto {
  @IsOptional() @IsIn(['open', 'mine', 'unassigned', 'overdue', 'resolved', 'all', 'waiting', 'working', 'notTaken', 'completed']) view?: string;
  @IsOptional() @IsIn(CATS) category?: string;
  @IsOptional() @IsString() assignedToId?: string;
  @IsOptional() @IsString() customerId?: string;
  @IsOptional() @IsIn(['priority', 'newest']) sort?: string;
}
class CreateTicketDto {
  @IsOptional() @IsString() customerId?: string | null;
  @IsString() @Length(3, 160) subject: string;
  @IsIn(CATS) category: TicketCategory;
  @IsOptional() @IsIn(PRIORITIES) priority?: TicketPriority;
  @IsString() @Length(1, 5000) body: string;
  @IsIn(['PHONE', 'WALK_IN', 'SYSTEM']) source: 'PHONE' | 'WALK_IN' | 'SYSTEM';
  @IsOptional() @IsString() assignedToId?: string | null;
  @IsOptional() @IsBoolean() notifyCustomer?: boolean;
  @IsOptional() @IsISO8601() scheduledFor?: string | null;
  @IsOptional() @IsString() @MaxLength(255) site?: string | null;
}
class PortalTicketDto {
  @IsString() @Length(3, 160) subject: string;
  @IsIn(CATS) category: TicketCategory;
  @IsString() @Length(5, 5000) body: string;
}
class JobStepDto {
  @IsOptional() @IsString() @MaxLength(2000) remark?: string | null;
}
class WorkReportQuery {
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/) from?: string;
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/) to?: string;
  @IsOptional() @IsString() staffId?: string;
}
class ReplyDto {
  @IsString() @Length(1, 5000) body: string;
  @IsOptional() @IsBoolean() internal?: boolean;
}
class UpdateTicketDto {
  @IsOptional() @IsIn(['OPEN', 'IN_PROGRESS', 'WAITING_CUSTOMER', 'RESOLVED', 'CLOSED']) status?: TicketStatus;
  @IsOptional() @IsIn(PRIORITIES) priority?: TicketPriority;
  @IsOptional() @IsString() assignedToId?: string | null;
  @IsOptional() @IsIn(CATS) category?: TicketCategory;
}
class InstallQueryDto extends PageDto {
  @IsOptional() @IsIn(['ACTIVE', 'REQUESTED', 'SURVEYED', 'SCHEDULED', 'INSTALLED', 'ACTIVATED', 'CANCELLED']) status?: string;
  @IsOptional() @IsString() assignedToId?: string;
}
class InstallDto {
  @IsOptional() @IsString() @Length(2, 120) name?: string;
  @IsOptional() @IsString() @MaxLength(20) phone?: string;
  @IsOptional() @IsString() @Length(3, 255) address?: string;
  @IsOptional() @IsString() @MaxLength(120) location?: string | null;
  @IsOptional() @IsString() planId?: string | null;
  @IsOptional() @IsString() @MaxLength(5000) notes?: string | null;
  @IsOptional() @IsString() assignedToId?: string | null;
  @IsOptional() @IsISO8601() scheduledAt?: string | null;
  @IsOptional() @IsIn(['REQUESTED', 'SURVEYED', 'SCHEDULED', 'INSTALLED', 'CANCELLED']) status?: InstallStatus;
  @IsOptional() @IsString() @MaxLength(255) cancelReason?: string | null;
}
class CreateInstallDto extends InstallDto {
  @IsString() @Length(2, 120) declare name: string;
  @IsString() @MaxLength(20) declare phone: string;
  @IsString() @Length(3, 255) declare address: string;
}
class MaterialDto {
  @IsString() itemId: string;
  @IsOptional() @IsString() @MaxLength(64) serial?: string | null;
  @IsOptional() @IsNumber() @Min(0.01) quantity?: number;
  @IsOptional() @IsString() @MaxLength(255) note?: string | null;
}
class IssueDto extends MaterialDto {
  @IsOptional() @IsString() customerId?: string | null;
  @IsOptional() @IsString() installationId?: string | null;
}
class ActivateDto {
  @IsString() customerId: string;
}
class ItemDto {
  @IsString() @Matches(/^[\w.-]{2,40}$/, { message: 'SKU: 2 to 40 letters, numbers, dots or dashes' }) sku: string;
  @IsString() @Length(2, 120) name: string;
  @IsIn(INVENTORY_CATEGORIES) category: InventoryCategory;
  @IsString() @Length(1, 8) unit: string;
  @IsBoolean() trackSerials: boolean;
  @IsOptional() @IsNumber() @Min(0) reorderLevel?: number;
  @IsOptional() @IsNumber() @Min(0) unitCost?: number | null;
}
class ItemUpdateDto {
  @IsOptional() @IsString() @Length(2, 120) name?: string;
  @IsOptional() @IsNumber() @Min(0) reorderLevel?: number;
  @IsOptional() @IsNumber() @Min(0) unitCost?: number | null;
}
class ReceiveDto {
  @IsString() itemId: string;
  @IsOptional() @IsNumber() @Min(0.01) quantity?: number;
  @IsOptional() @IsArray() @ArrayMaxSize(2000) @IsString({ each: true }) serials?: string[];
  @IsOptional() @IsString() @MaxLength(255) note?: string | null;
}
class ReturnDto {
  @IsString() @MaxLength(64) serial: string;
  @IsBoolean() faulty: boolean;
  @IsOptional() @IsString() @MaxLength(255) note?: string | null;
}
class AdjustDto {
  @IsNumber() change: number;
  @IsString() @Length(3, 255) note: string;
}
class SerialQueryDto extends PageDto {
  @IsOptional() @IsString() itemId?: string;
  @IsOptional() @IsIn(['IN_STOCK', 'ASSIGNED', 'FAULTY', 'RETIRED']) status?: string;
  @IsOptional() @IsString() customerId?: string;
}
class MovementQueryDto extends PageDto {
  @IsOptional() @IsString() itemId?: string;
  @IsOptional() @IsString() customerId?: string;
  @IsOptional() @IsString() installationId?: string;
}
class IncidentDto {
  @IsString() @Length(3, 255) title: string;
  @IsOptional() @IsString() routerId?: string | null;
  @IsOptional() @IsIn(['minor', 'major', 'critical']) severity?: string;
}
class NotifyDto {
  @IsOptional() @IsString() @MaxLength(80) area?: string | null;
}
class ReportDto {
  @IsString() from: string;
  @IsString() to: string;
  @IsOptional() @IsIn(['day', 'month']) groupBy: 'day' | 'month' = 'day';
}

@Controller()
export class OperationsController {
  constructor(
    private readonly tickets: TicketsService,
    private readonly installs: InstallationsService,
    private readonly inventory: InventoryService,
    private readonly incidents: IncidentsService,
    private readonly reports: ReportsService,
  ) {}

  // Tickets
  // Jobs
  @Get('jobs/mine') @RequirePermissions('tickets.write')
  myJobs(@CurrentUser() u: AuthUser) { return this.tickets.myJobs(u); }
  @Get('jobs/staff') @RequirePermissions('jobs.assign')
  jobStaff() { return this.tickets.assignableStaff(); }
  @Get('jobs/report') @RequirePermissions('jobs.assign')
  workReport(@Query() q: WorkReportQuery) { return this.tickets.workReport(q); }
  @Post('tickets/:id/accept') @HttpCode(200) @RequirePermissions('tickets.write')
  accept(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: JobStepDto, @Req() r: Request) { return this.tickets.accept(u, id, dto.remark?.trim() || null, ip(r)); }
  @Post('tickets/:id/decline') @HttpCode(200) @RequirePermissions('tickets.write')
  decline(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: JobStepDto, @Req() r: Request) { return this.tickets.decline(u, id, dto.remark ?? null, ip(r)); }
  @Post('tickets/:id/start') @HttpCode(200) @RequirePermissions('tickets.write')
  start(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: JobStepDto, @Req() r: Request) { return this.tickets.start(u, id, dto.remark?.trim() || null, ip(r)); }
  @Post('tickets/:id/complete') @HttpCode(200) @RequirePermissions('tickets.write')
  complete(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: JobStepDto, @Req() r: Request) { return this.tickets.complete(u, id, dto.remark ?? null, ip(r)); }
  @Post('tickets/:id/work-note') @HttpCode(200) @RequirePermissions('tickets.write')
  workNote(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: JobStepDto, @Req() r: Request) { return this.tickets.note(u, id, dto.remark ?? null, ip(r)); }
  @Post('tickets/:id/reopen') @HttpCode(200) @RequirePermissions('jobs.assign')
  reopen(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: JobStepDto, @Req() r: Request) { return this.tickets.reopen(u, id, dto.remark ?? null, ip(r)); }

  @Get('tickets') @RequirePermissions('tickets.read')
  ticketList(@CurrentUser() u: AuthUser, @Query() q: TicketQueryDto) { return this.tickets.list(u, q); }
  @Get('tickets/:id') @RequirePermissions('tickets.read')
  ticket(@Param('id') id: string) { return this.tickets.detail(id, 'staff'); }
  @Post('tickets') @RequirePermissions('tickets.write')
  ticketCreate(@CurrentUser() u: AuthUser, @Body() dto: CreateTicketDto, @Req() r: Request) { return this.tickets.create(u, dto, ip(r)); }
  @Post('tickets/:id/messages') @RequirePermissions('tickets.write')
  ticketReply(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: ReplyDto, @Req() r: Request) { return this.tickets.reply(u, id, dto.body, Boolean(dto.internal), ip(r)); }
  @Patch('tickets/:id') @RequirePermissions('tickets.write')
  ticketUpdate(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: UpdateTicketDto, @Req() r: Request) { return this.tickets.update(u, id, dto, ip(r)); }

  // Installations
  @Get('installations') @RequirePermissions('tickets.read')
  installList(@Query() q: InstallQueryDto) { return this.installs.list(q); }
  @Get('installations/:id') @RequirePermissions('tickets.read')
  install(@Param('id') id: string) { return this.installs.get(id); }
  @Post('installations') @RequirePermissions('tickets.write')
  installCreate(@CurrentUser() u: AuthUser, @Body() dto: CreateInstallDto, @Req() r: Request) { return this.installs.create(u, dto, ip(r)); }
  @Patch('installations/:id') @RequirePermissions('tickets.write')
  installUpdate(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: InstallDto, @Req() r: Request) { return this.installs.update(u, id, dto, ip(r)); }
  @Post('installations/:id/materials') @RequirePermissions('inventory.write')
  installMaterial(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: MaterialDto, @Req() r: Request) { return this.installs.issueMaterial(u, id, dto, ip(r)); }
  @Post('installations/:id/activate') @HttpCode(200) @RequirePermissions('customers.write')
  installActivate(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: ActivateDto, @Req() r: Request) { return this.installs.activate(u, id, dto.customerId, ip(r)); }

  // Inventory
  @Get('inventory/items') @RequirePermissions('inventory.read')
  items() { return this.inventory.items(); }
  @Post('inventory/items') @RequirePermissions('inventory.write')
  itemCreate(@CurrentUser() u: AuthUser, @Body() dto: ItemDto, @Req() r: Request) { return this.inventory.createItem(u, dto, ip(r)); }
  @Patch('inventory/items/:id') @RequirePermissions('inventory.write')
  itemUpdate(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: ItemUpdateDto, @Req() r: Request) { return this.inventory.updateItem(u, id, dto, ip(r)); }
  @Post('inventory/items/:id/adjust') @HttpCode(200) @RequirePermissions('inventory.write')
  adjust(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: AdjustDto, @Req() r: Request) { return this.inventory.adjust(u, id, dto.change, dto.note, ip(r)); }
  @Post('inventory/receive') @HttpCode(200) @RequirePermissions('inventory.write')
  receive(@CurrentUser() u: AuthUser, @Body() dto: ReceiveDto, @Req() r: Request) { return this.inventory.receive(u, dto, ip(r)); }
  @Post('inventory/issue') @HttpCode(200) @RequirePermissions('inventory.write')
  issue(@CurrentUser() u: AuthUser, @Body() dto: IssueDto, @Req() r: Request) { return this.inventory.issue(u, dto, ip(r)); }
  @Post('inventory/return') @HttpCode(200) @RequirePermissions('inventory.write')
  async ret(@CurrentUser() u: AuthUser, @Body() dto: ReturnDto, @Req() r: Request) {
    // A serial a customer holds (or staff picked up) comes back through "Receive in office"
    await this.inventory.assertCanReturn(u, dto.serial);
    return this.inventory.returnSerial(u, dto.serial, dto.faulty, dto.note ?? null, ip(r));
  }
  @Get('inventory/serials') @RequirePermissions('inventory.read')
  serials(@Query() q: SerialQueryDto) { return this.inventory.serials(q); }
  @Get('inventory/movements') @RequirePermissions('inventory.read')
  movements(@Query() q: MovementQueryDto) { return this.inventory.movements(q); }

  // Incidents
  @Get('incidents') @RequirePermissions('network.read')
  incidentList(@Query('state') state?: string) { return this.incidents.list(state === 'OPEN' || state === 'RESOLVED' ? state : undefined); }
  @Post('incidents') @RequirePermissions('network.write')
  incidentCreate(@CurrentUser() u: AuthUser, @Body() dto: IncidentDto, @Req() r: Request) { return this.incidents.createManual(u, dto, ip(r)); }
  @Post('incidents/:id/resolve') @HttpCode(200) @RequirePermissions('network.write')
  incidentResolve(@CurrentUser() u: AuthUser, @Param('id') id: string, @Req() r: Request) { return this.incidents.resolve(u, id, ip(r)); }
  @Post('incidents/:id/notify') @HttpCode(200) @RequirePermissions('network.write')
  incidentNotify(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: NotifyDto, @Req() r: Request) { return this.incidents.notifyAffected(u, id, dto.area ?? null, ip(r)); }

  /** LibreNMS / Zabbix post alerts here. The token in the URL is the only credential. */
  @Public() @Post('hooks/monitoring/:token') @HttpCode(200) @Throttle({ default: { limit: 120, ttl: 60_000 } })
  hook(@Param('token') token: string, @Body() body: Record<string, unknown>) {
    this.incidents.checkToken(token);
    return this.incidents.ingest(body ?? {});
  }

  // Reports
  @Get('reports/summary') @RequirePermissions('reports.read')
  report(@Query() q: ReportDto) { return this.reports.summary(q.from, q.to, q.groupBy); }
  @Get('reports/summary.csv') @RequirePermissions('reports.read') @Header('Content-Type', 'text/csv; charset=utf-8')
  async reportCsv(@Query() q: ReportDto, @Res({ passthrough: true }) res: Response) {
    res.setHeader('Content-Disposition', `attachment; filename="report-${q.from}-to-${q.to}.csv"`);
    return this.reports.csv(await this.reports.summary(q.from, q.to, q.groupBy));
  }
}

/** Customer side of support tickets. */
@Controller('portal/tickets')
@Audience('customer')
export class PortalTicketsController {
  constructor(private readonly tickets: TicketsService) {}

  private actor(u: AuthUser) {
    return { kind: 'customer' as const, id: u.id, label: u.label };
  }

  @Get() list(@CurrentUser() u: AuthUser) { return this.tickets.customerTickets(u.id); }
  @Get(':id') get(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.tickets.detail(id, 'customer', u.id); }
  @Post() @Throttle({ default: { limit: 5, ttl: 3_600_000 } })
  create(@CurrentUser() u: AuthUser, @Body() dto: PortalTicketDto, @Req() r: Request) {
    return this.tickets.create(this.actor(u), { ...dto, customerId: u.id, source: 'PORTAL' }, ip(r));
  }
  @Post(':id/messages') @Throttle({ default: { limit: 20, ttl: 3_600_000 } })
  reply(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: ReplyDto, @Req() r: Request) { return this.tickets.reply(this.actor(u), id, dto.body, false, ip(r)); }
}

@Module({
  imports: [BillingModule],
  controllers: [EquipmentController, FieldController, OperationsController, PortalTicketsController],
  providers: [EquipmentService, FieldService, TicketsService, InstallationsService, InventoryService, IncidentsService, ReportsService],
})
export class OperationsModule {}
