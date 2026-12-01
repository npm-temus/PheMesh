/**
 * A response body as text with its byte length, or null once it is longer than `maxBytes`.
 * Read through the stream and abandoned at the limit: `response.text()` buffers the whole body
 * first, so a server that never stopped sending could be pulled from for as long as the timeout
 * allowed before any check ran.
 */
export async function readCapped(response: Response, maxBytes: number): Promise<{ text: string; bytes: number } | null> {
  const reader = response.body?.getReader();
  if (reader === undefined) {
    const text = await response.text();
    const bytes = new TextEncoder().encode(text).byteLength;
    return bytes > maxBytes ? null : { text, bytes };
  }
  const chunks: Uint8Array[] = [];
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    received += value.byteLength;
    if (received > maxBytes) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(received);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { text: new TextDecoder().decode(bytes), bytes: received };
}
