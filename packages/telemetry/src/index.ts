import { trace, type Attributes } from '@opentelemetry/api';
import type { ExportResult } from '@opentelemetry/core';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-proto';
import { AwsInstrumentation } from '@opentelemetry/instrumentation-aws-sdk';
import { HttpInstrumentation, type HttpInstrumentationConfig } from '@opentelemetry/instrumentation-http';
import { MongoDBInstrumentation } from '@opentelemetry/instrumentation-mongodb';
import { UndiciInstrumentation } from '@opentelemetry/instrumentation-undici';
import { NodeSDK } from '@opentelemetry/sdk-node';
import { BatchSpanProcessor, type ReadableSpan, type SpanExporter } from '@opentelemetry/sdk-trace';
import type { FastifyPluginCallback } from 'fastify';
import fp from 'fastify-plugin';

// Tracing for the API, the worker and the PDF service. Each process starts it from its own `tracing.js`, loaded with
// `node --import` ahead of the app. That bundle and the app's bundle each carry a copy of this module, so the SDK's
// shutdown is kept under a global symbol, where both copies find it.

const SHUTDOWN = Symbol.for('roadmap.tracing.shutdown');
const SHUTDOWN_CAP_MS = 5_000;

type Shutdown = () => Promise<void>;
const slots = globalThis as unknown as Record<symbol, Shutdown | undefined>;

/** Health checks come every few seconds from Docker and Route 53: tracing them would bury real requests. */
const HEALTH_PATHS = new Set(['/api/health', '/health']);

/** True for a health check (`/api/health`, `/health`), which is not traced. */
export const isHealthCheck = (req: { url?: string }): boolean =>
  HEALTH_PATHS.has((req.url ?? '').split('?')[0] ?? '');

/**
 * The HTTP instrumentation's settings. Health checks are not traced. Nor is any outgoing node:http request: the AWS
 * SDK's go to paths that can hold an email address (SES suppression is /v2/email/suppression/addresses/<address>),
 * and Playwright's routed requests in the PDF service carry full snapshot link ids. AWS SDK calls stay visible through
 * the AWS SDK instrumentation, and fetch (the API's call to the PDF service) through undici.
 */
export const httpInstrumentationConfig: Required<
  Pick<HttpInstrumentationConfig, 'ignoreIncomingRequestHook' | 'ignoreOutgoingRequestHook'>
> = {
  ignoreIncomingRequestHook: isHealthCheck,
  ignoreOutgoingRequestHook: () => true,
};

/** Free text an exception event carries, which can quote user data (an AWS error naming the address, say). */
const EXCEPTION_TEXT = ['exception.message', 'exception.stacktrace'];

/** URL attributes the HTTP and undici instrumentations set, old and stable semantic conventions alike. */
const URL_ATTRIBUTES = ['url.full', 'url.path', 'http.target', 'http.url'] as const;

/** `scheme://authority` of an absolute URL, and the rest. The apps' redaction patterns match on the path alone. */
const ORIGIN = /^([a-z][a-z0-9+.-]*:\/\/[^/?#]*)(.*)$/is;

/**
 * Hands the inner exporter copies of the spans with every URL attribute passed through `redactUrl`, so traces leave
 * out the same tokens and link ids the logs do, and with no error text. The SDK's own span objects are not changed.
 */
export class RedactingExporter implements SpanExporter {
  // Plain fields, not parameter properties: `node --experimental-strip-types` (the API's dev and start scripts) runs
  // this file as it is, and stripping types cannot handle those.
  private readonly inner: SpanExporter;
  private readonly redactUrl: (url: string) => string;

  constructor(inner: SpanExporter, redactUrl: (url: string) => string) {
    this.inner = inner;
    this.redactUrl = redactUrl;
  }

  export(spans: ReadableSpan[], resultCallback: (result: ExportResult) => void): void {
    this.inner.export(
      spans.map((s) => this.redactSpan(s)),
      resultCallback,
    );
  }

  shutdown(): Promise<void> {
    return this.inner.shutdown();
  }

  forceFlush(): Promise<void> {
    return this.inner.forceFlush?.() ?? Promise.resolve();
  }

  private redact(value: string): string {
    const m = ORIGIN.exec(value);
    return m ? `${m[1]}${this.redactUrl(m[2] ?? '')}` : this.redactUrl(value);
  }

  private redactSpan(s: ReadableSpan): ReadableSpan {
    const attributes: Attributes = { ...s.attributes };
    for (const key of URL_ATTRIBUTES) {
      const value = attributes[key];
      if (typeof value === 'string') attributes[key] = this.redact(value);
    }
    const query = s.attributes['url.query'];
    if (typeof query === 'string') {
      // The patterns match on the path, so the query is redacted behind the span's own path and cut off again.
      const path = s.attributes['url.path'];
      const redacted = this.redactUrl(`${typeof path === 'string' ? path : ''}?${query}`);
      attributes['url.query'] = redacted.slice(redacted.indexOf('?') + 1);
    }
    return {
      name: s.name,
      kind: s.kind,
      spanContext: () => s.spanContext(),
      ...(s.parentSpanContext && { parentSpanContext: s.parentSpanContext }),
      startTime: s.startTime,
      endTime: s.endTime,
      // Error text can quote user data: the status keeps its code, and exception events keep only their type.
      status: s.status.message === undefined ? s.status : { ...s.status, message: '' },
      attributes,
      links: s.links,
      events: s.events.map((e) =>
        e.name === 'exception' && e.attributes
          ? { ...e, attributes: Object.fromEntries(Object.entries(e.attributes).filter(([k]) => !EXCEPTION_TEXT.includes(k))) }
          : e,
      ),
      duration: s.duration,
      ended: s.ended,
      resource: s.resource,
      instrumentationScope: s.instrumentationScope,
      droppedAttributesCount: s.droppedAttributesCount,
      droppedEventsCount: s.droppedEventsCount,
      droppedLinksCount: s.droppedLinksCount,
    };
  }
}

/**
 * Starts the OpenTelemetry SDK when `OTEL_EXPORTER_OTLP_ENDPOINT` is set, and returns whether it did. The sampler
 * comes from `OTEL_TRACES_SAMPLER` and `OTEL_TRACES_SAMPLER_ARG`, which the SDK reads itself.
 */
export function startTracing(o: {
  serviceName: string;
  redactUrl: (url: string) => string;
  env: NodeJS.ProcessEnv;
}): boolean {
  if (!o.env.OTEL_EXPORTER_OTLP_ENDPOINT) return false;
  const sdk = new NodeSDK({
    serviceName: o.serviceName,
    instrumentations: [
      new HttpInstrumentation(httpInstrumentationConfig),
      new UndiciInstrumentation(),
      // No query values in MongoDB spans (the instrumentation's default, set here so it stays that way).
      new MongoDBInstrumentation({ enhancedDatabaseReporting: false }),
      new AwsInstrumentation(),
    ],
    spanProcessors: [new BatchSpanProcessor({ exporter: new RedactingExporter(new OTLPTraceExporter(), o.redactUrl) })],
    // Traces only: no metrics or logs through the SDK.
    metricReaders: [],
    logRecordProcessors: [],
  });
  sdk.start();
  slots[SHUTDOWN] = () => sdk.shutdown();
  return true;
}

/** Flushes and stops tracing, if it was started, waiting at most 5 s. Never rejects: tracing must not fail a stop. */
export async function shutdownTracing(): Promise<void> {
  const shutdown = slots[SHUTDOWN];
  if (!shutdown) return;
  delete slots[SHUTDOWN];
  let timer: NodeJS.Timeout | undefined;
  const cap = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, SHUTDOWN_CAP_MS);
    timer.unref();
  });
  try {
    await Promise.race([shutdown(), cap]);
  } catch (err) {
    process.stderr.write(
      `${JSON.stringify({ level: 'error', time: new Date().toISOString(), msg: 'tracing shutdown failed', err: String(err) })}\n`,
    );
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Names the request's span by its route pattern (`GET /api/roadmaps/:roadmapId`) and sets `http.route`, so traces
 * group by route and carry no ids from the path. Unknown routes (404) keep the instrumentation's name.
 */
export const nameSpansByRoute: FastifyPluginCallback = fp(
  (app, _opts, done) => {
    app.addHook('onRequest', (req, _reply, next) => {
      const span = trace.getActiveSpan();
      const route = req.routeOptions.url;
      if (span && route) {
        span.setAttribute('http.route', route);
        span.updateName(`${req.method} ${route}`);
      }
      next();
    });
    done();
  },
  { name: 'name-spans-by-route' },
);
