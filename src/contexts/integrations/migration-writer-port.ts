/**
 * Shipwright v16.0 Pack 5 (ADR-0041): F10-Enforced Database Migration Writer Port.
 *
 * Every schema DDL mutation (applyMigration, rollbackMigration) requires a valid
 * FenceToken + IdempotencyKey so stale leases fail closed and retried migrations
 * never double-apply DDL.
 */
import type { DurabilityError, FenceToken, IdempotencyKey } from "../../shared/kernel/durability";
import type { Result } from "../../shared/kernel/result";

export interface MigrationApplyInput {
  readonly migrationId: string;
  readonly database: string;
  readonly phase: "expand" | "backfill" | "contract";
  readonly statementCount: number;
  readonly dryRun?: boolean;
}

export interface MigrationReceipt {
  readonly migrationId: string;
  readonly database: string;
  readonly phase: string;
  readonly status: "applied" | "replayed" | "rolled_back";
  readonly appliedAt: string;
}

export interface MigrationWriter {
  applyMigration(
    fence: FenceToken,
    key: IdempotencyKey,
    input: MigrationApplyInput,
  ): Promise<Result<MigrationReceipt, DurabilityError>>;

  rollbackMigration(
    fence: FenceToken,
    key: IdempotencyKey,
    migrationId: string,
    database: string,
  ): Promise<Result<MigrationReceipt, DurabilityError>>;
}
