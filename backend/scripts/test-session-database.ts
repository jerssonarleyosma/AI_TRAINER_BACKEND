import assert from 'node:assert/strict';
import { verifySessionDatabase } from '../src/repositories/session-verification.js';
import { PostgresLoginRateLimiter } from '../src/repositories/login-rate-limit.repository.js';
import { PostgresAuthReadiness } from '../src/services/auth-readiness.service.js';
import { Pool } from 'pg';
import { AuthProviderError } from '../src/errors/auth-provider-error.js';
import { PostgresSessionRepository } from '../src/repositories/session.repository.js';
import { AuthService } from '../src/services/auth.service.js';
import { SessionService } from '../src/services/session.service.js';
import type { AuthGateway, AuthSession } from '../src/types/auth.js';
import type { SessionGateway, VerifiedIdentity } from '../src/types/session.js';
import {
  parseSessionCredential,
  SessionCrypto,
} from '../src/utils/session-crypto.js';

const host = process.argv[2];
if (
  !host?.startsWith('/tmp/opencode/ai-trainer-db-') ||
  !host.endsWith('/socket')
) {
  throw new Error('Solo se permite el socket privado del runner local.');
}
const base = {
  host,
  database: 'postgres',
  port: 5432,
  ssl: false as const,
  connectionTimeoutMillis: 2000,
};
const firstPool = new Pool({ ...base, user: 'backend_sessions_login', max: 1 });
const secondPool = new Pool({
  ...base,
  user: 'backend_sessions_login',
  max: 1,
});
const owner = new Pool({ ...base, user: 'postgres', max: 1 });
for (const pool of [firstPool, secondPool, owner])
  pool.on('error', () => {
    /* Solo cluster local. */
  });
const crypto = new SessionCrypto('3'.repeat(64));
const userId = '00000000-0000-4000-8000-000000000005';
const providerId = '10000000-0000-4000-8000-000000000005';

function deferred() {
  let resolve = () => {};
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const old: AuthSession = {
  accessToken: 'test-only-old-access',
  refreshToken: 'test-only-old-refresh',
  expiresAt: Math.floor(Date.now() / 1000) + 45,
};
const fresh: AuthSession = {
  accessToken: 'test-only-new-access',
  refreshToken: 'test-only-new-refresh',
  expiresAt: Math.floor(Date.now() / 1000) + 3600,
};
const counters = { refresh: 0, revoke: 0, reset: 0 };
let entered = deferred();
let release = deferred();
let hold = false;
let refreshFailure = false;
let wrongIdentity = false;
let resetHold = false;

const gateway: AuthGateway & SessionGateway = {
  register: () => Promise.resolve(),
  login: () => Promise.resolve(old),
  confirmSignup: () => Promise.resolve(),
  requestRecovery: () => Promise.resolve(),
  confirmRecovery: () => Promise.resolve(fresh),
  verifyAccessToken: (token) =>
    Promise.resolve({
      user: {
        id: wrongIdentity ? '00000000-0000-4000-8000-000000000006' : userId,
        email: 'session@example.test',
        emailConfirmedAt: '2026-01-01T00:00:00Z',
      },
      sessionId: providerId,
      expiresAt: token === old.accessToken ? old.expiresAt : fresh.expiresAt,
    } satisfies VerifiedIdentity),
  refreshSession: async () => {
    counters.refresh++;
    entered.resolve();
    if (hold) await release.promise;
    if (refreshFailure) throw new AuthProviderError('unavailable');
    return fresh;
  },
  revokeSession: async () => {
    counters.revoke++;
    await owner.query('delete from auth.sessions where id = $1', [providerId]);
  },
  resetPassword: async () => {
    counters.reset++;
    entered.resolve();
    if (resetHold) await release.promise;
    await owner.query('delete from auth.sessions where id = $1', [providerId]);
  },
};
const auth = new AuthService(gateway, 'https://app.example.test');
const first = new SessionService(
  auth,
  gateway,
  new PostgresSessionRepository(firstPool),
  crypto,
);
const second = new SessionService(
  auth,
  gateway,
  new PostgresSessionRepository(secondPool),
  crypto,
);

async function restoreProvider() {
  await owner.query(
    'insert into auth.sessions (id, user_id) values ($1,$2) on conflict do nothing',
    [providerId, userId],
  );
}
async function stored(cookie: string) {
  const credential = parseSessionCredential(cookie);
  assert(credential);
  const result = await secondPool.query<Record<string, unknown>>(
    'select * from app_private.backend_sessions where id = $1',
    [credential.id],
  );
  return result.rows[0]!;
}
function pass(message: string) {
  console.info(`PASS: ${message}`);
}

try {
  const verificationClient = await firstPool.connect();
  try {
    await verifySessionDatabase(verificationClient, true);
  } finally {
    verificationClient.release();
  }
  console.info('PASS: verificación privada con PostgreSQL local real');
  const readiness = new PostgresAuthReadiness(firstPool, {
    info() {},
    error() {},
  });
  await readiness.check();
  await assert.rejects(
    new PostgresAuthReadiness(owner, { info() {}, error() {} }).check(),
    { code: 'AUTH_NOT_READY', statusCode: 503 },
  );
  const firstLimiter = new PostgresLoginRateLimiter(firstPool, '5'.repeat(64));
  const secondLimiter = new PostgresLoginRateLimiter(
    secondPool,
    '5'.repeat(64),
  );
  const accountAttempts = await Promise.all(
    Array.from({ length: 8 }, (_, index) =>
      (index % 2 ? firstLimiter : secondLimiter).consume('OWNER@example.test'),
    ),
  );
  assert.equal(accountAttempts.filter((attempt) => attempt.allowed).length, 5);
  assert(accountAttempts.every((attempt) => attempt.retryAfter > 0));
  const globalAttempts = await Promise.all(
    Array.from({ length: 65 }, (_, index) =>
      (index % 2 ? firstLimiter : secondLimiter).consume(
        `account-${index}@example.test`,
      ),
    ),
  );
  assert.equal(globalAttempts.filter((attempt) => attempt.allowed).length, 52);
  // El presupuesto RAG comparte tabla, pero no las claves ni contadores de login.
  const firstRagLimiter = new PostgresLoginRateLimiter(
    firstPool,
    '5'.repeat(64),
    'rag',
  );
  const secondRagLimiter = new PostgresLoginRateLimiter(
    secondPool,
    '5'.repeat(64),
    'rag',
  );
  const ragAttempts = await Promise.all(
    Array.from({ length: 12 }, (_, index) =>
      (index % 2 ? firstRagLimiter : secondRagLimiter).consume(userId),
    ),
  );
  assert.equal(ragAttempts.filter((attempt) => attempt.allowed).length, 10);
  assert.equal(
    (await firstLimiter.consume('owner@example.test')).allowed,
    false,
  );
  pass('RAG: cuota compartida por usuario entre pools, separada de login');
  const buckets = await owner.query<{ bucket_key: string }>(
    'select bucket_key from app_private.login_rate_limits',
  );
  assert(buckets.rows.every((row) => /^[a-f0-9]{64}$/.test(row.bucket_key)));
  await owner.query(`
    update app_private.login_rate_limits
    set window_ends_at = clock_timestamp() - interval '1 second'
  `);
  assert((await secondLimiter.consume('owner@example.test')).allowed);
  await assert.rejects(
    new PostgresLoginRateLimiter(owner, '5'.repeat(64)).consume(
      'owner@example.test',
    ),
    { code: 'AUTH_UNAVAILABLE', statusCode: 503 },
  );
  pass(
    'Límite de login compartido entre dos pools, expiración y fallo cerrado',
  );
  // Dos pools independientes representan dos instancias de Vercel.
  const session = await first.start(old, 'login');
  const encrypted = await stored(session.cookie);
  assert(!String(encrypted['encrypted_tokens']).includes(old.refreshToken));
  assert(
    !String(encrypted['secret_hash']).includes(session.cookie.split('.')[1]!),
  );
  pass('Tokens cifrados y secreto opaco solo como hash en PostgreSQL');

  hold = true;
  const pending = first.refresh(session.cookie);
  await entered.promise;
  try {
    await assert.rejects(second.refresh(session.cookie), {
      code: 'SESSION_BUSY',
      statusCode: 409,
    });
    await assert.rejects(second.logout(session.cookie), {
      code: 'SESSION_BUSY',
      statusCode: 409,
    });
  } finally {
    release.resolve();
  }
  await pending;
  hold = false;
  await second.refresh(session.cookie);
  assert.equal(counters.refresh, 1);
  assert.equal((await second.authenticate(session.cookie)).user.id, userId);
  pass(
    'Refresh concurrente entre pools no consume dos veces el token; reintento reutiliza lo persistido',
  );

  await second.logout(session.cookie);
  assert.equal(counters.revoke, 1);
  assert.equal((await stored(session.cookie))['encrypted_tokens'], null);
  await assert.rejects(first.authenticate(session.cookie), { statusCode: 401 });
  await assert.rejects(first.refresh(session.cookie), { statusCode: 401 });
  pass(
    'Logout revoca en Auth sin cascada bloqueante y una respuesta tardía no restaura la sesión',
  );

  await restoreProvider();
  const transient = await first.start(old, 'login');
  const previous = (await stored(transient.cookie))['encrypted_tokens'];
  refreshFailure = true;
  await assert.rejects(first.refresh(transient.cookie), { statusCode: 503 });
  assert.equal((await stored(transient.cookie))['encrypted_tokens'], previous);
  refreshFailure = false;
  await second.refresh(transient.cookie);
  pass(
    'Error transitorio hace rollback y libera el bloqueo para otra instancia',
  );

  const mismatched = await first.start(old, 'login');
  wrongIdentity = true;
  await assert.rejects(first.refresh(mismatched.cookie), { statusCode: 401 });
  wrongIdentity = false;
  assert.equal((await stored(mismatched.cookie))['encrypted_tokens'], null);
  pass(
    'Refresh que cambia de identidad se rechaza y deja revocación persistente',
  );

  const expired = await first.start(old, 'login');
  const credential = parseSessionCredential(expired.cookie)!;
  await owner.query(
    `
    update app_private.backend_sessions set created_at = now() - interval '2 days',
    expires_at = now() - interval '1 day' where id = $1
  `,
    [credential.id],
  );
  await assert.rejects(second.authenticate(expired.cookie), {
    statusCode: 401,
  });
  pass('Se respeta la expiración absoluta de la sesión backend');

  await owner.query('delete from auth.sessions where id = $1', [providerId]);
  await assert.rejects(second.authenticate(transient.cookie), {
    statusCode: 401,
  });
  pass(
    'La revocación externa se comprueba contra auth.sessions sin dar acceso directo a la cuenta técnica',
  );

  const unsafe = new PostgresSessionRepository(owner);
  await assert.rejects(unsafe.read(credential), { reason: 'unavailable' });
  pass('El repositorio rechaza ejecutar como postgres/rol elevado');

  await restoreProvider();
  const recovery = await first.start(fresh, 'recovery');
  await assert.rejects(second.authenticate(recovery.cookie), {
    statusCode: 401,
  });
  await assert.rejects(second.refresh(recovery.cookie), { statusCode: 401 });
  entered = deferred();
  release = deferred();
  resetHold = true;
  const reset = first.resetRecovery(recovery.cookie, 'test-only-password');
  await entered.promise;
  try {
    await assert.rejects(
      second.resetRecovery(recovery.cookie, 'test-only-other-password'),
      { statusCode: 409 },
    );
  } finally {
    release.resolve();
  }
  await reset;
  resetHold = false;
  await assert.rejects(
    second.resetRecovery(recovery.cookie, 'test-only-replayed'),
    { statusCode: 401 },
  );
  assert.equal(counters.reset, 1);
  pass(
    'Recuperación tiene propósito separado y reset concurrente/repetido no se ejecuta dos veces',
  );
} finally {
  await Promise.all([firstPool.end(), secondPool.end(), owner.end()]);
}
