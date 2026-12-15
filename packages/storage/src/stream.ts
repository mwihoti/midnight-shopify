/**
 * Stream helpers shared by the drivers.
 *
 * The byte ceiling is enforced HERE, inside the port, and not only by the caller: a liar in
 * `content-length` must not be able to force an unbounded read (design §3.4 step 3).
 */
import { storageError } from './port.js';
import type { SinkUploadBody } from './port.js';

/** Error raised when a stream or a body exceeds the ceiling it was read under. */
export function tooLarge(maxBytes: number): Error {
  return storageError('object_too_large', `object exceeds the ${maxBytes} byte ceiling`, {
    details: { maxBytes },
  });
}

/** Wrap a byte stream so reading past `maxBytes` fails instead of returning the extra bytes. */
export function limitReadable(
  source: ReadableStream<Uint8Array>,
  maxBytes: number,
): ReadableStream<Uint8Array> {
  const reader = source.getReader();
  let seen = 0;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const { done, value } = await reader.read();
      if (done) {
        controller.close();
        return;
      }
      seen += value.byteLength;
      if (seen > maxBytes) {
        await reader.cancel().catch(() => undefined);
        controller.error(tooLarge(maxBytes));
        return;
      }
      controller.enqueue(value);
    },
    async cancel(reason) {
      await reader.cancel(reason).catch(() => undefined);
    },
  });
}

/** Read a whole body into memory, refusing as soon as it passes `maxBytes`. */
export async function collectWithLimit(
  body: SinkUploadBody,
  maxBytes: number,
): Promise<Uint8Array> {
  if (body instanceof Uint8Array) {
    if (body.byteLength > maxBytes) throw tooLarge(maxBytes);
    return body;
  }
  const chunks: Uint8Array[] = [];
  let seen = 0;
  for await (const chunk of toAsyncIterable(body)) {
    seen += chunk.byteLength;
    if (seen > maxBytes) throw tooLarge(maxBytes);
    chunks.push(chunk);
  }
  const out = new Uint8Array(seen);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

/** Collect a `ReadableStream` (what `StoragePort.read` returns) into memory, under a ceiling. */
export async function collectStream(
  stream: ReadableStream<Uint8Array>,
  maxBytes: number,
): Promise<Uint8Array> {
  return collectWithLimit(stream, maxBytes);
}

function toAsyncIterable(
  body: AsyncIterable<Uint8Array> | ReadableStream<Uint8Array>,
): AsyncIterable<Uint8Array> {
  // Node's web `ReadableStream` is async-iterable and the DOM one is not; test the method, not the type.
  const candidate = body as { [Symbol.asyncIterator]?: unknown };
  if (typeof candidate[Symbol.asyncIterator] === 'function') {
    return body as AsyncIterable<Uint8Array>;
  }
  return readableToAsyncIterable(body as ReadableStream<Uint8Array>);
}

async function* readableToAsyncIterable(
  stream: ReadableStream<Uint8Array>,
): AsyncGenerator<Uint8Array> {
  const reader = stream.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      if (value !== undefined) yield value;
    }
  } finally {
    reader.releaseLock();
  }
}

/** A one-shot `ReadableStream` over bytes already in memory. */
export function readableFromBytes(bytes: Uint8Array): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
}
