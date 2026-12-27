/** Where a platform command writes its answer and its errors. */
export interface PlatformIO {
  out(line: string): void;
  err(line: string): void;
}
