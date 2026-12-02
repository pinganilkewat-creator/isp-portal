import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** Loads apps/api/.env into process.env (without overriding real env vars). */
function loadDotEnv() {
  const file = join(__dirname, '..', '..', '.env');
  if (!existsSync(file)) return;
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (!m || line.trimStart().startsWith('#')) continue;
    const [, key, raw] = m;
    const value = raw.replace(/^(['"])(.*)\1$/, '$2');
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

function required(name: string): string {
  const v = process.env[name];
  if (!v || v.startsWith('replace-with')) {
    throw new Error(`Environment variable ${name} is missing. See apps/api/.env.example.`);
  }
  return v;
}

export interface Env {
  nodeEnv: string;
  isProd: boolean;
  port: number;
  databaseUrl: string;
  jwtAccessSecret: string;
  encryptionKey: Buffer;
  corsOrigins: string[];
  trustProxy: boolean;
  /** Address routers use to reach FreeRADIUS (shown in router setup scripts). */
  radiusServerIp: string | null;
  /** When set, the API rewrites this WireGuard config file whenever tunnels change (see deploy/wireguard). */
  wireguardConfigPath: string | null;
  /** Run scheduled jobs (expiry, FUP). Turn off on all but one instance if you run several. */
  jobsEnabled: boolean;
  /** Time zone for "today" and "this month" in billing totals. */
  businessTimeZone: string;
  /** Public address of the API as customers' browsers reach it (gateway return URLs). */
  publicApiUrl: string;
  /** Customer portal address (where customers land after paying). */
  portalUrl: string;
  esewa: { enabled: boolean; mode: 'test' | 'live'; productCode: string; secretKey: string; formUrl: string; statusUrl: string };
  khalti: { enabled: boolean; mode: 'test' | 'live'; secretKey: string; apiUrl: string };
  /** GenieACS NBI (TR-069). Empty URL turns device features off. */
  genieacs: { enabled: boolean; url: string; username: string; password: string };
  sms: { provider: 'sparrow' | 'aakash' | 'log'; token: string; from: string; baseUrl: string };
  /** Secret in the monitoring webhook URL (LibreNMS / Zabbix). Empty turns the webhook off. */
  monitoringHookToken: string;
}

// Public eSewa UAT merchant (from eSewa's developer docs), used only in test mode when nothing else is set.
const ESEWA_UAT = { productCode: 'EPAYTEST', secretKey: '8gBm/:&EnhH.1/q' };

let cached: Env | undefined;

export function env(): Env {
  if (cached) return cached;
  loadDotEnv();
  const encryptionKey = Buffer.from(required('APP_ENCRYPTION_KEY'), 'base64');
  if (encryptionKey.length !== 32) {
    throw new Error('APP_ENCRYPTION_KEY must be 32 bytes, base64-encoded.');
  }
  const nodeEnv = process.env.NODE_ENV ?? 'development';
  const esewaMode = process.env.ESEWA_MODE === 'live' ? 'live' : 'test';
  const khaltiMode = process.env.KHALTI_MODE === 'live' ? 'live' : 'test';
  const portalUrl = (process.env.PORTAL_URL || 'http://localhost:5174').replace(/\/$/, '');
  if (esewaMode === 'live' && (!process.env.ESEWA_PRODUCT_CODE || !process.env.ESEWA_SECRET_KEY)) {
    throw new Error('ESEWA_MODE=live needs ESEWA_PRODUCT_CODE and ESEWA_SECRET_KEY');
  }
  cached = {
    nodeEnv,
    isProd: nodeEnv === 'production',
    port: Number(process.env.PORT ?? 3000),
    databaseUrl: required('DATABASE_URL'),
    jwtAccessSecret: required('JWT_ACCESS_SECRET'),
    encryptionKey,
    corsOrigins: (process.env.CORS_ORIGINS ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    trustProxy: process.env.TRUST_PROXY === '1',
    radiusServerIp: process.env.RADIUS_SERVER_IP || null,
    wireguardConfigPath: process.env.WIREGUARD_CONFIG_PATH || null,
    jobsEnabled: process.env.JOBS_ENABLED !== '0',
    businessTimeZone: process.env.BUSINESS_TIME_ZONE || 'Asia/Kathmandu',
    publicApiUrl: (process.env.PUBLIC_API_URL || portalUrl).replace(/\/$/, ''),
    portalUrl,
    esewa: {
      enabled: process.env.ESEWA_ENABLED === '1',
      mode: esewaMode,
      productCode: process.env.ESEWA_PRODUCT_CODE || ESEWA_UAT.productCode,
      secretKey: process.env.ESEWA_SECRET_KEY || ESEWA_UAT.secretKey,
      formUrl:
        process.env.ESEWA_FORM_URL ||
        (esewaMode === 'live' ? 'https://epay.esewa.com.np/api/epay/main/v2/form' : 'https://rc-epay.esewa.com.np/api/epay/main/v2/form'),
      statusUrl:
        process.env.ESEWA_STATUS_URL ||
        (esewaMode === 'live' ? 'https://esewa.com.np/api/epay/transaction/status/' : 'https://rc.esewa.com.np/api/epay/transaction/status/'),
    },
    khalti: {
      enabled: process.env.KHALTI_ENABLED === '1' && Boolean(process.env.KHALTI_SECRET_KEY),
      mode: khaltiMode,
      secretKey: process.env.KHALTI_SECRET_KEY || '',
      apiUrl: (process.env.KHALTI_API_URL || (khaltiMode === 'live' ? 'https://khalti.com/api/v2/' : 'https://dev.khalti.com/api/v2/')).replace(/\/?$/, '/'),
    },
    sms: {
      provider: (['sparrow', 'aakash'].includes(process.env.SMS_PROVIDER ?? '') ? process.env.SMS_PROVIDER : 'log') as 'sparrow' | 'aakash' | 'log',
      token: process.env.SMS_TOKEN || '',
      from: process.env.SMS_FROM || '',
      baseUrl: (process.env.SMS_API_URL || (process.env.SMS_PROVIDER === 'aakash' ? 'https://sms.aakashsms.com/' : 'https://api.sparrowsms.com/v2/')).replace(/\/?$/, '/'),
    },
    monitoringHookToken: process.env.MONITORING_HOOK_TOKEN || '',
    genieacs: {
      enabled: Boolean(process.env.GENIEACS_NBI_URL),
      url: process.env.GENIEACS_NBI_URL || '',
      username: process.env.GENIEACS_NBI_USERNAME || '',
      password: process.env.GENIEACS_NBI_PASSWORD || '',
    },
  };
  return cached;
}
