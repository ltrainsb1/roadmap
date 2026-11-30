import {
  loginRequestSchema,
  loginResponseSchema,
  meResponseSchema,
  updateProfileRequestSchema,
  type MeResponse,
} from '@roadmap/shared';
import { randomBytes } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { createAuditLog } from '../audit/audit.ts';
import type { Config } from '../config.ts';
import type { Db } from '../db/client.ts';
import { scoped, type ScopedDb } from '../db/scoped.ts';
import type { UserDoc } from '../db/types.ts';
import { unscoped } from '../db/unscoped.ts';
import type { AuthConfig } from '../policy/hook.ts';
import { HttpError } from '../errors.ts';
import { listMemberships } from '../roadmaps/routes.ts';
import { decryptSecret, encryptSecret } from './crypto.ts';
import { assertNotLocked, isLocked, recordFailure } from './lockout.ts';
import { hashPassword, verifyPassword } from './passwords.ts';
import { consumeRecoveryCode, generateRecoveryCodes } from './recovery.ts';
import { requireStepUp, stepUpCodeOf } from './step-up.ts';
import { claimTotpStep, generateTotpSecret, otpauthUrl, verifyTotp } from './totp.ts';
import { completeSignIn } from './complete-sign-in.ts';
import { clearSessionCookie, setSessionCookie } from './sessions.ts';
import { loadUser } from './load-user.ts';

export interface AuthRouteDeps {
  db: Db;
  config: Config;
  now: () => Date;
  fetch?: typeof fetch;
}

/** Second factors the user has set up. */
function factorsOf(user: UserDoc): { hasTotp: boolean; passkeys: MeResponse['user']['passkeys'] } {
  return {
    hasTotp: Boolean(user.totp),
    passkeys: (user.passkeys ?? []).map((p) => ({
      id: p.id,
      name: p.name,
      createdAt: p.createdAt.toISOString(),
    })),
  };
}

const totpCodeBody = z.object({ code: z.string().regex(/^\d{6}$/) });
const recoveryCodeBody = z.object({ code: z.string().min(1).max(32) });
const invalidCode = () => new HttpError(401, 'invalid_code');

const requestMeta = (req: FastifyRequest) => ({ ip: req.ip, userAgent: req.headers['user-agent'] ?? '' });

export function registerAuthRoutes(app: FastifyInstance, deps: AuthRouteDeps): void {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const audit = createAuditLog();
  const lookup = unscoped(deps.db);
  const anySession: AuthConfig = { level: 'pending', states: ['pending_mfa', 'pending_enroll', 'full'] };
  // Verified against when there is no stored hash to check, so every path costs one argon2 verification.
  // It hashes random bytes nobody knows, and a match against it is never accepted anyway.
  const dummyHash = hashPassword(randomBytes(32).toString('base64url'));

  r.post(
    '/api/auth/login',
    {
      config: { auth: { level: 'public' } },
      schema: { body: loginRequestSchema, response: { 200: loginResponseSchema } },
    },
    async (req, reply) => {
      const { email, password } = req.body;
      const now = deps.now();
      const user = await lookup.findUserByEmail(email);
      let locked = user !== null && isLocked(user, now);
      // Always run one argon2 verification. With no stored hash (unknown email, no password set, locked account)
      // it runs against the dummy, and the result is never a match.
      const stored = user && !locked ? user.passwordHash : null;
      const ok = (await verifyPassword(stored ?? (await dummyHash), password)) && stored !== null;
      // Concurrent guesses may have locked the account since we read it: check the stored document again.
      if (user && ok && !locked) locked = !(await assertNotLocked(scoped(deps.db, user.tenantId), user._id, now));

      if (!user || !ok || locked) {
        if (user) {
          const s = scoped(deps.db, user.tenantId);
          if (!locked) await recordFailure(s, user._id, now);
          await audit.record(s, {
            action: 'auth.login.failure',
            actor: { type: 'system' },
            target: { type: 'user', id: user._id },
            ip: req.ip,
          });
        }
        throw new HttpError(401, 'invalid_credentials');
      }

      const s = scoped(deps.db, user.tenantId);
      const f = factorsOf(user);
      const hasSecondFactor = f.hasTotp || f.passkeys.length > 0;
      const { token, session } = await app.sessions.create(
        s,
        user._id,
        hasSecondFactor ? 'pending_mfa' : 'pending_enroll',
        requestMeta(req),
      );
      setSessionCookie(reply, token);
      return { next: hasSecondFactor ? ('mfa' as const) : ('enroll' as const), csrfToken: session.csrfToken };
    },
  );

  /** Second-factor failure: counts toward the lock, is audited, and always answers the same 401. */
  const failSecondFactor = async (req: FastifyRequest, now: Date): Promise<never> => {
    const actor = req.actor!;
    await recordFailure(actor.db, actor.userId, now);
    await audit.record(actor.db, {
      action: 'auth.mfa.failure',
      actor: { type: 'system' },
      target: { type: 'user', id: actor.userId },
      ip: req.ip,
    });
    throw invalidCode();
  };

  /** For a full session changing its own second factor: a current TOTP code or an unused recovery code. */
  const requireCurrentFactor = (user: UserDoc, body: unknown, db: ScopedDb): Promise<void> =>
    requireStepUp(db, user, stepUpCodeOf(body), { totpEncKey: deps.config.totpEncKey, now: deps.now() });

  /**
   * The current session's state. A pending_enroll session exists only to set up a first factor: once the user
   * has any factor (enrolled from another session, say), it may not enroll again or upgrade itself.
   */
  const enrollingState = async (actor: NonNullable<FastifyRequest['actor']>, user: UserDoc) => {
    const state = (await actor.db.collection('sessions').findOne({ _id: actor.sessionId }))?.state;
    const f = factorsOf(user);
    if (state === 'pending_enroll' && (f.hasTotp || f.passkeys.length > 0)) throw new HttpError(403, 'mfa_required');
    return state;
  };

  r.post(
    '/api/auth/totp/enroll/start',
    { config: { auth: { level: 'pending', states: ['pending_enroll', 'full'] } } },
    async (req) => {
      const actor = req.actor!;
      const user = await loadUser(actor.db, actor.userId);
      // Replacing an existing factor from a full session must prove the old one, or a stolen cookie could take it over.
      const state = await enrollingState(actor, user);
      if (state === 'full' && user.totp) await requireCurrentFactor(user, req.body, actor.db);
      const secret = generateTotpSecret();
      await actor.db
        .collection('users')
        .updateOne({ _id: user._id }, { $set: { pendingTotpSecretEnc: encryptSecret(secret, deps.config.totpEncKey) } });
      return { secret, otpauthUrl: otpauthUrl(user.email, deps.config.webauthnRpName, secret) };
    },
  );

  r.post(
    '/api/auth/totp/enroll/confirm',
    {
      config: { auth: { level: 'pending', states: ['pending_enroll', 'full'] } },
      schema: { body: totpCodeBody },
    },
    async (req, reply) => {
      const actor = req.actor!;
      const user = await loadUser(actor.db, actor.userId);
      const firstSignIn = (await enrollingState(actor, user)) === 'pending_enroll';
      const pending = user.pendingTotpSecretEnc;
      if (!pending) throw new HttpError(409, 'enroll_not_started');
      const now = deps.now();
      const checked = verifyTotp(decryptSecret(pending, deps.config.totpEncKey), req.body.code, 0, now);
      if (!checked.ok) throw new HttpError(422, 'invalid_code');
      // First enrollment completes a sign-in, so a lock set since the password check (by concurrent guesses) stops it
      // here, before anything is written.
      if (firstSignIn && !(await assertNotLocked(actor.db, user._id, now))) throw invalidCode();

      const { codes, hashes } = generateRecoveryCodes();
      // Conditional on the pending secret we just verified, so a second enroll/start in between cannot be confirmed with
      // the old code; on first enrollment also on there being no TOTP yet, so two first enrollments cannot both win.
      const { matched } = await actor.db.collection('users').updateOne(
        { _id: user._id, pendingTotpSecretEnc: pending, ...(firstSignIn ? { totp: null } : {}) },
        {
          $set: {
            totp: { secretEnc: pending, lastStep: checked.step },
            pendingTotpSecretEnc: null,
            recoveryCodes: hashes.map((hash) => ({ hash, usedAt: null })),
          },
        },
      );
      if (matched === 0) throw new HttpError(422, 'invalid_code');
      await audit.record(actor.db, {
        action: 'auth.totp.enrolled',
        actor: { type: 'user', userId: user._id },
        target: { type: 'user', id: user._id },
        ip: req.ip,
      });

      if (!firstSignIn) return { recoveryCodes: codes, csrfToken: actor.csrfToken };
      // Other password-only sessions were opened to set up a factor that now exists; none of them may finish.
      await actor.db
        .collection('sessions')
        .deleteMany({ userId: user._id, state: { $ne: 'full' }, _id: { $ne: actor.sessionId } });
      return { recoveryCodes: codes, csrfToken: await completeSignIn(app.sessions, req, reply) };
    },
  );

  r.post(
    '/api/auth/mfa/totp',
    { config: { auth: { level: 'pending', states: ['pending_mfa'] } }, schema: { body: totpCodeBody } },
    async (req, reply) => {
      const actor = req.actor!;
      const now = deps.now();
      if (!(await assertNotLocked(actor.db, actor.userId, now))) throw invalidCode();
      const user = await loadUser(actor.db, actor.userId);
      if (!user.totp) throw invalidCode();
      const checked = verifyTotp(decryptSecret(user.totp.secretEnc, deps.config.totpEncKey), req.body.code, user.totp.lastStep, now);
      const claimed = checked.ok && (await claimTotpStep(actor.db, user._id, checked.step));
      // Failures from concurrent guesses may have locked the account while we verified.
      if (!claimed || !(await assertNotLocked(actor.db, user._id, now))) return failSecondFactor(req, now);
      return { csrfToken: await completeSignIn(app.sessions, req, reply) };
    },
  );

  r.post(
    '/api/auth/mfa/recovery',
    { config: { auth: { level: 'pending', states: ['pending_mfa'] } }, schema: { body: recoveryCodeBody } },
    async (req, reply) => {
      const actor = req.actor!;
      const now = deps.now();
      if (!(await assertNotLocked(actor.db, actor.userId, now))) throw invalidCode();
      const consumed = await consumeRecoveryCode(actor.db, actor.userId, req.body.code, now);
      // Failures from concurrent guesses may have locked the account while we verified.
      if (!consumed || !(await assertNotLocked(actor.db, actor.userId, now))) return failSecondFactor(req, now);
      const csrfToken = await completeSignIn(app.sessions, req, reply);
      const user = await loadUser(actor.db, actor.userId);
      return { csrfToken, remainingRecoveryCodes: user.recoveryCodes.filter((c) => c.usedAt === null).length };
    },
  );

  r.post(
    '/api/auth/recovery-codes',
    { config: { auth: { level: 'full' } } },
    async (req) => {
      const actor = req.actor!;
      const user = await loadUser(actor.db, actor.userId);
      await requireCurrentFactor(user, req.body, actor.db);
      const { codes, hashes } = generateRecoveryCodes();
      await actor.db
        .collection('users')
        .updateOne({ _id: user._id }, { $set: { recoveryCodes: hashes.map((hash) => ({ hash, usedAt: null })) } });
      await audit.record(actor.db, {
        action: 'auth.recovery.regenerated',
        actor: { type: 'user', userId: user._id },
        target: { type: 'user', id: user._id },
        ip: req.ip,
      });
      return { recoveryCodes: codes };
    },
  );

  r.post('/api/auth/logout', { config: { auth: anySession } }, async (req, reply) => {
    const actor = req.actor!;
    await audit.record(actor.db, {
      action: 'auth.logout',
      actor: { type: 'user', userId: actor.userId },
      target: { type: 'user', id: actor.userId },
      ip: req.ip,
    });
    await app.sessions.revoke(actor.db, actor.sessionId);
    clearSessionCookie(reply);
    return reply.status(204).send();
  });

  r.post('/api/auth/logout-all', { config: { auth: { level: 'full' } } }, async (req, reply) => {
    const actor = req.actor!;
    await audit.record(actor.db, {
      action: 'auth.logout_all',
      actor: { type: 'user', userId: actor.userId },
      target: { type: 'user', id: actor.userId },
      ip: req.ip,
    });
    await app.sessions.revokeAllForUser(actor.db, actor.userId);
    clearSessionCookie(reply);
    return reply.status(204).send();
  });

  const userOf = (user: UserDoc): MeResponse['user'] => ({
    id: user._id,
    email: user.email,
    name: user.name,
    timezone: user.timezone,
    ...factorsOf(user),
  });

  r.get(
    '/api/me',
    { config: { auth: { level: 'full' } }, schema: { response: { 200: meResponseSchema } } },
    async (req) => {
      const actor = req.actor!;
      const user = await actor.db.collection('users').findOne({ _id: actor.userId });
      if (!user) throw new HttpError(401, 'unauthenticated');
      return {
        user: userOf(user),
        csrfToken: actor.csrfToken,
        memberships: await listMemberships(actor.db, actor.userId),
      };
    },
  );

  // Changes only what is sent. The body is checked here, not by the route schema, because this answers 422, not 400.
  r.patch(
    '/api/me',
    { config: { auth: { level: 'full' } }, schema: { response: { 200: z.object({ user: meResponseSchema.shape.user }) } } },
    async (req) => {
      const actor = req.actor!;
      const parsed = updateProfileRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        const badZone = parsed.error.issues.some((i) => i.path[0] === 'timezone');
        throw new HttpError(422, badZone ? 'invalid_timezone' : 'validation');
      }
      const { name, timezone } = parsed.data;
      return actor.db.withTransaction(async (s) => {
        const user = await s.collection('users').findOne({ _id: actor.userId });
        if (!user) throw new HttpError(401, 'unauthenticated');
        const set: { name?: string; timezone?: string } = {};
        if (name !== undefined && name !== user.name) set.name = name;
        if (timezone !== undefined && timezone !== user.timezone) set.timezone = timezone;
        if (Object.keys(set).length === 0) return { user: userOf(user) };
        await s.collection('users').updateOne({ _id: actor.userId }, { $set: set });
        await audit.record(s, {
          action: 'user.profile_updated',
          actor: { type: 'user', userId: actor.userId },
          target: { type: 'user', id: actor.userId },
          before: { name: user.name, timezone: user.timezone },
          after: { name: set.name ?? user.name, timezone: set.timezone ?? user.timezone },
          ip: req.ip,
        });
        return { user: userOf({ ...user, ...set }) };
      });
    },
  );
}
