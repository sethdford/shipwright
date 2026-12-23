/**
 * Nine changes of three to seven files to one small shop, each in a right version and in one that breaks
 * a sentence of its issue. In three of them the bug is a file that the change forgot.
 */
import type { PlantedCase } from "../planted-cases";
import { LIMIT_CHANGES } from "./limits";
import { ORDER_CHANGES } from "./orders";
import { PARTNER_CHANGES } from "./partners";
import { STAFF_CHANGES } from "./staff";

export const LARGE_CASES: readonly PlantedCase[] = [
  ...ORDER_CHANGES,
  ...LIMIT_CHANGES,
  ...STAFF_CHANGES,
  ...PARTNER_CHANGES,
];
