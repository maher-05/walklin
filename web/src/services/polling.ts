/** Serial polling: one request at a time, abortable, with stale-response protection. */
export function poll(task: (signal: AbortSignal) => Promise<boolean | void>, onError: (error: unknown) => number | false | void, interval = 3000) {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  async function run() {
    let delay = interval;
    try {
      const again = await task(controller.signal);
      if (again === false) return;
    } catch (error) {
      if (controller.signal.aborted) return;
      const recovery = onError(error);
      if (recovery === false) return;
      delay = recovery ?? interval;
    }
    if (!controller.signal.aborted) timer = setTimeout(() => { void run(); }, delay);
  }
  void run();
  return () => { controller.abort(); clearTimeout(timer); };
}
