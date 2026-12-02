/** Notifications center: gateways, bulk messages, in-app messages and announcements. */
import type { CustomerTab } from './customer-import';
import type { MessageLanguage } from './operations';

export type MessageChannel = 'SMS' | 'EMAIL' | 'TELEGRAM' | 'INAPP';

/** Gateway settings as shown to staff. Secrets are never sent back: only whether one is saved. */
export interface GatewaySettings {
  sms: {
    provider: 'aakash' | 'sparrow' | 'log';
    tokenSet: boolean;
    /** Sparrow sender identity */
    from: string;
    /** Warn staff when the SMS credit drops below this (0 = never) */
    lowCreditWarn: number;
    /** Where the active settings come from */
    source: 'portal' | 'env';
  };
  email: {
    host: string;
    port: number;
    /** 'starttls' (587), 'tls' (465) or 'none' (25, local relays only) */
    security: 'starttls' | 'tls' | 'none';
    username: string;
    passwordSet: boolean;
    fromAddress: string;
    fromName: string;
  };
  telegram: {
    tokenSet: boolean;
    chatId: string;
    /** Send staff alerts (router down, low credit…) here too */
    alerts: boolean;
    /** A short summary each morning: collections, renewals, broken promises */
    dailySummary: boolean;
  };
  monthlyReport: {
    enabled: boolean;
    /** Up to 5 addresses; empty = the ISP's contact e-mail */
    to: string[];
    lastSentMonth: string | null;
  };
}

/** What staff send when saving: secrets only when changed (empty string clears, undefined keeps). */
export interface GatewaySettingsInput {
  sms?: { provider?: 'aakash' | 'sparrow' | 'log'; token?: string; from?: string; lowCreditWarn?: number };
  email?: { host?: string; port?: number; security?: 'starttls' | 'tls' | 'none'; username?: string; password?: string; fromAddress?: string; fromName?: string };
  telegram?: { token?: string; chatId?: string; alerts?: boolean; dailySummary?: boolean };
  monthlyReport?: { enabled?: boolean; to?: string[] };
}

export interface GatewayStatusDto {
  sms: { configured: boolean; provider: string; credits: string | null; lowCredit: boolean };
  email: { configured: boolean };
  telegram: { configured: boolean };
}

/** Who a bulk message goes to. */
export interface AudienceFilter {
  /** Customer list tab (all, online, offline, ending, expired, suspended, unpaid) */
  tab?: CustomerTab;
  planId?: string;
  branchId?: string;
  resellerId?: string;
  /** Free-text search like the customers list (name, username, address…) */
  q?: string;
  /** Exactly these customers (overrides the rest) */
  customerIds?: string[];
}

export interface BroadcastInput {
  title: string;
  /** English text (placeholders allowed: {name} {username} {plan} {expiry} {days} {company}) */
  text: string;
  textNe?: string;
  language: MessageLanguage;
  channels: ('SMS' | 'INAPP')[];
  audience: AudienceFilter;
  /** Hold SMS during quiet hours and send them in the morning */
  respectQuietHours?: boolean;
}

export interface BroadcastPreview {
  recipients: number;
  /** With a valid mobile number (SMS goes only to these) */
  withMobile: number;
  sample: { name: string; text: string }[];
  /** SMS parts per message for the sample and the total estimate */
  partsEach: number;
  partsTotal: number;
  credits: string | null;
}

export type BroadcastStatus = 'QUEUED' | 'RUNNING' | 'DONE' | 'CANCELLED';

export interface BroadcastDto {
  id: string;
  title: string;
  text: string;
  channels: string[];
  audienceLabel: string;
  total: number;
  sent: number;
  failed: number;
  skipped: number;
  status: BroadcastStatus;
  byName: string | null;
  createdAt: string;
  finishedAt: string | null;
}

/** A message in the customer portal's Messages. */
export interface CustomerMessageDto {
  id: string;
  title: string;
  body: string;
  kind: 'EVENT' | 'BROADCAST' | 'ANNOUNCEMENT';
  readAt: string | null;
  createdAt: string;
}

export interface AnnouncementInput {
  title: string;
  body: string;
  /** Show from / until (ISO). Empty start = now, empty end = until removed. */
  startsAt?: string | null;
  endsAt?: string | null;
  audience: Pick<AudienceFilter, 'planId' | 'branchId' | 'resellerId'>;
  /** Pin as a banner on the portal home */
  banner: boolean;
}

export interface AnnouncementDto extends AnnouncementInput {
  id: string;
  audienceLabel: string;
  active: boolean;
  byName: string | null;
  createdAt: string;
}

/** Unified log row (SMS, e-mail, Telegram, in-app). */
export interface MessageLogDto {
  id: string;
  channel: MessageChannel;
  to: string;
  body: string;
  purpose: string;
  status: 'SENT' | 'FAILED' | 'SKIPPED' | 'PENDING' | 'DISCARDED';
  provider: string;
  error: string | null;
  customerId: string | null;
  customerName: string | null;
  createdAt: string;
}

export interface MonthlyReportData {
  /** e.g. "Mangsir 2083" */
  monthLabel: string;
  from: string;
  to: string;
  company: string;
  collected: string;
  payments: number;
  byMethod: { method: string; amount: string }[];
  renewals: number;
  newCustomers: number;
  lostCustomers: number;
  activeAtEnd: number;
  outstanding: { bucket: string; amount: string; customers: number }[];
  staff: { name: string; collected: string; payments: number }[];
  promises: { made: number; kept: number; broken: number; pending: string };
}

/** An SMS prepared by the system and waiting for staff to press Send. */
export interface PendingSmsDto {
  id: string;
  event: string;
  eventTitle: string;
  text: string;
  /** The customer's registered mobile right now (null = none) */
  phone: string | null;
  customer: { id: string; code: string; fullName: string; pppoeUsername: string; branchName: string | null };
  /** What the customer looks like now, so staff can judge whether to send */
  now: { daysLeft: number | null; due: string; status: string };
  createdAt: string;
}
