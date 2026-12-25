// Shared constants and configuration
// Never "*": Access-Control-Allow-Origin is set per request for allowlisted origins only
// (services/request-guard.ts withCors).
export const CORS_HEADERS = {
  "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, X-Shipwright-Token, Authorization, A2A-Version",
};
