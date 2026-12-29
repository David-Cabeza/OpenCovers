const CHUNK = 1024;

/** A body that counts what is read of it. It gives `total` bytes of spaces and then ends, or stays open with `hangs`. */
export function counted(total: number, { hangs = false } = {}) {
  let read = 0;
  const stream = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        if (read < total) {
          const size = Math.min(CHUNK, total - read);
          read += size;
          return controller.enqueue(new Uint8Array(size).fill(32));
        }
        if (hangs) return new Promise<void>(() => {});
        controller.close();
      },
    },
    { highWaterMark: 0 },
  );
  return { stream, read: () => read };
}

/** The status and code of an answer, or what the request is still doing after two seconds. */
export async function answerOf(response: Response | Promise<Response>): Promise<string> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<string>((resolve) => {
    timer = setTimeout(() => resolve("still waiting for the body"), 2_000);
  });
  const first = await Promise.race([response, late]);
  clearTimeout(timer);
  if (typeof first === "string") return first;
  const text = await first.text();
  const code = text.startsWith("{") ? JSON.parse(text).code : undefined;
  return code ? `${first.status} ${code}` : String(first.status);
}
