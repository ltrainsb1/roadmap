// Loaded ahead of the PDF service with `node --import ./dist/tracing.js`, so the instrumentations are in place before
// Fastify loads. Without OTEL_EXPORTER_OTLP_ENDPOINT it does nothing.
import { register } from 'node:module';
import { startTracing } from '@roadmap/telemetry';

// The loader hook OpenTelemetry gives for ES modules: it lets the instrumentations patch `import`ed packages. Only
// when tracing is on, so a process without a collector loads its modules exactly as before.
if (process.env.OTEL_EXPORTER_OTLP_ENDPOINT) register('@opentelemetry/instrumentation/hook.mjs', import.meta.url);

startTracing({
  serviceName: 'roadmap-pdf',
  // The identity: no URL of this service carries a secret. Its routes are POST /render, whose snapshot path and token
  // travel in the body, and GET /health. Chromium's own page loads happen in the browser process, not in Node.
  redactUrl: (url) => url,
  env: process.env,
});
