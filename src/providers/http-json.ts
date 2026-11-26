const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

/** GETs a JSON document with a size cap. Redirects and non-2xx statuses are errors. */
export async function getJson(url: URL, signal: AbortSignal): Promise<unknown> {
  const response = await fetch(url, {
    signal,
    redirect: 'error',
    headers: { accept: 'application/json' },
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`GET ${url.pathname} returned HTTP ${response.status}`);
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  // `response.body` is an async iterable of byte chunks in Node's fetch.
  const stream = response.body as AsyncIterable<Uint8Array> | null;
  for await (const chunk of stream ?? []) {
    size += chunk.byteLength;
    if (size > MAX_RESPONSE_BYTES) {
      throw new Error(`GET ${url.pathname} exceeded ${MAX_RESPONSE_BYTES} bytes`);
    }
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
}
