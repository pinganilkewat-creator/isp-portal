export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  query?: Record<string, string | number | undefined | null>;
  /** 'text' returns the body as a string (CSV downloads); 'blob' returns { blob, filename } for file downloads. */
  responseType?: 'json' | 'text' | 'blob';
  /** Internal: set on the retry after a token refresh. */
  _retried?: boolean;
}

export interface ApiClient {
  request<T>(path: string, options?: RequestOptions): Promise<T>;
  get<T>(path: string, query?: RequestOptions['query']): Promise<T>;
  getText(path: string, query?: RequestOptions['query']): Promise<string>;
  post<T>(path: string, body?: unknown): Promise<T>;
  put<T>(path: string, body?: unknown): Promise<T>;
  patch<T>(path: string, body?: unknown): Promise<T>;
  /** Multipart upload (the body is sent as-is). */
  upload<T>(path: string, form: FormData): Promise<T>;
  /** Downloads a file and saves it in the browser with the server's file name. */
  download(path: string, query?: RequestOptions['query'], fallbackName?: string): Promise<{ filename: string; rows: number | null }>;
  setAccessToken(token: string | null): void;
  /** Uses the httpOnly refresh cookie to get a new access token. Resolves to the session or null. */
  refresh<TUser>(): Promise<{ accessToken: string; user: TUser } | null>;
}

export interface ApiClientOptions {
  baseUrl?: string;
  /** e.g. "/auth/staff/refresh" */
  refreshPath: string;
  onRefreshed?: (user: unknown) => void;
  onAuthLost?: () => void;
}

async function readError(res: Response): Promise<ApiError> {
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    /* not JSON */
  }
  const raw = (body as { message?: unknown } | null)?.message;
  const message = Array.isArray(raw) ? raw.join('. ') : typeof raw === 'string' ? raw : `Request failed (${res.status})`;
  return new ApiError(message, res.status, body);
}

export function createApiClient(opts: ApiClientOptions): ApiClient {
  const baseUrl = opts.baseUrl ?? '/api';
  let accessToken: string | null = null;
  let refreshing: Promise<{ accessToken: string; user: unknown } | null> | null = null;

  async function doRefresh() {
    const res = await fetch(baseUrl + opts.refreshPath, { method: 'POST', credentials: 'same-origin' });
    if (!res.ok) return null;
    const data = (await res.json()) as { accessToken: string; user: unknown };
    accessToken = data.accessToken;
    opts.onRefreshed?.(data.user);
    return data;
  }

  function refresh<TUser>() {
    // Share one in-flight refresh between concurrent callers: the server rotates
    // the refresh token, so a second parallel call would present a used token.
    refreshing ??= doRefresh().finally(() => {
      refreshing = null;
    });
    return refreshing as Promise<{ accessToken: string; user: TUser } | null>;
  }

  async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
    const url = new URL(baseUrl + path, window.location.origin);
    for (const [k, v] of Object.entries(options.query ?? {})) {
      if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
    }
    const headers: Record<string, string> = { Accept: options.responseType === 'text' ? 'text/csv, text/plain, */*' : 'application/json' };
    const isForm = typeof FormData !== 'undefined' && options.body instanceof FormData;
    if (options.body !== undefined && !isForm) headers['Content-Type'] = 'application/json';
    if (accessToken) headers.Authorization = `Bearer ${accessToken}`;

    const res = await fetch(url, {
      method: options.method ?? 'GET',
      headers,
      credentials: 'same-origin',
      body: options.body === undefined ? undefined : isForm ? (options.body as FormData) : JSON.stringify(options.body),
    });

    if (res.status === 401 && !options._retried && accessToken) {
      const session = await refresh();
      if (session) return request<T>(path, { ...options, _retried: true });
      accessToken = null;
      opts.onAuthLost?.();
    }
    if (!res.ok) throw await readError(res);
    if (res.status === 204) return undefined as T;
    if (options.responseType === 'text') return (await res.text()) as T;
    if (options.responseType === 'blob') {
      const cd = res.headers.get('Content-Disposition') ?? '';
      const filename = /filename="?([^";]+)"?/.exec(cd)?.[1] ?? 'download';
      const rows = res.headers.get('X-Row-Count');
      return { blob: await res.blob(), filename, rows: rows === null ? null : Number(rows) } as T;
    }
    return (await res.json()) as T;
  }

  return {
    request,
    get: (path, query) => request(path, { query }),
    getText: (path, query) => request<string>(path, { query, responseType: 'text' }),
    post: (path, body) => request(path, { method: 'POST', body }),
    put: (path, body) => request(path, { method: 'PUT', body }),
    patch: (path, body) => request(path, { method: 'PATCH', body }),
    upload: (path, form) => request(path, { method: 'POST', body: form }),
    download: async (path, query, fallbackName) => {
      const r = await request<{ blob: Blob; filename: string; rows: number | null }>(path, { query, responseType: 'blob' });
      const url = URL.createObjectURL(r.blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = r.filename === 'download' && fallbackName ? fallbackName : r.filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      return { filename: a.download, rows: r.rows };
    },
    setAccessToken: (t) => {
      accessToken = t;
    },
    refresh,
  };
}
