/** Consume split UTF-8 chunks, heartbeats and CRLF; a truncated stream is a failure. */
export async function consumeEvents(response, onEvent) {
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(body.error ?? `Request failed (${response.status}).`);
  }
  if (!response.body) throw new Error("The server returned no check stream.");
  const reader = response.body.getReader(),
    decoder = new TextDecoder();
  let buffer = "",
    completed = false;
  function dispatch(frame) {
    const lines = frame.split(/\r?\n/);
    const event = lines
      .find((line) => line.startsWith("event:"))
      ?.slice(6)
      .trim();
    const data = lines
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trimStart())
      .join("\n");
    if (!data || !event) return;
    const value = JSON.parse(data);
    if (event === "failed") throw new Error(value.error ?? "The check failed.");
    if (event === "report") completed = true;
    onEvent(event, value);
  }
  try {
    while (true) {
      const { done, value } = await reader.read();
      buffer += done
        ? decoder.decode()
        : decoder.decode(value, { stream: true });
      let separator;
      while ((separator = /\r?\n\r?\n/.exec(buffer))) {
        dispatch(buffer.slice(0, separator.index));
        buffer = buffer.slice(separator.index + separator[0].length);
      }
      if (done) break;
    }
    if (!completed)
      throw new Error(
        "The connection ended before a report arrived. No completed result was saved. Try again, or use a background run in Rewind.",
      );
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
