/**
 * Shipwright v16.0 Pack 5 (ADR-0041): F10-Fenced MigrationWriter Adapter.
 *
 * Routes every DDL apply/rollback through Durability `SideEffects.begin`/`finish`
 * with FenceToken + IdempotencyKey enforcement.
 */
import type {
  MigrationApplyInput,
  MigrationReceipt,
  MigrationWriter,
} from "../../contexts/integrations";
import type {
  DurabilityError,
  FenceToken,
  IdempotencyKey,
  SideEffects,
} from "../../shared/kernel/durability";
import { err, ok, type Result } from "../../shared/kernel/result";

export interface MigrationExecutor {
  apply(input: MigrationApplyInput): Promise<void>;
  rollback(migrationId: string, database: string): Promise<void>;
}

function makeMigrationReceipt(
  migrationId: string,
  database: string,
  phase: string,
  status: MigrationReceipt["status"],
): MigrationReceipt {
  return { migrationId, database, phase, status, appliedAt: new Date().toISOString() };
}

export class FencedMigrationWriter implements MigrationWriter {
  constructor(
    private readonly sideEffects: SideEffects,
    private readonly executor: MigrationExecutor,
  ) {}

  async applyMigration(
    fence: FenceToken,
    key: IdempotencyKey,
    input: MigrationApplyInput,
  ): Promise<Result<MigrationReceipt, DurabilityError>> {
    const begun = await this.sideEffects.begin(fence, key);
    if (!begun.ok) return err(begun.error);
    if (begun.value.state === "done") {
      return ok(makeMigrationReceipt(input.migrationId, input.database, input.phase, "replayed"));
    }
    if (!input.dryRun) await this.executor.apply(input);
    const receipt = makeMigrationReceipt(input.migrationId, input.database, input.phase, "applied");
    const fin = await this.sideEffects.finish(fence, key, { ...receipt });
    if (!fin.ok) return err(fin.error);
    return ok(receipt);
  }

  async rollbackMigration(
    fence: FenceToken,
    key: IdempotencyKey,
    migrationId: string,
    database: string,
  ): Promise<Result<MigrationReceipt, DurabilityError>> {
    const begun = await this.sideEffects.begin(fence, key);
    if (!begun.ok) return err(begun.error);
    if (begun.value.state === "done") {
      return ok(makeMigrationReceipt(migrationId, database, "rollback", "replayed"));
    }
    await this.executor.rollback(migrationId, database);
    const receipt = makeMigrationReceipt(migrationId, database, "rollback", "rolled_back");
    const fin = await this.sideEffects.finish(fence, key, { ...receipt });
    if (!fin.ok) return err(fin.error);
    return ok(receipt);
  }
}
