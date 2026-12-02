import { Injectable, Logger, OnModuleInit, ServiceUnavailableException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { decrypt, encrypt } from '../common/crypto';
import { env } from '../config/env';
import { GenieAcsClient } from '../lib/genieacs/client';
import { PrismaService } from '../prisma/prisma.service';

export const ACS_CONNECTION_KEY = 'acs.connection';
interface StoredConnection {
  url: string;
  username: string;
  passwordEnc: string | null;
}

/**
 * Hands out the GenieACS NBI client, or explains that device features are switched off.
 * The connection set in the portal (Devices → Settings) wins over GENIEACS_NBI_URL in .env.
 */
@Injectable()
export class AcsService implements OnModuleInit {
  private readonly log = new Logger(AcsService.name);
  private client: GenieAcsClient | null = null;
  private stored: StoredConnection | null = null;

  constructor(private readonly prisma: PrismaService) {}

  async onModuleInit() {
    await this.reload().catch((e) => this.log.warn(`GenieACS connection not loaded: ${(e as Error).message}`));
  }

  async reload() {
    const row = await this.prisma.setting.findUnique({ where: { key: ACS_CONNECTION_KEY } });
    this.stored = (row?.value as StoredConnection | undefined)?.url ? (row!.value as unknown as StoredConnection) : null;
    this.client = null;
  }

  /** The connection in use (password not included). */
  connection(): { url: string; username: string; passwordSet: boolean; fromEnv: boolean } {
    if (this.stored) return { url: this.stored.url, username: this.stored.username, passwordSet: Boolean(this.stored.passwordEnc), fromEnv: false };
    const cfg = env().genieacs;
    return { url: cfg.url, username: cfg.username, passwordSet: Boolean(cfg.password), fromEnv: true };
  }

  get enabled(): boolean {
    return Boolean(this.stored?.url || env().genieacs.enabled);
  }

  get acs(): GenieAcsClient {
    if (!this.enabled) throw new ServiceUnavailableException('GenieACS is not configured: set the NBI URL under ONT devices → Settings');
    if (!this.client) {
      const c = this.stored
        ? { url: this.stored.url, username: this.stored.username || undefined, password: this.stored.passwordEnc ? decrypt(this.stored.passwordEnc) : undefined }
        : { url: env().genieacs.url, username: env().genieacs.username || undefined, password: env().genieacs.password || undefined };
      this.client = new GenieAcsClient(c);
    }
    return this.client;
  }

  /** A client for given settings, to test them before saving. */
  static clientFor(url: string, username?: string, password?: string) {
    return new GenieAcsClient({ url, username: username || undefined, password: password || undefined, timeoutMs: 8000 });
  }

  /** Saves the connection. An empty URL goes back to .env. password undefined keeps the saved one; '' clears it. */
  async save(input: { url: string; username: string; password?: string }, actorId: string) {
    if (!input.url) {
      await this.prisma.setting.deleteMany({ where: { key: ACS_CONNECTION_KEY } });
    } else {
      const passwordEnc = input.password === undefined ? (this.stored?.passwordEnc ?? null) : input.password ? encrypt(input.password) : null;
      const value = { url: input.url.replace(/\/$/, ''), username: input.username, passwordEnc } as unknown as Prisma.InputJsonValue;
      await this.prisma.setting.upsert({ where: { key: ACS_CONNECTION_KEY }, update: { value, updatedById: actorId }, create: { key: ACS_CONNECTION_KEY, value, updatedById: actorId } });
    }
    await this.reload();
  }

  /** The saved password, for testing a changed URL without retyping it. */
  savedPassword(): string | undefined {
    if (this.stored?.passwordEnc) return decrypt(this.stored.passwordEnc);
    return this.stored ? undefined : env().genieacs.password || undefined;
  }
}
