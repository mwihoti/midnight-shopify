// Browser stand-in for Node's `assert`, aliased in vite.island.config.ts. Only what the dependency graph
// reaches (@subsquid/scale-codec via @midnightntwrk/wallet-sdk-address-format): `assert(cond, msg)` and
// `assert.strictEqual`. The rest throws loudly instead of silently passing.

export class AssertionError extends Error {
  override readonly name = 'AssertionError';
  readonly code = 'ERR_ASSERTION';
}

function fail(message: unknown, fallback: string): never {
  if (message instanceof Error) throw message;
  throw new AssertionError(typeof message === 'string' && message !== '' ? message : fallback);
}

function assert(condition: unknown, message?: unknown): asserts condition {
  if (!condition) fail(message, 'assertion failed');
}

function ok(condition: unknown, message?: unknown): asserts condition {
  assert(condition, message);
}

function strictEqual(actual: unknown, expected: unknown, message?: unknown): void {
  if (!Object.is(actual, expected)) {
    fail(message, `expected ${String(actual)} to strictly equal ${String(expected)}`);
  }
}

function notStrictEqual(actual: unknown, expected: unknown, message?: unknown): void {
  if (Object.is(actual, expected)) {
    fail(message, `expected ${String(actual)} to differ from ${String(expected)}`);
  }
}

function unsupported(name: string): (...args: unknown[]) => never {
  return () => {
    throw new AssertionError(`assert.${name} is not available in the Hushh island`);
  };
}

const shim = Object.assign(assert, {
  ok,
  strictEqual,
  notStrictEqual,
  equal: strictEqual,
  notEqual: notStrictEqual,
  fail: (message?: unknown): never => fail(message, 'assert.fail'),
  deepStrictEqual: unsupported('deepStrictEqual'),
  deepEqual: unsupported('deepEqual'),
  throws: unsupported('throws'),
  AssertionError,
});

export { assert, ok, strictEqual, notStrictEqual };
export default shim;
