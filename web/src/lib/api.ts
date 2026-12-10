// Thin fetch wrapper: JSON, the CSRF header, and one error shape.

export const API = '/api/v1';

export class ApiError extends Error {
  status: number;
  code: string;
  fields: Record<string, string>;
  data: Record<string, unknown>;

  constructor(status: number, code: string, message: string, fields: Record<string, string> = {}, data: Record<string, unknown> = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.fields = fields;
    this.data = data;
  }
}

/** Thrown when the server cannot be reached (offline, DNS, server down). */
export class NetworkError extends Error {}

export async function api<T = any>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(API + path, {
      method,
      credentials: 'same-origin',
      headers: {
        'X-Requested-With': 'note-me',
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch (err) {
    throw new NetworkError(err instanceof Error ? err.message : 'network');
  }
  const text = await res.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    // A proxy or captive portal answered with HTML: treat as unreachable.
    if (!res.ok) throw new NetworkError(`HTTP ${res.status}`);
  }
  if (!res.ok) {
    const e = data?.error ?? {};
    const { code, message, fields, ...rest } = e;
    if (res.status === 401) window.dispatchEvent(new Event('note-me:auth-lost'));
    if (res.status >= 502 && !code) throw new NetworkError(`HTTP ${res.status}`);
    throw new ApiError(res.status, code ?? 'INTERNAL', message ?? res.statusText, fields ?? {}, rest);
  }
  return data as T;
}
