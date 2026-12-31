// Browser timers have a signed 32-bit millisecond limit. Longer waits must be
// split into intervals and checked again before starting the requested work.
const maximumDelay = 2 ** 31 - 1;

export function scheduleAt(deadline: number, callback: () => void) {
  let active = true;
  let timer: ReturnType<typeof setTimeout>;
  function queue() {
    const remaining = Math.max(0, Math.ceil(deadline - Date.now()));
    timer = setTimeout(wake, Math.min(maximumDelay, remaining));
  }
  function wake() {
    if (!active) return;
    if (Date.now() < deadline) {
      queue();
      return;
    }
    active = false;
    callback();
  }
  queue();
  return () => {
    active = false;
    clearTimeout(timer);
  };
}
