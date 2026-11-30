import { Writable } from 'node:stream';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { makeTestApp, type TestApp } from './helpers.ts';

let t: TestApp;
beforeAll(async () => {
  t = await makeTestApp();
}, 120_000);
afterAll(async () => {
  await t?.close();
});

test('GET /api/health returns ok', async () => {
  const res = await t.app.inject({ method: 'GET', url: '/api/health' });
  expect(res.statusCode).toBe(200);
  expect(res.json()).toEqual({ status: 'ok' });
});

test('NFR observability: health checks are not logged', async () => {
  const lines: string[] = [];
  const stream = new Writable({
    write(chunk: Buffer, _encoding, done) {
      lines.push(chunk.toString());
      done();
    },
  });
  const logged = await makeTestApp({ logStream: stream });
  try {
    await logged.app.inject({ method: 'GET', url: '/api/health' });
    expect(lines.join('')).not.toContain('request completed');
    const me = await logged.app.inject({ method: 'GET', url: '/api/me' });
    expect(me.statusCode).toBe(401);
    expect(lines.join('')).toContain('request completed');
  } finally {
    await logged.close();
  }
}, 120_000);
