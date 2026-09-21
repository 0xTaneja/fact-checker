export function eventStream(
  run: (send: (event: string, value: unknown) => void) => Promise<void>,
) {
  const encoder = new TextEncoder();
  let open = true;
  const stream = new ReadableStream({
    async start(controller) {
      const send = (event: string, value: unknown) => {
        if (!open) return;
        try {
          controller.enqueue(
            encoder.encode(
              `event: ${event}\ndata: ${JSON.stringify(value)}\n\n`,
            ),
          );
        } catch {
          open = false;
        }
      };
      const heartbeat = setInterval(() => {
        if (open) {
          try {
            controller.enqueue(encoder.encode(": heartbeat\n\n"));
          } catch {
            open = false;
          }
        }
      }, 15000);
      try {
        await run(send);
      } catch (e) {
        send("failed", {
          error: e instanceof Error ? e.message : "The check failed.",
        });
      } finally {
        clearInterval(heartbeat);
        if (open) {
          open = false;
          controller.close();
        }
      }
    },
    cancel() {
      open = false;
    },
  });
  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "private, no-store, no-transform",
      "X-Accel-Buffering": "no",
      "X-Robots-Tag": "noindex",
    },
  });
}
