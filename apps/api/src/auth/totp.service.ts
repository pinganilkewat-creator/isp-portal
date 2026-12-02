import { Injectable } from '@nestjs/common';
import { authenticator } from 'otplib';
import QRCode from 'qrcode';

// Accept one 30-second step either side to tolerate small clock drift.
authenticator.options = { window: 1 };

@Injectable()
export class TotpService {
  generateSecret(): string {
    return authenticator.generateSecret();
  }

  async qrFor(accountLabel: string, secret: string) {
    const otpauthUrl = authenticator.keyuri(accountLabel, 'ISP Portal', secret);
    const qrDataUrl = await QRCode.toDataURL(otpauthUrl);
    return { otpauthUrl, qrDataUrl };
  }

  verify(code: string, secret: string): boolean {
    return authenticator.check(code.replace(/\s+/g, ''), secret);
  }
}
