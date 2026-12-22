/**
 * Orders strings by code unit: the same order on every machine and in every locale. Hashes,
 * idempotency keys and generated files depend on that, so they must not use `localeCompare`.
 */
export function byCodeUnit(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}
