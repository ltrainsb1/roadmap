// Loaded ahead of the API and the worker with `node --import ./dist/tracing.js`, so the instrumentations are in place
// before Fastify, MongoDB and the AWS SDK load. Without OTEL_EXPORTER_OTLP_ENDPOINT it does nothing.
import { register } from 'node:module';
import { startTracing } from '@roadmap/telemetry';
import { redactUrl } from './logging.ts';

// The loader hook OpenTelemetry gives for ES modules: it lets the instrumentations patch `import`ed packages. Only
// when tracing is on, so a process without a collector loads its modules exactly as before.
if (process.env.OTEL_EXPORTER_OTLP_ENDPOINT) register('@opentelemetry/instrumentation/hook.mjs', import.meta.url);

startTracing({
  serviceName: process.argv[1]?.endsWith('worker.js') ? 'roadmap-worker' : 'roadmap-api',
  // Spans get the logs' redaction: no invite, unsubscribe or calendar tokens, and snapshot link ids cut short.
  redactUrl,
  env: process.env,
});
