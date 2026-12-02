import { Global, Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { env } from '../config/env';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { TokenService } from './token.service';
import { TotpService } from './totp.service';

@Global()
@Module({
  imports: [
    JwtModule.registerAsync({
      global: true,
      useFactory: () => ({ secret: env().jwtAccessSecret, signOptions: { issuer: 'isp-portal' }, verifyOptions: { issuer: 'isp-portal' } }),
    }),
  ],
  controllers: [AuthController],
  providers: [AuthService, TokenService, TotpService],
  exports: [TokenService],
})
export class AuthModule {}
