export class ScanBusyError extends Error {
  readonly code = "QUERY_BUSY";
  constructor() {
    super("Plot computation is busy. Try again shortly.");
  }
}
export class ScanTimeoutError extends Error {
  readonly code = "QUERY_TIMEOUT";
  constructor() {
    super("Plot computation exceeded its time limit.");
  }
}
export type ScanOptions = {
  signal?: AbortSignal;
  deadlineAt?: number;
};
export function checkScanAbort(options: ScanOptions): void {
  options.signal?.throwIfAborted();
  if (options.deadlineAt !== undefined && Date.now() >= options.deadlineAt)
    throw new ScanTimeoutError();
}
