// Low-level JSON HTTP helpers for dashboard REST endpoints (CSRF + fail-closed action gate).

import { assertCanAct, type GateOptions } from "./guard";

// The server rejects mutating requests that are not application/json (CSRF guard).
function withJsonContentType(options?: RequestInit): RequestInit | undefined {
  const method = (options?.method ?? "GET").toUpperCase();
  if (method === "GET" || method === "HEAD") return options;
  const headers = (options?.headers ?? {}) as Record<string, string>;
  if (Object.keys(headers).some((h) => h.toLowerCase() === "content-type")) {
    return options;
  }
  return {
    ...options,
    headers: { ...headers, "Content-Type": "application/json" },
  };
}

export async function request<T>(
  url: string,
  options?: RequestInit,
  gate?: GateOptions,
): Promise<T> {
  const method = (options?.method ?? "GET").toUpperCase();
  if (method !== "GET" && method !== "HEAD") assertCanAct(gate);
  const resp = await fetch(url, withJsonContentType(options));
  if (!resp.ok) {
    const body = await resp
      .json()
      .catch(() => ({ error: `HTTP ${resp.status}` }));
    // The status marks it as the server's answer (not a network failure or a blocked send).
    throw Object.assign(new Error(body.error || `HTTP ${resp.status}`), {
      status: resp.status,
    });
  }
  return resp.json();
}

export function post<T>(
  url: string,
  body?: unknown,
  gate?: GateOptions,
): Promise<T> {
  const opts: RequestInit = {
    method: "POST",
    headers: { "Content-Type": "application/json" },
  };
  if (body !== undefined) opts.body = JSON.stringify(body);
  return request<T>(url, opts, gate);
}

export function patch<T>(url: string, body: unknown): Promise<T> {
  return request<T>(url, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export function del<T>(url: string): Promise<T> {
  return request<T>(url, {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
  });
}
