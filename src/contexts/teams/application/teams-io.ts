/** Where a teams command writes its answer and its errors. */
export interface TeamsIO {
  out(line: string): void;
  err(line: string): void;
}
