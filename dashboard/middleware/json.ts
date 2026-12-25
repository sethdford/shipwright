import { CORS_HEADERS } from "./constants.js";

/** Every JSON answer of the API. The allowed origin is added per request (services/request-guard.ts). */
export const jsonRes = (body: unknown, status = 200, headers: Readonly<Record<string, string>> = {}): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers, ...CORS_HEADERS },
  });
