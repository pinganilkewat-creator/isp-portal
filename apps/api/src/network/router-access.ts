import type { Nas, Router } from '@prisma/client';
import { decrypt } from '../common/crypto';
import type { CoaTarget } from '../lib/radius/coa-client';
import type { RouterOsOptions } from '../lib/routeros/client';

export type RouterWithNas = Router & { nas: Nas | null };

export function hasApiAccess(r: Router): boolean {
  return Boolean(r.apiHost && r.apiUsername && r.apiPasswordEnc);
}

export function routerOsOptions(r: Router): RouterOsOptions {
  if (!hasApiAccess(r)) throw new Error(`Router ${r.name} has no API login configured`);
  return {
    host: r.apiHost!,
    port: r.apiPort,
    tls: r.apiTls,
    username: r.apiUsername!,
    password: decrypt(r.apiPasswordEnc!),
    timeoutMs: 8000,
  };
}

/** CoA/Disconnect packets go to the router's NAS address on its CoA port, signed with the RADIUS secret. */
export function coaTarget(r: RouterWithNas): CoaTarget | null {
  if (!r.nas?.secret) return null;
  return { host: r.nasIp, port: r.coaPort, secret: r.nas.secret };
}
