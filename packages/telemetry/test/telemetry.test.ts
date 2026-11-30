import { context, SpanStatusCode, trace } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import { ExportResultCode } from '@opentelemetry/core';
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider, type ReadableSpan } from '@opentelemetry/sdk-trace';
import Fastify from 'fastify';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { redactUrl } from '../../../apps/api/src/logging.ts';
import { httpInstrumentationConfig, isHealthCheck, nameSpansByRoute, RedactingExporter, shutdownTracing, startTracing } from '../src/index.ts';

const provider = new TracerProvider();
const tracer = provider.getTracer('test');

/** A finished span carrying `attributes`, as the SDK hands it to an exporter. */
function finishedSpan(attributes: Record<string, string>): ReadableSpan {
  const span = tracer.startSpan('GET', { attributes });
  span.end();
  return span as unknown as ReadableSpan;
}

/** Exports `spans` through a RedactingExporter over an in-memory exporter, and returns what reached it. */
async function exportThrough(spans: ReadableSpan[]): Promise<ReadableSpan[]> {
  const inner = new InMemorySpanExporter();
  const exporter = new RedactingExporter(inner, redactUrl);
  const code = await new Promise((resolve) => exporter.export(spans, (r) => resolve(r.code)));
  expect(code).toBe(ExportResultCode.SUCCESS);
  return inner.getFinishedSpans();
}

describe('RedactingExporter', () => {
  it('NFR observability: the exporter redacts every URL attribute', async () => {
    const first = finishedSpan({
      'url.path': '/api/invites/abc123token',
      'http.target': '/api/calendar/abcdefghijkl.ics',
      'url.full': 'https://x/api/snapshots/abcdefghijkl/unlock',
      'http.url': 'https://x/api/invites/abc123token',
    });
    const second = finishedSpan({ 'url.path': '/api/email/unsubscribe', 'url.query': 't=secret&x=1' });

    const [a, b] = await exportThrough([first, second]);

    expect(a?.attributes['url.path']).toBe('/api/invites/[redacted]');
    expect(a?.attributes['http.target']).toBe('/api/calendar/abcdef….ics');
    expect(a?.attributes['url.full']).toBe('https://x/api/snapshots/abcdef…/unlock');
    expect(a?.attributes['http.url']).toBe('https://x/api/invites/[redacted]');
    expect(b?.attributes['url.path']).toBe('/api/email/unsubscribe');
    expect(b?.attributes['url.query']).toBe('t=[redacted]&x=1');
    // The exported copies keep what identifies the span.
    expect(a?.spanContext().spanId).toBe(first.spanContext().spanId);
    expect(a?.name).toBe(first.name);
    // The SDK's own span objects are left as they were.
    expect(first.attributes['url.path']).toBe('/api/invites/abc123token');
    expect(first.attributes['url.full']).toBe('https://x/api/snapshots/abcdefghijkl/unlock');
    expect(second.attributes['url.query']).toBe('t=secret&x=1');
  });

  it('NFR observability: other attributes pass through untouched', async () => {
    const span = finishedSpan({
      'http.request.method': 'GET',
      'server.address': 'api',
      'db.system': 'mongodb',
      'url.path': '/api/roadmaps/r1',
    });
    const [out] = await exportThrough([span]);
    expect(out?.attributes).toEqual(span.attributes);
  });

  it('NFR observability: a query is redacted even when the span has no path', async () => {
    // With no path to match behind, nothing is changed; what matters is that the value still goes through redaction.
    const [out] = await exportThrough([finishedSpan({ 'url.query': 'x=1' })]);
    expect(out?.attributes['url.query']).toBe('x=1');
  });

  it('NFR observability: a child span keeps its parent', async () => {
    const parent = tracer.startSpan('parent');
    const child = tracer.startSpan('child', { attributes: { 'url.path': '/api/invites/tok' } }, trace.setSpan(context.active(), parent));
    child.end();
    parent.end();
    const [out] = await exportThrough([child as unknown as ReadableSpan]);
    expect(out?.parentSpanContext?.spanId).toBe(parent.spanContext().spanId);
    expect(out?.attributes['url.path']).toBe('/api/invites/[redacted]');
  });

  it('NFR observability: forceFlush resolves when the inner exporter has none', async () => {
    const exporter = new RedactingExporter({ export: () => undefined, shutdown: () => Promise.resolve() }, redactUrl);
    await expect(exporter.forceFlush()).resolves.toBeUndefined();
  });

  it('NFR observability: health checks are not traced', () => {
    expect(isHealthCheck({ url: '/api/health' })).toBe(true);
    expect(isHealthCheck({ url: '/health?x=1' })).toBe(true);
    expect(isHealthCheck({ url: '/api/healthy' })).toBe(false);
    expect(isHealthCheck({})).toBe(false);
    expect(httpInstrumentationConfig.ignoreIncomingRequestHook).toBe(isHealthCheck);
  });

  it('NFR observability: outgoing node:http requests are not traced', () => {
    expect(httpInstrumentationConfig.ignoreOutgoingRequestHook({ host: 'pdf', path: '/render' })).toBe(true);
  });

  it('NFR observability: no email address leaves through an SES client span', async () => {
    // SESv2 DeleteSuppressedDestination puts the address in the path on the AWS host. The node:http client span it
    // would make is not made at all, since the API's redaction knows only its own /api/ paths.
    const sesRequest = {
      method: 'DELETE',
      host: 'email.us-east-1.amazonaws.com',
      path: '/v2/email/suppression/addresses/pat%40example.com',
    };
    expect(httpInstrumentationConfig.ignoreOutgoingRequestHook(sesRequest)).toBe(true);
    // What remains is the AWS SDK instrumentation's span: no URL, and its error text is stripped.
    const span = tracer.startSpan('SESv2.DeleteSuppressedDestination', {
      attributes: { 'rpc.system': 'aws-api', 'rpc.service': 'SESv2', 'rpc.method': 'DeleteSuppressedDestination' },
    });
    span.recordException({ name: 'NotFoundException', message: 'pat@example.com is not on the suppression list' });
    span.setStatus({ code: SpanStatusCode.ERROR, message: 'pat@example.com is not on the suppression list' });
    span.end();
    const [out] = await exportThrough([span as unknown as ReadableSpan]);
    expect(JSON.stringify({ a: out?.attributes, s: out?.status, e: out?.events, n: out?.name })).not.toContain('example.com');
  });

  it('NFR observability: error text is stripped and the exception type kept', async () => {
    const span = tracer.startSpan('SESv2.DeleteSuppressedDestination');
    span.recordException({ name: 'NotFoundException', message: 'pat@example.com is not on the suppression list' });
    span.addEvent('retry', { attempt: 2 });
    span.setStatus({ code: SpanStatusCode.ERROR, message: 'pat@example.com is not on the suppression list' });
    span.end();
    const original = span as unknown as ReadableSpan;
    const [out] = await exportThrough([original]);
    expect(out?.status).toEqual({ code: SpanStatusCode.ERROR, message: '' });
    const exception = out?.events.find((e) => e.name === 'exception');
    expect(exception?.attributes).toEqual({ 'exception.type': 'NotFoundException' });
    expect(out?.events.find((e) => e.name === 'retry')?.attributes).toEqual({ attempt: 2 });
    expect(JSON.stringify(out?.events)).not.toContain('example.com');
    // The SDK's span is unchanged.
    expect(original.status.message).toContain('pat@example.com');
    expect(original.events[0]?.attributes?.['exception.message']).toContain('pat@example.com');
  });

  it('NFR observability: shutdown and forceFlush reach the inner exporter', async () => {
    const calls: string[] = [];
    const inner = {
      export: () => undefined,
      shutdown: () => (calls.push('shutdown'), Promise.resolve()),
      forceFlush: () => (calls.push('forceFlush'), Promise.resolve()),
    };
    const exporter = new RedactingExporter(inner, redactUrl);
    await exporter.forceFlush();
    await exporter.shutdown();
    expect(calls).toEqual(['forceFlush', 'shutdown']);
  });
});

describe('startTracing', () => {
  it('NFR observability: startTracing does nothing without an endpoint', async () => {
    const key = Symbol.for('roadmap.tracing.shutdown');
    expect(startTracing({ serviceName: 'roadmap-test', redactUrl, env: {} })).toBe(false);
    expect(startTracing({ serviceName: 'roadmap-test', redactUrl, env: { OTEL_EXPORTER_OTLP_ENDPOINT: '' } })).toBe(false);
    expect((globalThis as Record<symbol, unknown>)[key]).toBeUndefined();
    await expect(shutdownTracing()).resolves.toBeUndefined();
  });
});

describe('nameSpansByRoute', () => {
  const exporter = new InMemorySpanExporter();
  const routed = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] });
  const routedTracer = routed.getTracer('test');
  const contextManager = new AsyncLocalStorageContextManager();

  beforeAll(() => {
    context.setGlobalContextManager(contextManager.enable());
  });
  afterAll(() => {
    context.disable();
    trace.disable();
  });

  async function requestInSpan(url: string): Promise<ReadableSpan> {
    exporter.reset();
    const app = Fastify();
    await app.register(nameSpansByRoute);
    app.get('/api/roadmaps/:roadmapId', () => ({ ok: true }));
    await routedTracer.startActiveSpan('GET', async (span) => {
      await app.inject({ method: 'GET', url });
      span.end();
    });
    await app.close();
    await routed.forceFlush();
    const [finished] = exporter.getFinishedSpans();
    if (!finished) throw new Error('no span was exported');
    return finished;
  }

  it('NFR observability: spans are named by route', async () => {
    const span = await requestInSpan('/api/roadmaps/r123');
    expect(span.name).toBe('GET /api/roadmaps/:roadmapId');
    expect(span.attributes['http.route']).toBe('/api/roadmaps/:roadmapId');
  });

  it('NFR observability: an unknown route leaves the span name alone', async () => {
    const span = await requestInSpan('/api/nothing-here');
    expect(span.name).toBe('GET');
    expect(span.attributes['http.route']).toBeUndefined();
  });

  it('NFR observability: a request with no active span is left alone', async () => {
    const app = Fastify();
    await app.register(nameSpansByRoute);
    app.get('/api/roadmaps/:roadmapId', () => ({ ok: true }));
    const res = await app.inject({ method: 'GET', url: '/api/roadmaps/r1' });
    expect(res.statusCode).toBe(200);
    await app.close();
  });
});

describe('shutdownTracing', () => {
  const key = Symbol.for('roadmap.tracing.shutdown');
  const slots = globalThis as unknown as Record<symbol, (() => Promise<void>) | undefined>;
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    delete slots[key];
  });

  it('NFR observability: shutdownTracing calls the stored shutdown once', async () => {
    const shutdown = vi.fn(() => Promise.resolve());
    slots[key] = shutdown;
    await shutdownTracing();
    await shutdownTracing();
    expect(shutdown).toHaveBeenCalledTimes(1);
  });

  it('NFR observability: shutdownTracing gives up after 5 s', async () => {
    vi.useFakeTimers();
    slots[key] = () => new Promise<void>(() => undefined);
    let done = false;
    const stopping = shutdownTracing().then(() => (done = true));
    await vi.advanceTimersByTimeAsync(4_999);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await stopping;
    expect(done).toBe(true);
  });

  it('NFR observability: a failed shutdown is reported, not thrown', async () => {
    const write = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    slots[key] = () => Promise.reject(new Error('collector unreachable'));
    await expect(shutdownTracing()).resolves.toBeUndefined();
    expect(String(write.mock.calls[0]?.[0])).toContain('tracing shutdown failed');
  });
});

// Last: it registers the SDK's global tracer provider and context manager for the rest of this file.
describe('startTracing with an endpoint', () => {
  it('NFR observability: startTracing starts the SDK and stores its shutdown', async () => {
    const key = Symbol.for('roadmap.tracing.shutdown');
    const started = startTracing({
      serviceName: 'roadmap-test',
      redactUrl,
      env: { OTEL_EXPORTER_OTLP_ENDPOINT: 'http://127.0.0.1:4318' },
    });
    expect(started).toBe(true);
    expect(typeof (globalThis as Record<symbol, unknown>)[key]).toBe('function');
    await shutdownTracing();
    expect((globalThis as Record<symbol, unknown>)[key]).toBeUndefined();
  });
});
