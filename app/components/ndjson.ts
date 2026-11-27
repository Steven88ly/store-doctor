/**
 * Read an NDJSON response body line by line. Network chunks don't
 * respect line boundaries, so partial lines are buffered until their
 * newline arrives. Blank lines are skipped.
 */
export async function readNdjson(body: ReadableStream<Uint8Array>, onLine: (obj: unknown) => void): Promise<void> {
  const reader = body.getReader();
  const dec = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (value) buffer += dec.decode(value, { stream: true });
    let nl: number;
    while ((nl = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (line) onLine(JSON.parse(line));
    }
    if (done) break;
  }
  const rest = buffer.trim();
  if (rest) onLine(JSON.parse(rest));
}
