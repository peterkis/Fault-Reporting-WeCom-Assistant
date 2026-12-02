# Card 42B evidence — S1: realtime stream lock

Scope: migration 078 and the retained tail of `CONVERSATION_WORKBENCH`. [Lock inventory and D10 findings](42b-stream-lock-call-sites.md). Functional verification is separate from performance acceptance. No site traffic, real sends, role changes or release authorization.

## What the index represents

`conversation_realtime_stream_tail_idx` indexes `(stream_name, occurred_at DESC, event_id DESC)`. The last two keys are native timestamp and bigint, not display text. A writer holding the existing transaction advisory lock reads at most one tail row through this access path; PostgreSQL is free to choose a scan on tiny tables. No duplicate head row, backfill, or second retention protocol. Under the existing lock an inserted event cannot predate the retained tail; equal timestamps order by numeric ID. A rollback, replay or expired source does not advance the retained head. Sequence values need not be gap-free across rollbacks or `ON CONFLICT`; the consecutive-ID assertion is only for distinct successful writers in a fresh fixture. After a full purge the retained tail is empty: the replay high watermark still includes the durable retention floor, but a purged timestamp does **not** pin the next publication clock. This is existing behavior.

078 is a registered, reversible performance index on the post-022 schema. Its CLI defaults to check; use `--apply` and `--rollback` explicitly, only on an owned S1 fixture. Duplicate apply checks the marker checksum and actual index, not just the name. No change to historical 012/022 checksums, P2-003 table layout, or the 077 expiry index. Both HUMAN_WORKBENCH and P2_016 now require the 078 marker, its checkout-byte SHA-256, and the exact index shape. Their read-only readiness SELECT uses the same catalog predicate as 078; rollback intentionally makes readiness false until 078 is reapplied.

Round-two verification: the regression suite checks that a stale stored digest does not override the actual source fields: after changing only the stored publisher version, the old version conflicts and the matching version replays the original ID. Schema version, publication and expiry times are excluded from source identity. The PG fixture asserts both release guards in a read-only transaction before migration, after index removal, with reversed ID ordering, with a bad marker checksum, and after restoration. A separate disposable Git fixture checks that the staged migration digest matches the checkout under both `core.autocrlf=true` and `false`, using the repository’s LF attributes. These are functional checks, not timing evidence.

From repo root after the build, with `PILOT_DATABASE_URL` pointing to the **owned fixture**, run `node .build/runtime/app/server/scripts/realtime-stream-tail-migrate.mjs --check` (or `--apply` / `--rollback`). Separately, the functional test uses `EXPLAIN (COSTS OFF, FORMAT JSON)` with sequential scans disabled to verify that the tail index **can** satisfy the order without a Sort. This does not execute the SELECT or establish which plan the default planner chooses on representative data.

The 078 LF SQL SHA-256 is `d84a99c7348d4c6bc40d745e21a5f98184feafda73a23a55a027ffdf00d8b541`. First apply rechecks the name under the event-table lock and uses strict `CREATE INDEX`. A second session winning that name leaves its index intact and no 078 receipt. With registry uniqueness deliberately removed on the fixture, both release guards and all three CLI modes reject conflicting receipts in either insertion order and two identical valid receipts. Rollback cannot remove the index or those receipts. See the [operator sequence](../../../runbooks/human-workbench-runtime.md#078-实时流尾索引) before starting upgraded roles.

## Quiet-machine EXPLAIN evidence — RUN 2026-12-02 (orchestrator)

Orchestrator: use the **same populated synthetic** `ticket_card42b_s1_*` DB on local PG18, first at 077 and then at 078. Record build/revision, DB version, fixture seed/count, warm/cold policy and planner settings. Run `ANALYZE conversation.realtime_event` in both states; do not disable sequential scans. Use `EXPLAIN (ANALYZE, BUFFERS)` before **each** SELECT. Do not paste production data or credentials.

```sql
-- Before 078: baseline publication clock, then raw tail (including its text output alias).
SELECT GREATEST(platform.local_now(), COALESCE(max(occurred_at), platform.local_now())) AS at
FROM conversation.realtime_event WHERE stream_name='CONVERSATION_WORKBENCH';
SELECT occurred_at,event_id::text FROM conversation.realtime_event
WHERE stream_name='CONVERSATION_WORKBENCH' ORDER BY occurred_at DESC,event_id DESC LIMIT 1;

-- After 078: same two paths, using precisely the production ordering.
SELECT GREATEST(platform.local_now(), (SELECT occurred_at FROM (
  SELECT event.event_id,event.occurred_at FROM conversation.realtime_event AS event
  WHERE event.stream_name='CONVERSATION_WORKBENCH' ORDER BY event.occurred_at DESC,event.event_id DESC LIMIT 1
) AS tail)) AS at;
SELECT event.event_id,event.occurred_at FROM conversation.realtime_event AS event
WHERE event.stream_name='CONVERSATION_WORKBENCH' ORDER BY event.occurred_at DESC,event.event_id DESC LIMIT 1;
```

| Paste complete plan (rows, loops, buffers, sort, chosen index) | Baseline 077 | With 078 |
| --- | --- | --- |
| Publication clock | Seq Scan 50,000 rows → top-N Sort → Limit; 5.595 ms (production query); `max()` form Seq Scan + Aggregate 4.649 ms | Limit over Index Only Scan `conversation_realtime_stream_tail_idx`, 1 row, no Sort; 0.005 ms |
| Raw monotonic-append guard | Seq Scan 50,000 rows → top-N Sort → Limit; 5.634 ms | Limit over Index Only Scan `conversation_realtime_stream_tail_idx`, 1 row, no Sort; 0.004 ms |

Run identity: branch head `1eeab493` (S1 merged with main `7bb3d1ae`, which contains 079 and S2a); PostgreSQL 18.6 on Apple M5 Pro (local development machine, not the Windows i3/i5 target); one disposable `ticket_card42b_s1_*` database created by the S1 fixture (`isolated`), dropped afterwards; 50,000 synthetic「（合成）」events written through `appendP2016Realtime` with `fixtureCommand`, `occurred_at` one second apart; default planner settings (sequential scans enabled); `ANALYZE conversation.realtime_event` before each state; each statement run three times before its `EXPLAIN (ANALYZE, BUFFERS)`. No Codex run or browser test was active. Complete plans: [42b-stream-tail-explain.txt](42b-stream-tail-explain.txt).

The pre-078 text-cast tail query (`event_id::text`, the 077 code path, no longer used after this change) still needs an Incremental Sort over 501 index rows with 078 installed (0.098 ms); the production queries above need none. Times are single warm runs on a development machine: the evidence is the plan shape, not the latency.

Check that each new plan stops at `Limit` over the tail index without sorting or scanning the stream. If not, retain the actual plan and fixture details; do not mark it passed.

## Quiet-machine 20-writer acceptance — RUN 2026-12-02 (orchestrator): PASS

After `npm run migration:typecheck` then `npm run migration:build`, set `PILOT_DATABASE_URL` to the loopback **postgres maintenance DB**. Run:

```sh
node .build/runtime/tests/helpers/card42b-realtime-stream-benchmark.mjs
```

Only this manual benchmark samples the PG wall clock; the `pr-core` entry runs four unconditional functional cases. Both use the same disposable prefixed DB fixture and 20 independent connections with transactions open before launching the writes. The benchmark samples **after** advisory acquisition and immediately **before** COMMIT, excluding the queue and commit acknowledgement. It includes intermediate round trips and reentrant appender calls. This is not whole-request latency or a timing bound on the longer business transactions in the inventory. Record the emitted JSON (`writers`, `unit`, `max`, `p95`, `p50`, nearest-rank percentiles) and process exit status. Acceptance is strictly `max < 50 ms`, not `p95 < 50 ms`.

| Fixture / machine / build identity | 20-writer output | Result |
| --- | --- | --- |
| Head `1eeab493`, PostgreSQL 18.6, Apple M5 Pro, quiet machine (no Codex or browser run), three consecutive runs | 1: `{"writers":20,"unit":"ms","max":5.14,"p95":2.966,"p50":2.49}` · 2: `{"writers":20,"unit":"ms","max":7.095,"p95":2.908,"p50":2.52}` · 3: `{"writers":20,"unit":"ms","max":8.607,"p95":2.818,"p50":2.513}`; exit 0 each | PASS: `max < 50 ms` in all three |
