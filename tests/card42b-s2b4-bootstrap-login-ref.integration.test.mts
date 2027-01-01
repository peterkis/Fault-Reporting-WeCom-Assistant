import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { IncomingMessage } from 'node:http';
import { createP2016Runtime } from './helpers/isolated-workbench-runtime.mjs';
import { createP2G1TestAuthentication } from '../app/server/src/p2-g1-test-authentication.mjs';
import type { PostgresPool } from '../app/server/src/platform/postgres-pool.mjs';
import { assertNoP2015Residual } from './helpers/p2-015-postgres-harness.mjs';
import { withWeb01Fixture } from './helpers/web01-workbench-fixture.mjs';

const prefix = 'ticket_card42b_s2b4_';
const bootstrap = '/api/lifecycle/bootstrap';
const sessionCookie = '__Host-wecom_workbench_session';
const csrfCookie = '__Host-wecom_workbench_csrf';
const hash = (value: string) => createHash('sha256').update(value).digest('hex');

interface AuthFixture {
  pool: PostgresPool;
  databaseName: string;
  backendOrigin: string;
  origin: string;
  principals: { id: string }[];
}

function cookieValue(response: Response, name: string): string {
  const pair = response.headers.getSetCookie().find(value => value.startsWith(name + '='));
  const value = pair?.split(';', 1)[0]?.slice(name.length + 1);
  assert.ok(value, 'expected the authentication adapter to set ' + name);
  return value;
}

async function login(base: string, code: string) {
  const start = await fetch(base + '/workbench/login', { redirect: 'manual' });
  assert.equal(start.status, 302);
  const location = start.headers.get('location');
  assert.ok(location);
  const state = new URL(location).searchParams.get('state');
  assert.ok(state);
  const intent = cookieValue(start, '__Host-wecom_workbench_intent');
  const callback = await fetch(base + '/workbench/callback?' + new URLSearchParams({ code, state }), {
    redirect: 'manual', headers: { cookie: '__Host-wecom_workbench_intent=' + intent },
  });
  assert.equal(callback.status, 303);
  const token = cookieValue(callback, sessionCookie), csrf = cookieValue(callback, csrfCookie);
  return { token, csrf, cookie: sessionCookie + '=' + token + '; ' + csrfCookie + '=' + csrf };
}

async function storedSessionId(pool: PostgresPool, principalId: string, token: string): Promise<string> {
  const result = await pool.query<{ session_id: string }>(
    'SELECT session_id::text FROM pilot_ticket.workbench_auth_session WHERE principal_id=$1 AND session_token_hash=$2',
    [principalId, hash(token)],
  );
  const row = result.rows[0];
  assert.ok(result.rows.length === 1 && row);
  return row.session_id;
}

async function readBootstrap(base: string, headers: Record<string, string>) {
  const response = await fetch(base + bootstrap, { headers });
  assert.equal(response.status, 200);
  return await response.json() as Record<string, unknown>;
}

test('two WeCom logins yield distinct stable references, and only credentials authorize requests（合成）', async () => {
  assert.ok(process.env.PILOT_DATABASE_URL);
  const codes = ['login-one-s2b4', 'login-two-s2b4'];
  await withWeb01Fixture(async ({ pool, databaseName, backendOrigin, origin, principals }: AuthFixture) => {
    assert.ok(databaseName.startsWith(prefix));
    const principalId = principals[0]?.id;
    assert.ok(principalId);
    const sessions: Array<Awaited<ReturnType<typeof login>> & { ref: string; id: string }> = [];
    for (const code of codes) {
      const session = await login(backendOrigin, code);
      const { login_ref: ref, principal_id, csrf_token } = await readBootstrap(backendOrigin, { cookie: session.cookie });
      assert.equal(principal_id, principalId);
      assert.equal(csrf_token, session.csrf);
      assert.ok(typeof ref === 'string' && /^[a-f0-9]{64}$/u.test(ref));
      const id = await storedSessionId(pool, principalId, session.token);
      assert.equal(ref, hash('workbench-login-ref:v1\0' + id));
      sessions.push({ ...session, ref, id });
    }
    const [first, second] = sessions;
    assert.ok(first && second);
    assert.notEqual(first.ref, second.ref);
    for (const session of sessions) {
      assert.equal((await readBootstrap(backendOrigin, { cookie: session.cookie })).login_ref, session.ref);
      for (const { id, token, csrf } of sessions) {
        for (const secret of [id, token, csrf]) {
          assert.ok(session.ref !== secret && !session.ref.includes(secret.toLowerCase()), 'reference disclosed a credential or session UUID');
        }
      }
    }
    const asCookie = await fetch(backendOrigin + bootstrap, { headers: { cookie: sessionCookie + '=' + first.ref } });
    assert.equal(asCookie.status, 401);
    const asBearer = await fetch(backendOrigin + bootstrap, { headers: { authorization: 'Bearer ' + first.ref } });
    assert.equal(asBearer.status, 401);
    const logout = (header: string) => fetch(backendOrigin + '/workbench/logout', {
      method: 'POST', headers: { cookie: first.cookie, origin, 'x-csrf-token': header },
    });
    const badCsrf = await logout(first.ref);
    assert.equal(badCsrf.status, 403);
    assert.deepEqual(await badCsrf.json(), { error: { code: 'WORKBENCH_CSRF_INVALID', retryable: false } });
    assert.equal((await readBootstrap(backendOrigin, { cookie: first.cookie })).login_ref, first.ref);
    assert.equal((await logout(first.csrf)).status, 200);
    assert.equal((await fetch(backendOrigin + bootstrap, { headers: { cookie: first.cookie } })).status, 401);

    const localOrigin = 'http://127.0.0.1', bearer = randomUUID();
    const local = createP2G1TestAuthentication({ pool, principalId, publicOrigin: localOrigin });
    const runtime = createP2016Runtime({
      pool, publicOrigin: localOrigin, externalSendEnabled: false, flags: { TICKET_LIFECYCLE_WORKBENCH_ENABLED: true },
      workbenchAuthentication: {
        authenticate: async (req: IncomingMessage) => {
          const context = { principal_id: principalId, expires_epoch_ms: String(Date.now() + 60_000) };
          if (req.headers.authorization === 'Bearer ' + bearer) return { ...context, auth_method: 'BEARER' as const };
          if (req.headers.cookie === 'test=missing') return { ...context, auth_method: 'COOKIE' as const };
          if (req.headers.cookie === 'test=malformed') return { ...context, auth_method: 'COOKIE' as const, session_id: 'invalid' };
          return local.authenticate(req);
        },
      },
    });
    try {
      const started = await runtime.start();
      assert.ok('address' in started);
      const base = localOrigin + ':' + started.address.port;
      assert.equal((await readBootstrap(base, { authorization: 'Bearer ' + bearer })).login_ref, null);
      assert.equal((await fetch(base + bootstrap, { headers: { authorization: 'Bearer ' + second.ref } })).status, 401);
      const localCookie = local.browserCookie();
      assert.equal((await readBootstrap(base, { cookie: localCookie.name + '=' + localCookie.value })).login_ref, null);
      for (const cookie of ['test=missing', 'test=malformed']) {
        const denied = await fetch(base + bootstrap, { headers: { cookie } });
        assert.equal(denied.status, 401);
        assert.deepEqual(await denied.json(), { error: { code: 'WORKBENCH_UNAUTHENTICATED', retryable: false } });
      }
    } finally {
      await runtime.stop();
    }
  }, { realWorkbenchAuthentication: true, workbenchLoginCodes: codes, namePrefix: prefix });
  await assertNoP2015Residual({ databaseUrl: process.env.PILOT_DATABASE_URL });
});
