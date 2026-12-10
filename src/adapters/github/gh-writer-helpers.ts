import { z } from "zod";
import type { DurabilityError, IdempotencyKey } from "../../shared/kernel/durability";
import type { AdapterError } from "../../shared/kernel/ports";

export const INCIDENT_LABEL = "shipwright:incident";
export const MAX_BODY_CHARS = 60_000;
export const MAX_TITLE_CHARS = 256;
export const OPEN_INCIDENT_LIMIT = 20;
export const STEWARD_REPO = "repos/{owner}/{repo}";
export const FULL_SHA = /^[0-9a-f]{40}$/;
export const BRANCH_NAME = /^(?!-)(?!.*\.\.)[A-Za-z0-9._/-]{1,200}$/;

export const idempotencyMarker = (key: IdempotencyKey): string =>
  `<!-- shipwright-idempotency-key: ${key} -->`;

const Author = z.object({ login: z.string() }).nullable().optional();
export const OpenIncident = z.object({
  number: z.number(),
  body: z.string().nullable(),
  author: Author,
  comments: z.array(z.object({ body: z.string(), author: Author })),
});
export type OpenIncident = z.infer<typeof OpenIncident>;

/** A marker counts only when written by the token's own login: anyone can paste a forged one. */
export const recorded = (incident: OpenIncident, marker: string, login: string): boolean =>
  (incident.author?.login === login && (incident.body ?? "").includes(marker)) ||
  incident.comments.some((c) => c.author?.login === login && c.body.includes(marker));

/** Trims the report body first so the marker, which is appended last, always survives. */
export const withMarker = (body: string, key: IdempotencyKey): string =>
  `${body.slice(0, MAX_BODY_CHARS)}\n\n${idempotencyMarker(key)}`;

export const labelMissing = (stderr: string): boolean =>
  /label.*not found|not found.*label|could not add label/i.test(stderr);

export const fenceError = (e: DurabilityError): AdapterError =>
  e.kind === "transient" || e.kind === "not_found"
    ? { kind: e.kind, message: e.message }
    : { kind: "failed", message: `${e.kind}: ${e.message}` };
