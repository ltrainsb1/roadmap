// Loaded ahead of the PDF service with `node --import ./dist/tracing.js`, so the instrumentations are in place before
// Fastify loads. Without OTEL_EXPORTER_OTLP_ENDPOINT it does nothing.
import { register } from 'node:module';
import { startTracing } from '@roadmap/telemetry';
import { redactLinks } from './redact.ts';

// The loader hook OpenTelemetry gives for ES modules: it lets the instrumentations patch `import`ed packages. Only
// when tracing is on, so a process without a collector loads its modules exactly as before.
if (process.env.OTEL_EXPORTER_OTLP_ENDPOINT) register('@opentelemetry/instrumentation/hook.mjs', import.meta.url);

startTracing({
  serviceName: 'roadmap-pdf',
  // The service's own routes carry no secret (POST /render takes its path and token in the body), but Playwright
  // fetches Chromium's routed requests from this Node process: the print page and the API paths it calls, each with a
  // full snapshot link id. Outgoing node:http requests are not traced at all; this cuts the link ids in any URL that
  // still reaches a span.
  redactUrl: redactLinks,
  env: process.env,
});
