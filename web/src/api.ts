// Thin JSON client for the dashboard API. Throws Error(message) with the server's `error` text.
export async function api<T = unknown>(url: string, { method = 'GET', body }: { method?: string; body?: unknown } = {}): Promise<T> {
  const r = await fetch(url, {
    method,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await r.text();
  let j: unknown;
  try { j = text ? JSON.parse(text) : null; }
  catch { throw new Error(`${r.status} ${r.statusText} from ${url}`); }
  if (!r.ok) throw new Error((j as { error?: string } | null)?.error || r.statusText);
  return j as T;
}

export const post = <T = unknown>(url: string, body: unknown = {}) => api<T>(url, { method: 'POST', body });
export const put = <T = unknown>(url: string, body: unknown = {}) => api<T>(url, { method: 'PUT', body });

export const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));
