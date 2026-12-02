import assert from 'node:assert/strict';
import {insertWriter, isolated, writers} from './card42b-realtime-stream-fixture.mjs';

const MAX_STREAM_LOCK_HOLD_MS = 50;

await isolated(async (pool,url) => {
  const samples: number[] = [];
  await writers(pool, url, async (client,command) => {
    const {rows:[start]} = await client.query<{at:string}>(`WITH acquired AS MATERIALIZED (
      SELECT pg_advisory_xact_lock(hashtextextended('P2_003_REALTIME_STREAM:CONVERSATION_WORKBENCH',0))
    ) SELECT clock_timestamp()::text AS at FROM acquired`);
    assert.ok(start);
    await insertWriter(client, command);
    return start.at;
  }, async (client,acquiredAt) => {
    const {rows:[sample]} = await client.query<{ms:number}>(
      'SELECT (extract(epoch FROM clock_timestamp()-$1::timestamptz)*1000)::float8 AS ms', [acquiredAt]);
    assert.ok(sample && sample.ms >= 0);
    samples.push(sample.ms);
  });
  assert.equal(samples.length,20);
  samples.sort((left,right) => left-right);
  const percentile = (percent:number) => samples[Math.ceil(samples.length*percent/100)-1];
  const max = samples.at(-1);
  console.log(JSON.stringify({writers:samples.length,unit:'ms',max,p95:percentile(95),p50:percentile(50)}));
  assert.ok(max !== undefined && max < MAX_STREAM_LOCK_HOLD_MS, `max=${max} ms; requires < ${MAX_STREAM_LOCK_HOLD_MS} ms`);
});
