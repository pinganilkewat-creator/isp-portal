import { Module } from '@nestjs/common';
import { NetworkModule } from '../network/network.module';
import { BillingController } from './billing.controller';
import { BillingJobsService } from './billing-jobs.service';
import { BillingSettingsService } from './billing-settings.service';
import { BillingService } from './billing.service';
import { OnlinePaymentsService } from './online-payments.service';
import { ResellersService } from './resellers.service';
import { VouchersService } from './vouchers.service';
import { WalletsService } from './wallets.service';
import { WalletsController } from './wallets.controller';

@Module({
  imports: [NetworkModule],
  // Customer self-service billing is switched off: the portal has no Bill screen. PortalBillingController
  // (/portal/billing, /portal/payments/*, /portal/vouchers/redeem) and GatewayReturnController (eSewa/Khalti
  // return URLs) stay in billing.controller.ts; add them back here to turn online payments on again.
  controllers: [BillingController, WalletsController],
  providers: [BillingSettingsService, BillingService, OnlinePaymentsService, VouchersService, ResellersService, BillingJobsService, WalletsService],
  exports: [BillingService, WalletsService],
})
export class BillingModule {}
