import { buildPdfApp, loadPdfConfig } from './app.ts';
import { createChromiumRender } from './chromium.ts';

const config = loadPdfConfig(process.env);
// A wedged browser (connected, but contexts no longer open or close) ends where a stuck render does: a restart.
let onWedged: () => void = () => undefined;
const chromium = await createChromiumRender({ renderOrigin: config.renderOrigin, onWedged: () => onWedged() });

// Flushes and stops tracing, if dist/tracing.js started it. This file runs as TypeScript source, which cannot import
// @roadmap/telemetry from node_modules, so it calls the shutdown that package keeps under this global symbol.
const shutdownTracing = (): Promise<void> =>
  (globalThis as Record<symbol, (() => Promise<void>) | undefined>)[Symbol.for('roadmap.tracing.shutdown')]?.() ??
  Promise.resolve();

let closing = false;
// Exits with `code` once the browser is closed and tracing has stopped, or after 5 s if either hangs.
const closeBrowserAndExit = (code: number) => {
  closing = true;
  setTimeout(() => process.exit(code), 5_000).unref();
  chromium.close().then(
    () => shutdownTracing().then(() => process.exit(code), () => process.exit(code)),
    () => shutdownTracing().then(() => process.exit(1), () => process.exit(1)),
  );
};

onWedged = () => {
  if (closing) return;
  app.log.error('chromium is wedged: restarting');
  closeBrowserAndExit(1);
};

const app = buildPdfApp({
  ...config,
  render: chromium.render,
  logger: true,
  // A render stuck past its deadline means Chromium hangs while still connected: restart rather than fill every slot.
  onStuck: () => closeBrowserAndExit(1),
});

// Without its browser the service can print nothing: exit, and let the container restart it.
chromium.browser.on('disconnected', () => {
  if (closing) return;
  app.log.error('chromium disconnected');
  process.exit(1);
});

const shutdown = () => {
  if (closing) return;
  app.close().then(
    () => closeBrowserAndExit(0),
    (err: unknown) => {
      app.log.error({ err }, 'shutdown failed');
      closeBrowserAndExit(1);
    },
  );
};
process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);

await app.listen({ port: config.port, host: '0.0.0.0' });
