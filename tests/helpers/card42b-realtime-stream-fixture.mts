import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createPostgresPool, type PostgresPool, type PostgresPoolClient} from '../../app/server/src/platform/postgres-pool.mjs';
import {loopbackFixtureTarget, withFixtureMigrations} from '../../app/server/src/platform/loopback-database.mjs';
import {migrateRealtimeStreamTail} from '../../app/server/scripts/realtime-stream-tail-migrate.mjs';
import {getRealtimeReplayWindow, REALTIME_STREAM_NAME, REALTIME_STREAM_TAIL_SQL} from '../../app/server/src/p2-003-realtime-event-log.mjs';
import {appendP2016Realtime} from '../../app/server/src/p2-016-realtime-appender.mjs';
import {p2003EventCommand} from './p2-003-realtime-fixtures.mjs';
import {applyFullSchemaThrough077} from './full-schema-migrations.mjs';

const WRITERS = 20;
const CLIENTS_PER_POOL = 4;
const sessionId = randomUUID();
export const fixtureCommand = (ordinal: number, occurredAt = '2090-01-01 00:00:00', expiresAt = '2090-01-02 00:00:00') => {
  const input = {ordinal, sessionId, occurredAt, expiresAt, payload: {state: '（合成）', ordinal}};
  return p2003EventCommand(input);
};
type Event = {event_id: string; occurred_at: string};
export const tail = async (pool: PostgresPool) => (await pool.query<Event>(REALTIME_STREAM_TAIL_SQL, [REALTIME_STREAM_NAME])).rows[0];

export async function isolated(run: (pool: PostgresPool, databaseUrl: string) => Promise<void>) {
  const raw = process.env.PILOT_DATABASE_URL;
  assert.ok(raw, 'PILOT_DATABASE_URL must identify a loopback PostgreSQL server');
  const {connection, databaseUrl} = loopbackFixtureTarget(raw);
  const name = 'ticket_card42b_s1_' + randomUUID().replaceAll('-', '');
  const url = new URL(databaseUrl);
  url.pathname = '/' + name;
  const admin = createPostgresPool({...connection, database: 'postgres', max: 1});
  let created = false;
  try {
    assert.equal((await admin.query('SHOW server_version_num')).rows[0]?.server_version_num?.toString().slice(0, 2), '18');
    await admin.query(`CREATE DATABASE "${name}" TEMPLATE template0`);
    created = true;
    const pool = createPostgresPool({...connection, database: name, max: 4});
    try {
      await withFixtureMigrations(url.href, async () => {
        await applyFullSchemaThrough077(url.href);
        await run(pool, url.href);
      });
    } finally { await pool.end(); }
  } finally {
    try { if (created) await admin.query(`DROP DATABASE "${name}"`); }
    finally { await admin.end(); }
  }
}

type FixtureCommand = ReturnType<typeof fixtureCommand>;

export async function insertWriter(client: PostgresPoolClient, command: FixtureCommand) {
  assert.equal((await appendP2016Realtime({transaction:client, command})).status, 'INSERTED');
}

export async function writers<Mark>(pool: PostgresPool, databaseUrl: string,
  write: (client: PostgresPoolClient, command: FixtureCommand) => Promise<Mark>,
  afterCommit?: (client: PostgresPoolClient, mark: Mark) => Promise<void>) {
  await migrateRealtimeStreamTail({databaseUrl, mode:'apply'});
  const {connection} = loopbackFixtureTarget(databaseUrl);
  const pools = Array.from({length: Math.ceil(WRITERS / CLIENTS_PER_POOL)}, () => createPostgresPool({...connection, max: CLIENTS_PER_POOL}));
  const clients: PostgresPoolClient[] = [];
  try {
    for (const writerPool of pools) {
      for (let slot = 0; slot < CLIENTS_PER_POOL && clients.length < WRITERS; slot++) clients.push(await writerPool.connect());
    }
    assert.equal(clients.length, WRITERS);
    await Promise.all(clients.map(client => client.query('BEGIN')));
    const results = await Promise.allSettled(clients.map(async (client, index) => {
      let mark: Mark;
      try {
        mark = await write(client, fixtureCommand(index + 1));
        await client.query('COMMIT');
      } catch (error) { await client.query('ROLLBACK'); throw error; }
      if (afterCommit) await afterCommit(client, mark);
    }));
    for (const result of results) if (result.status === 'rejected') throw result.reason;
  } finally {
    for (const client of clients) client.release(true);
    await Promise.all(pools.map(writerPool => writerPool.end()));
  }
  const events = (await pool.query<Event>('SELECT event_id,occurred_at FROM conversation.realtime_event ORDER BY event_id')).rows;
  assert.equal(events.length, WRITERS);
  for (const [index,event] of events.entries()) {
    const previous = events[index-1];
    if (previous) {
      assert.equal(BigInt(event.event_id), BigInt(previous.event_id)+1n);
      assert.ok(event.occurred_at >= previous.occurred_at);
    }
  }
  assert.deepEqual(await tail(pool), events.at(-1));
  assert.equal((await getRealtimeReplayWindow({pool})).high_watermark_event_id, events.at(-1)?.event_id);
}
