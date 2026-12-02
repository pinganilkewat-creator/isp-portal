import { PlanScheduleController, PlanScheduleService } from './plan-schedule';
import { Module } from '@nestjs/common';
import { CustomerBulkController, CustomerBulkService } from './customer-bulk';
import { CustomersController, CustomersService } from './customers';
import { IpPoolsController, IpPoolsService } from './ip-pools';
import { NetworkJobsService } from './network-jobs.service';
import { PlansController, PlansService } from './plans';
import { PortalController, PortalService } from './portal';
import { RadiusSyncService } from './radius-sync.service';
import { RoutersController, RoutersService } from './routers';
import { RouterWireGuardController, WireGuardController, WireGuardService } from './wireguard';
import { SessionControlService } from './session-control.service';
import { SessionsController, SessionsService } from './sessions';

@Module({
  controllers: [PlanScheduleController, RoutersController, WireGuardController, RouterWireGuardController, PlansController, IpPoolsController, CustomerBulkController, CustomersController, SessionsController, PortalController],
  providers: [PlanScheduleService, 
    RadiusSyncService,
    SessionControlService,
    RoutersService,
    WireGuardService,
    PlansService,
    IpPoolsService,
    CustomersService,
    CustomerBulkService,
    SessionsService,
    PortalService,
    NetworkJobsService,
  ],
  exports: [RadiusSyncService, SessionControlService, CustomersService],
})
export class NetworkModule {}
