export class PlatformApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly body: unknown,
  ) {
    super(message);
    this.name = "PlatformApiError";
  }
}

export interface RequestOptions {
  method?: string;
  token?: string;
  query?: Record<string, string | number | undefined>;
  json?: unknown;
  form?: Record<string, string>;
  headers?: Record<string, string>;
  fetch?: typeof fetch;
}

export async function api<T = any>(url: string, opts: RequestOptions = {}): Promise<T> {
  const u = new URL(url);
  for (const [k, v] of Object.entries(opts.query ?? {})) if (v !== undefined) u.searchParams.set(k, String(v));
  const headers: Record<string, string> = { ...opts.headers };
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  let body: string | undefined;
  if (opts.json !== undefined) {
    headers["content-type"] = "application/json; charset=UTF-8";
    body = JSON.stringify(opts.json);
  } else if (opts.form) {
    headers["content-type"] = "application/x-www-form-urlencoded";
    body = new URLSearchParams(opts.form).toString();
  }
  const res = await (opts.fetch ?? fetch)(u, { method: opts.method ?? (body ? "POST" : "GET"), headers, body });
  const text = await res.text();
  let data: any = text;
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    /* keep text */
  }
  // TikTok returns 200 with error.code != "ok" on failure.
  const tiktokError = data?.error?.code && data.error.code !== "ok";
  if (!res.ok || tiktokError) {
    const msg = data?.error?.message ?? data?.error_description ?? data?.error?.code ?? `HTTP ${res.status}`;
    throw new PlatformApiError(String(msg), res.status, data);
  }
  return data as T;
}
