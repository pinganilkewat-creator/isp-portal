/** Multi-bot Telegram routing: which bot posts which task to which group. */
export const TELEGRAM_TASKS = [
  { key: 'expiring_users', label: 'Expiring users', command: '/expiring', scheduled: true, hint: 'Accounts ending today and in the next 3 days' },
  { key: 'due_users', label: 'Due / unpaid users', command: '/due', scheduled: true, hint: 'Unpaid count, total NPR and the longest overdue' },
  { key: 'amount_collected', label: 'Amount collected', command: '/collected', scheduled: true, hint: "Today's collection: cash vs online, and by staff" },
  { key: 'power_high_users', label: 'Weak ONT signal (RX power)', command: '/powerhigh', scheduled: true, hint: 'ONTs with RX power at or below the threshold; also alerts when an ONT newly drops below it' },
  { key: 'nas_alerts', label: 'Router / NAS / network alerts', command: null, scheduled: false, hint: 'Devices going down and coming back, other staff alerts' },
  { key: 'acs_faults', label: 'ACS (TR-069) faults', command: '/faults', scheduled: true, hint: 'Unresolved GenieACS faults' },
  { key: 'equipment_recovery', label: 'Router / equipment recovery', command: '/recovery', scheduled: true, hint: 'Router to be collected (customer terminated, pickup job), picked up by staff, received in office; daily list of what is still out' },
  { key: 'support_tickets', label: 'Support tickets / jobs', command: '/tickets', scheduled: true, hint: 'Job assigned, accepted, completed; open tickets digest' },
] as const;
export type TelegramTaskKey = (typeof TELEGRAM_TASKS)[number]['key'];
export const TELEGRAM_TASK_KEYS = TELEGRAM_TASKS.map((t) => t.key) as TelegramTaskKey[];

export interface TelegramBotDto {
  id: string;
  name: string;
  botUsername: string | null;
  /** e.g. "1234…wxyz" — never the full token */
  tokenMasked: string;
  isActive: boolean;
  /** webhook | polling | off */
  mode: 'webhook' | 'polling' | 'off';
  lastError: string | null;
  rules: number;
  createdAt: string;
}

export interface NotificationRuleDto {
  taskKey: TelegramTaskKey;
  taskLabel: string;
  botId: string | null;
  botName: string | null;
  chatId: string;
  threadId: number | null;
  isEnabled: boolean;
  /** "HH:MM" Nepal time, or null for event-only */
  scheduleTime: string | null;
  powerThresholdDbm: number;
  lastRunAt: string | null;
}

export interface NotificationLogDto {
  id: string;
  taskKey: string;
  direction: 'outbound' | 'inbound_command';
  botId: string | null;
  botName: string | null;
  chatId: string | null;
  messageSummary: string;
  status: 'sent' | 'failed' | 'ignored';
  errorMessage: string | null;
  createdAt: string;
}

export interface TelegramOverview {
  bots: TelegramBotDto[];
  rules: NotificationRuleDto[];
  logs: NotificationLogDto[];
  /** Where Telegram sends updates: the public webhook URL, or null when long polling is used */
  webhookBase: string | null;
}
