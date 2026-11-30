import type { MeResponse } from '@roadmap/shared';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { scoped } from '../../src/db/scoped.ts';
import type { AuditEventDoc, UserDoc } from '../../src/db/types.ts';
import { makeTestApp, signInAs, type TestApp } from '../helpers.ts';

let t: TestApp;
beforeAll(async () => {
  t = await makeTestApp();
}, 120_000);
afterAll(async () => {
  await t?.close();
});

type Session = { cookie: string; csrf: string };

async function person(timezone = 'UTC') {
  const tenantId = (await t.seed.tenant())._id;
  const user = await t.seed.user(tenantId);
  await t.db.collection<UserDoc>('users').updateOne({ _id: user._id }, { $set: { name: 'Old Name', timezone } });
  const sess = await signInAs(t.app, t.db, user._id);
  return { tenantId, user, sess };
}

const patch = (sess: Session, payload: unknown, csrf = true) =>
  t.app.inject({
    method: 'PATCH',
    url: '/api/me',
    headers: { cookie: sess.cookie, ...(csrf && { 'x-csrf-token': sess.csrf }) },
    payload: payload as Record<string, unknown>,
  });
const me = async (sess: Session) =>
  (await t.app.inject({ method: 'GET', url: '/api/me', headers: { cookie: sess.cookie } })).json<MeResponse>().user;
const events = (tenantId: string) =>
  t.db.collection<AuditEventDoc>('auditEvents').find({ tenantId, action: 'user.profile_updated' }).toArray();

describe('Profile', () => {
  test('Profile: PATCH /api/me changes name and time zone', async () => {
    const w = await person();
    const res = await patch(w.sess, { name: 'Ann Lee', timezone: 'Europe/Paris' });
    expect(res.statusCode).toBe(200);
    expect(res.json<{ user: MeResponse['user'] }>().user).toMatchObject({ id: w.user._id, name: 'Ann Lee', timezone: 'Europe/Paris' });
    expect(await me(w.sess)).toMatchObject({ name: 'Ann Lee', timezone: 'Europe/Paris' });
  });

  test('Profile: sending only the name leaves the time zone alone', async () => {
    const w = await person('UTC');
    const res = await patch(w.sess, { name: 'New' });
    expect(res.statusCode).toBe(200);
    expect(await me(w.sess)).toMatchObject({ name: 'New', timezone: 'UTC' });
  });

  test('Profile: rejects an unknown time zone, an empty name, a 121-character name and an empty body', async () => {
    const w = await person();
    for (const body of [{ timezone: 'Mars/Olympus' }, { name: '' }, { name: 'x'.repeat(121) }, {}]) {
      expect((await patch(w.sess, body)).statusCode, JSON.stringify(body).slice(0, 40)).toBe(422);
    }
    expect((await patch(w.sess, { timezone: 'Mars/Olympus' })).json()).toEqual({ error: 'invalid_timezone' });
    expect(await me(w.sess)).toMatchObject({ name: 'Old Name', timezone: 'UTC' });
  });

  test('Profile: trims the name', async () => {
    const w = await person();
    expect((await patch(w.sess, { name: '  Ann  ' })).statusCode).toBe(200);
    expect((await me(w.sess)).name).toBe('Ann');
    expect((await patch(w.sess, { name: '   ' })).statusCode).toBe(422);
  });

  test('Profile: audits user.profile_updated once, and nothing when the values are unchanged', async () => {
    const w = await person('UTC');
    expect((await patch(w.sess, { name: 'Ann', timezone: 'Asia/Tokyo' })).statusCode).toBe(200);
    const [e, ...rest] = await events(w.tenantId);
    expect(rest).toHaveLength(0);
    expect(e).toMatchObject({
      actor: { type: 'user', userId: w.user._id },
      target: { type: 'user', id: w.user._id },
      before: { name: 'Old Name', timezone: 'UTC' },
      after: { name: 'Ann', timezone: 'Asia/Tokyo' },
    });
    expect((await patch(w.sess, { name: 'Ann', timezone: 'Asia/Tokyo' })).statusCode).toBe(200);
    expect((await patch(w.sess, { name: ' Ann ' })).statusCode).toBe(200);
    expect(await events(w.tenantId)).toHaveLength(1);
  });

  test("Profile: a pending session can't change the profile, and a request without the CSRF token is refused", async () => {
    const w = await person();
    const { token, session } = await t.app.sessions.create(scoped(t.db, w.tenantId), w.user._id, 'pending_mfa', {
      ip: '127.0.0.1',
      userAgent: 'vitest',
    });
    const pending = { cookie: `__Host-sid=${token}`, csrf: session.csrfToken };
    expect([401, 403]).toContain((await patch(pending, { name: 'Nope' })).statusCode);
    expect((await patch(w.sess, { name: 'Nope' }, false)).statusCode).toBe(403);
    expect((await t.app.inject({ method: 'PATCH', url: '/api/me', payload: { name: 'Nope' } })).statusCode).toBe(401);
    expect(await me(w.sess)).toMatchObject({ name: 'Old Name' });
  });
});
