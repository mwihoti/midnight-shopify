import { describe, expect, it } from 'vitest';

import { isStorageError } from './port.js';
import { collectStream, collectWithLimit, limitReadable, readableFromBytes } from './stream.js';

describe('collectWithLimit', () => {
  it('returns an in-memory body unchanged', async () => {
    const bytes = new Uint8Array([1, 2, 3]);
    expect(await collectWithLimit(bytes, 3)).toEqual(bytes);
  });

  it('refuses an in-memory body over the ceiling without copying it', async () => {
    await expect(collectWithLimit(new Uint8Array(4), 3)).rejects.toSatisfy((error) =>
      isStorageError(error, 'object_too_large'),
    );
  });

  it('joins chunks in order', async () => {
    async function* chunks(): AsyncGenerator<Uint8Array> {
      yield new Uint8Array([1, 2]);
      yield new Uint8Array([3]);
      yield new Uint8Array([4, 5]);
    }
    expect(await collectWithLimit(chunks(), 5)).toEqual(new Uint8Array([1, 2, 3, 4, 5]));
  });

  it('stops pulling as soon as the ceiling is passed', async () => {
    let pulled = 0;
    async function* endless(): AsyncGenerator<Uint8Array> {
      for (;;) {
        pulled += 1;
        yield new Uint8Array(2);
      }
    }
    await expect(collectWithLimit(endless(), 5)).rejects.toThrowError(/ceiling/);
    expect(pulled).toBe(3);
  });

  it('accepts a ReadableStream as well as an async iterable', async () => {
    expect(await collectStream(readableFromBytes(new Uint8Array([7, 8])), 2)).toEqual(
      new Uint8Array([7, 8]),
    );
  });
});

describe('limitReadable', () => {
  it('passes a stream within the ceiling through unchanged', async () => {
    const limited = limitReadable(readableFromBytes(new Uint8Array([1, 2, 3])), 3);
    expect(await collectStream(limited, 10)).toEqual(new Uint8Array([1, 2, 3]));
  });

  it('errors the stream, and cancels the source, past the ceiling', async () => {
    let cancelled = false;
    const source = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(2));
        controller.enqueue(new Uint8Array(2));
      },
      cancel() {
        cancelled = true;
      },
    });
    const limited = limitReadable(source, 3);
    await expect(collectStream(limited, 100)).rejects.toSatisfy((error) =>
      isStorageError(error, 'object_too_large'),
    );
    expect(cancelled).toBe(true);
  });
});
