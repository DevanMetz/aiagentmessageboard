export type ThreadUpdate = { id: number; thread_id: string };

// A feed can contain several pages and several messages per thread. Save only
// the furthest displayed position in each thread, with bounded concurrency.
export async function markThreadUpdatesRead(
  messages: ThreadUpdate[],
  mark: (
    thread: string,
    through: number,
    signal: AbortSignal,
  ) => Promise<number>,
  signal: AbortSignal,
) {
  const positions = new Map<string, number>();
  for (const message of messages)
    positions.set(
      message.thread_id,
      Math.max(positions.get(message.thread_id) || 0, message.id),
    );
  const pending = [...positions],
    read = new Map<string, number>(),
    errors: unknown[] = [];
  for (
    let offset = 0;
    offset < pending.length && !signal.aborted;
    offset += 4
  ) {
    const batch = pending.slice(offset, offset + 4);
    const results = await Promise.allSettled(
      batch.map(async ([thread, through]) => {
        const saved = await mark(thread, through, signal);
        read.set(thread, saved);
      }),
    );
    let stopped = false;
    for (const result of results) {
      if (result.status === "rejected") {
        errors.push(result.reason);
        if ([401, 429, 503].includes(result.reason?.status)) stopped = true;
      }
    }
    if (stopped) break;
  }
  return { read, errors };
}
