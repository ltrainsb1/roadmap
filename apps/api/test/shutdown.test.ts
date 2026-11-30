import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, expect, test, vi } from 'vitest';
import { gracefulShutdown } from '../src/shutdown.ts';

afterEach(() => {
  vi.useRealTimers();
});

function setup(closers: Array<() => Promise<void>> = [], timeoutMs = 60_000) {
  const events: string[] = [];
  const app = Fastify();
  app.addHook('onClose', () => {
    events.push('app.close');
  });
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  app.get('/slow', async () => {
    await gate;
    return { ok: true };
  });
  app.get('/never', () => new Promise(() => {}));
  const exit = vi.fn((code: number) => {
    events.push(`exit ${code}`);
  });
  const handler = gracefulShutdown({ app, closers, timeoutMs, exit, log: () => {} });
  return { app, events, release, exit, handler };
}

const listen = async (app: FastifyInstance) => {
  await app.listen({ port: 0, host: '127.0.0.1' });
  const addr = app.server.address();
  if (!addr || typeof addr === 'string') throw new Error('no port');
  return `http://127.0.0.1:${addr.port}`;
};

test('NFR availability: an in-flight request finishes before exit', async () => {
  const closer = vi.fn(() => Promise.resolve());
  const s = setup([closer]);
  const url = await listen(s.app);
  const inflight = fetch(`${url}/slow`);
  await new Promise((r) => setTimeout(r, 50));
  s.handler('SIGTERM');
  await new Promise((r) => setTimeout(r, 50));
  expect(s.exit).not.toHaveBeenCalled();
  s.release();
  const res = await inflight;
  expect(res.status).toBe(200);
  await vi.waitFor(() => expect(s.exit).toHaveBeenCalledWith(0));
  expect(closer).toHaveBeenCalledTimes(1);
  expect(s.events.at(-1)).toBe('exit 0');
});

test('NFR availability: new connections are refused once stopping', async () => {
  const s = setup();
  const url = await listen(s.app);
  const inflight = fetch(`${url}/slow`);
  await new Promise((r) => setTimeout(r, 50));
  s.handler('SIGTERM');
  await new Promise((r) => setTimeout(r, 50));
  await expect(fetch(`${url}/slow`)).rejects.toThrow();
  s.release();
  await inflight;
  await vi.waitFor(() => expect(s.exit).toHaveBeenCalledWith(0));
});

test('NFR availability: closers run in order after the app closes', async () => {
  const s = setup([
    () => {
      s.events.push('closer 1');
      return Promise.resolve();
    },
    () => {
      s.events.push('closer 2');
      return Promise.resolve();
    },
  ]);
  await listen(s.app);
  s.handler('SIGTERM');
  await vi.waitFor(() => expect(s.exit).toHaveBeenCalledWith(0));
  expect(s.events).toEqual(['app.close', 'closer 1', 'closer 2', 'exit 0']);
});

test('NFR availability: a second signal exits at once with 1', async () => {
  const s = setup();
  const url = await listen(s.app);
  void fetch(`${url}/never`).catch(() => {});
  await new Promise((r) => setTimeout(r, 50));
  s.handler('SIGTERM');
  expect(s.exit).not.toHaveBeenCalled();
  s.handler('SIGINT');
  expect(s.exit).toHaveBeenCalledWith(1);
});

test('NFR availability: the timeout exits with 1', async () => {
  const s = setup([], 60_000);
  const url = await listen(s.app);
  void fetch(`${url}/never`).catch(() => {});
  await new Promise((r) => setTimeout(r, 50));
  vi.useFakeTimers();
  s.handler('SIGTERM');
  await vi.advanceTimersByTimeAsync(59_999);
  expect(s.exit).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(2);
  expect(s.exit).toHaveBeenCalledWith(1);
});

test('NFR availability: a closer that throws exits with 1', async () => {
  const s = setup([
    () => Promise.reject(new Error('boom')),
  ]);
  await listen(s.app);
  s.handler('SIGTERM');
  await vi.waitFor(() => expect(s.exit).toHaveBeenCalledWith(1));
  expect(s.exit).not.toHaveBeenCalledWith(0);
});
