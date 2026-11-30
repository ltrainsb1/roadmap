import type { FastifyInstance } from 'fastify';

export interface ShutdownOptions {
  app: FastifyInstance;
  /** Run in order after the app has closed (database client, tracing). */
  closers: Array<() => Promise<void>>;
  timeoutMs: number;
  exit: (code: number) => void;
  log: (msg: string) => void;
}

/**
 * Returns the signal handler. The first signal stops the app taking new connections, waits for requests in flight,
 * runs the closers and exits 0; a failure, the timeout or a second signal exits 1.
 */
export function gracefulShutdown(o: ShutdownOptions): (signal: string) => void {
  let stopping = false;
  return (signal) => {
    if (stopping) {
      o.log(`${signal} received again, exiting now`);
      o.exit(1);
      return;
    }
    stopping = true;
    o.log(`${signal} received, shutting down`);
    const timer = setTimeout(() => {
      o.log(`shutdown took longer than ${o.timeoutMs} ms, exiting now`);
      o.exit(1);
    }, o.timeoutMs);
    timer.unref();
    // close() waits for every connection. One that was busy when it started (a proxy's keep-alive link) goes idle
    // after its response and would otherwise stay open until the timeout, so idle ones are closed as they appear.
    const sweep = setInterval(() => o.app.server.closeIdleConnections(), 100);
    sweep.unref();
    void (async () => {
      try {
        await o.app.close();
        for (const close of o.closers) await close();
        clearTimeout(timer);
        clearInterval(sweep);
        o.exit(0);
      } catch (err) {
        clearTimeout(timer);
        clearInterval(sweep);
        o.log(`shutdown failed: ${err instanceof Error ? err.message : String(err)}`);
        o.exit(1);
      }
    })();
  };
}
