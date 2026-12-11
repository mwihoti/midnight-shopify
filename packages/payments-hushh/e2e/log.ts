// Evidence log for the localnet e2e run: compact, timestamped lines on stdout (the spike doc pastes them).

const started = Date.now();

const elapsed = () => `+${((Date.now() - started) / 1000).toFixed(1).padStart(6)}s`;

export function log(line: string): void {
  process.stdout.write(`[${elapsed()}] ${line}\n`);
}

export function fail(message: string): never {
  process.stderr.write(`[${elapsed()}] CHECK FAILED: ${message}\n`);
  throw new Error(`CHECK FAILED: ${message}`);
}

export function check(cond: unknown, message: string): void {
  if (!cond) fail(message);
  log(`  check ok: ${message}`);
}

/** Run one step, logging its duration; the step's own exception ends the run. */
export async function step<T>(label: string, fn: () => Promise<T>): Promise<T> {
  const t0 = Date.now();
  log(`${label} ...`);
  const result = await fn();
  log(`${label} ok (${((Date.now() - t0) / 1000).toFixed(1)}s)`);
  return result;
}

export const seconds = (ms: number) => `${(ms / 1000).toFixed(1)}s`;
