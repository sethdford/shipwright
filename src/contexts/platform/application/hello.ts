import { GREETING } from "../domain/greeting";

export function hello(version: string): string {
  return `${GREETING} (shipwright ${version})`;
}
