/**
 * Minimal client for the GenieACS 1.2 NBI (northbound interface, default port 7557).
 * Behaviour checked against a real GenieACS 1.2.16:
 *  - device ids can contain "%" (GenieACS escapes "-" in product classes as %2D), so ids are
 *    URL-encoded again in paths;
 *  - POST /devices/:id/tasks?connection_request returns 200 when the device ran the task during
 *    the connection request, 202 when it was only queued for the next contact.
 */

export interface AcsConfig {
  url: string;
  username?: string;
  password?: string;
  timeoutMs?: number;
}

export class AcsError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'AcsError';
  }
}

export type AcsTask =
  | { name: 'reboot' }
  | { name: 'factoryReset' }
  | { name: 'refreshObject'; objectName: string }
  | { name: 'getParameterValues'; parameterNames: string[] }
  | { name: 'setParameterValues'; parameterValues: [string, string | number | boolean, string?][] }
  | { name: 'download'; file: string; fileType?: string }
  | { name: 'addObject'; objectName: string }
  | { name: 'deleteObject'; objectName: string };

export interface AcsFault {
  _id: string;
  device: string;
  channel: string;
  code: string;
  message: string;
  timestamp: string;
  retries?: number;
  detail?: unknown;
}

export interface AcsFile {
  _id: string;
  length: number;
  uploadDate?: string;
  metadata?: { fileType?: string; oui?: string; productClass?: string; version?: string };
}

export class GenieAcsClient {
  constructor(private readonly cfg: AcsConfig) {}

  private async req(method: string, path: string, opts: { body?: string | Uint8Array; json?: unknown; headers?: Record<string, string>; timeoutMs?: number } = {}) {
    const headers: Record<string, string> = { Accept: 'application/json', ...(opts.headers ?? {}) };
    if (this.cfg.username) headers.Authorization = `Basic ${Buffer.from(`${this.cfg.username}:${this.cfg.password ?? ''}`).toString('base64')}`;
    let body: string | Uint8Array | undefined = opts.body;
    if (opts.json !== undefined) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(opts.json);
    }
    let res: Response;
    try {
      res = await fetch(this.cfg.url.replace(/\/$/, '') + path, { method, headers, body, signal: AbortSignal.timeout(opts.timeoutMs ?? this.cfg.timeoutMs ?? 15_000) });
    } catch (e) {
      throw new AcsError(`Can't reach GenieACS (${(e as Error).message})`);
    }
    if (res.status >= 400) {
      const text = await res.text().catch(() => '');
      throw new AcsError(`GenieACS ${method} ${path.split('?')[0]} failed: ${res.status} ${text.slice(0, 200)}`, res.status);
    }
    return res;
  }

  private static dev(id: string) {
    return encodeURIComponent(id);
  }

  async listDevices(query: Record<string, unknown>, projection: string[], skip = 0, limit = 200): Promise<Record<string, unknown>[]> {
    const p = new URLSearchParams({ query: JSON.stringify(query), projection: projection.join(','), skip: String(skip), limit: String(limit) });
    const res = await this.req('GET', `/devices/?${p}`);
    return (await res.json()) as Record<string, unknown>[];
  }

  async getDevice(id: string, projection?: string[]): Promise<Record<string, unknown> | null> {
    const p = new URLSearchParams({ query: JSON.stringify({ _id: id }) });
    if (projection?.length) p.set('projection', projection.join(','));
    const res = await this.req('GET', `/devices/?${p}`);
    const rows = (await res.json()) as Record<string, unknown>[];
    return rows[0] ?? null;
  }

  /** Creates a task. With `connectionRequest`, GenieACS pokes the device and waits up to `timeoutMs` for it. */
  async createTask(deviceId: string, task: AcsTask, opts: { connectionRequest?: boolean; timeoutMs?: number } = {}): Promise<{ done: boolean; taskId: string | null }> {
    const q = new URLSearchParams();
    if (opts.connectionRequest !== false) {
      q.set('timeout', String(opts.timeoutMs ?? 10_000));
      q.set('connection_request', '');
    }
    const res = await this.req('POST', `/devices/${GenieAcsClient.dev(deviceId)}/tasks?${q}`.replace('connection_request=', 'connection_request'), {
      json: task,
      timeoutMs: (opts.timeoutMs ?? 10_000) + 10_000,
    });
    const body = (await res.json().catch(() => ({}))) as { _id?: string };
    return { done: res.status === 200, taskId: body._id ?? null };
  }

  async pendingTasks(deviceId: string): Promise<{ _id: string; name: string; timestamp: string }[]> {
    const res = await this.req('GET', `/tasks/?${new URLSearchParams({ query: JSON.stringify({ device: deviceId }) })}`);
    return (await res.json()) as { _id: string; name: string; timestamp: string }[];
  }

  async faults(deviceId?: string): Promise<AcsFault[]> {
    const res = await this.req('GET', `/faults/?${new URLSearchParams({ query: JSON.stringify(deviceId ? { device: deviceId } : {}) })}`);
    return (await res.json()) as AcsFault[];
  }

  async deleteFault(faultId: string) {
    await this.req('DELETE', `/faults/${encodeURIComponent(faultId)}`);
  }

  async putProvision(name: string, script: string) {
    await this.req('PUT', `/provisions/${encodeURIComponent(name)}`, { body: script, headers: { 'Content-Type': 'application/javascript' } });
  }

  async deleteProvision(name: string) {
    await this.req('DELETE', `/provisions/${encodeURIComponent(name)}`).catch((e) => {
      if ((e as AcsError).status !== 404) throw e;
    });
  }

  async putPreset(name: string, preset: { weight: number; channel?: string; events: Record<string, boolean>; precondition: string; configurations: unknown[] }) {
    await this.req('PUT', `/presets/${encodeURIComponent(name)}`, { json: { channel: '', ...preset } });
  }

  async deletePreset(name: string) {
    await this.req('DELETE', `/presets/${encodeURIComponent(name)}`).catch((e) => {
      if ((e as AcsError).status !== 404) throw e;
    });
  }

  async listFiles(): Promise<AcsFile[]> {
    const res = await this.req('GET', '/files/');
    return (await res.json()) as AcsFile[];
  }

  async uploadFile(name: string, data: Buffer, meta: { fileType: string; oui?: string; productClass?: string; version?: string }) {
    const headers: Record<string, string> = { fileType: meta.fileType, 'Content-Type': 'application/octet-stream' };
    if (meta.oui) headers.oui = meta.oui;
    if (meta.productClass) headers.productClass = meta.productClass;
    if (meta.version) headers.version = meta.version;
    await this.req('PUT', `/files/${encodeURIComponent(name)}`, { body: new Uint8Array(data), headers, timeoutMs: 120_000 });
  }

  async deleteFile(name: string) {
    await this.req('DELETE', `/files/${encodeURIComponent(name)}`);
  }

  async deleteTask(taskId: string) {
    await this.req('DELETE', `/tasks/${encodeURIComponent(taskId)}`).catch((e) => {
      if ((e as AcsError).status !== 404) throw e;
    });
  }

  async addTag(deviceId: string, tag: string) {
    await this.req('POST', `/devices/${GenieAcsClient.dev(deviceId)}/tags/${encodeURIComponent(tag)}`);
  }

  async removeTag(deviceId: string, tag: string) {
    await this.req('DELETE', `/devices/${GenieAcsClient.dev(deviceId)}/tags/${encodeURIComponent(tag)}`);
  }

  async deleteDevice(deviceId: string) {
    await this.req('DELETE', `/devices/${GenieAcsClient.dev(deviceId)}`);
  }

  async listPresets(): Promise<Record<string, unknown>[]> {
    return (await (await this.req('GET', '/presets/')).json()) as Record<string, unknown>[];
  }

  async listProvisions(): Promise<{ _id: string; script: string }[]> {
    return (await (await this.req('GET', '/provisions/')).json()) as { _id: string; script: string }[];
  }

  /** Cheap reachability check: one device id. */
  async ping(): Promise<number> {
    const res = await this.req('GET', `/devices/?${new URLSearchParams({ projection: '_id', limit: '1' })}`);
    return ((await res.json()) as unknown[]).length;
  }
}
