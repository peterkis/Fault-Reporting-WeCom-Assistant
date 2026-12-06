# Card 42B evidence — S1: realtime stream lock

Scope: migration 078 and the retained tail of `CONVERSATION_WORKBENCH`. [Lock inventory and D10 findings](42b-stream-lock-call-sites.md); [S4 global lock order](42b-lock-order.md); [S3b FOR SHARE / FOR KEY SHARE lock strength](42b-for-share.md). Functional verification is separate from performance acceptance. No site traffic, real sends, role changes or release authorization.

## What the index represents

`conversation_realtime_stream_tail_idx` indexes `(stream_name, occurred_at DESC, event_id DESC)`. The last two keys are native timestamp and bigint, not display text. A writer holding the existing transaction advisory lock reads at most one tail row through this access path; PostgreSQL is free to choose a scan on tiny tables. No duplicate head row, backfill, or second retention protocol. Under the existing lock an inserted event cannot predate the retained tail; equal timestamps order by numeric ID. A rollback, replay or expired source does not advance the retained head. Sequence values need not be gap-free across rollbacks or `ON CONFLICT`; the consecutive-ID assertion is only for distinct successful writers in a fresh fixture. After a full purge the retained tail is empty: the replay high watermark still includes the durable retention floor, but a purged timestamp does **not** pin the next publication clock. This is existing behavior.

078 is a registered, reversible performance index on the post-022 schema. Its CLI defaults to check; use `--apply` and `--rollback` explicitly, only on an owned S1 fixture. Duplicate apply checks the marker checksum and actual index, not just the name. No change to historical 012/022 checksums, P2-003 table layout, or the 077 expiry index. Both HUMAN_WORKBENCH and P2_016 now require the 078 marker, its checkout-byte SHA-256, and the exact index shape. Their read-only readiness SELECT uses the same catalog predicate as 078; rollback intentionally makes readiness false until 078 is reapplied.

Round-two verification: the regression suite checks that a stale stored digest does not override the actual source fields: after changing only the stored publisher version, the old version conflicts and the matching version replays the original ID. Schema version, publication and expiry times are excluded from source identity. The PG fixture asserts both release guards in a read-only transaction before migration, after index removal, with reversed ID ordering, with a bad marker checksum, and after restoration. A separate disposable Git fixture checks that the staged migration digest matches the checkout under both `core.autocrlf=true` and `false`, using the repository’s LF attributes. These are functional checks, not timing evidence.

From repo root after the build, with `PILOT_DATABASE_URL` pointing to the **owned fixture**, run `node .build/runtime/app/server/scripts/realtime-stream-tail-migrate.mjs --check` (or `--apply` / `--rollback`). Separately, the functional test uses `EXPLAIN (COSTS OFF, FORMAT JSON)` with sequential scans disabled to verify that the tail index **can** satisfy the order without a Sort. This does not execute the SELECT or establish which plan the default planner chooses on representative data.

The 078 LF SQL SHA-256 is `d84a99c7348d4c6bc40d745e21a5f98184feafda73a23a55a027ffdf00d8b541`. First apply rechecks the name under the event-table lock and uses strict `CREATE INDEX`. A second session winning that name leaves its index intact and no 078 receipt. With registry uniqueness deliberately removed on the fixture, both release guards and all three CLI modes reject conflicting receipts in either insertion order and two identical valid receipts. Rollback cannot remove the index or those receipts. See the [operator sequence](../../../runbooks/human-workbench-runtime.md#078-实时流尾索引) before starting upgraded roles.

## Quiet-machine EXPLAIN evidence — RUN 2026-12-02 (orchestrator), two time distributions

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

Two quiet runs on one machine, each in its own fresh database. **Run A** writes 500 events per transaction, and **Run B** writes one event per transaction. All plans are in [42b-stream-tail-explain.txt](42b-stream-tail-explain.txt). Times are single warm runs; what the evidence shows is the plan shape.

**(a) The change as shipped: old production SQL on 077 compared with new production SQL on 078.**

| Path | Old SQL, 077 index set | New SQL, 078 installed |
| --- | --- | --- |
| Publication clock | `max(occurred_at)`: Seq Scan 50,000 rows → Aggregate. A 4.696 ms, B 4.526 ms | Limit over Index Only Scan `conversation_realtime_stream_tail_idx`, 1 row, no Sort. A 0.006 ms, B 0.005 ms |
| Tail / monotonic-append guard | `ORDER BY occurred_at DESC, event_id::text DESC`: Seq Scan 50,000 → top-N Sort. A 10.677 ms, B 10.610 ms | Limit over Index Only Scan, 1 row, no Sort. A 0.004 ms, B 0.004 ms |

**(b) The index alone: new SQL held fixed, without 078 and with 078.**

| Path | New SQL, no 078 index | New SQL, 078 installed |
| --- | --- | --- |
| Publication clock | Seq Scan 50,000 → top-N Sort → Limit. A 5.408 ms, B 5.697 ms | Index Only Scan, 1 row, no Sort. A 0.006 ms, B 0.005 ms |
| Tail guard | Seq Scan 50,000 → top-N Sort → Limit. A 5.451 ms, B 5.626 ms | Index Only Scan, 1 row, no Sort. A 0.004 ms, B 0.004 ms |

**Stored time distribution.** The fixture passes `occurred_at` values one second apart. The appender ignores them and stores the database publication time, which has second precision and is shared within a transaction. The values actually stored were:

| Run | Distinct `occurred_at` | Rows per timestamp, max / median | Range |
| --- | --- | --- | --- |
| A (500 per transaction) | 96 | 1000 / 500 | 2026-12-02 09:42:27–09:47:09 |
| B (1 per transaction) | 295 | 1114 / 137 | 2026-12-02 09:47:28–09:52:22 |

Every timestamp is duplicated. The index's `event_id DESC` key breaks the ties, so the new production queries read exactly one index tuple in both runs. The old text-cast query (`event_id::text`, removed by this change) can only use the index's `occurred_at` prefix. With 078 installed it needs an Incremental Sort over the newest timestamp group: 501 tuples in A (0.084 ms) and 40 in B (0.012 ms). That cost depends on the size of the group, which is why the earlier single-run "501 rows" figure reflected the batch size and not the index.

**Run identity.** Branch head `7982b4f7` plus the uncommitted dev6 fixes (the EXPLAIN SQL is unchanged by them). PostgreSQL 18.6 on an Apple M5 Pro: a local development machine, not the Windows i3/i5 target. One disposable `ticket_card42b_s1_*` database per run, created by the S1 fixture (`isolated`) and dropped afterwards. 50,000 synthetic 「（合成）」 events per run, written through `appendP2016Realtime` with `fixtureCommand`. Default planner settings, with sequential scans enabled. `ANALYZE conversation.realtime_event` before each state, and each statement run three times before its `EXPLAIN (ANALYZE, BUFFERS)`. No Codex run or browser test was active.

Check that each new plan stops at `Limit` over the tail index without sorting or scanning the stream. If not, retain the actual plan and fixture details; do not mark it passed.

## Quiet-machine 20-writer acceptance — RUN 2026-12-02 (orchestrator): PASS

After `npm run migration:typecheck` then `npm run migration:build`, set `PILOT_DATABASE_URL` to the loopback **postgres maintenance DB**. Run:

```sh
node .build/runtime/tests/helpers/card42b-realtime-stream-benchmark.mjs
```

Only this manual benchmark samples the PG wall clock; `pr-core` runs functional checks without timing. Both use the same disposable prefixed DB fixture and 20 independent connections with transactions open before launching the writes. Each writer reads `clock_timestamp()` on the server immediately after its advisory lock is granted. Once the client receives a successful `COMMIT` acknowledgement, it sends a second clock query on the same connection. The difference excludes the advisory wait and includes the append, intermediate round trips, commit (including any synchronous WAL flush), and the trip back to the server after acknowledgement. The endpoint is conservative: it is later than lock release, not the exact release time. This is not whole-request latency or a bound on longer business transactions. Record the emitted JSON (`writers`, `unit`, `max`, `p95`, `p50`, nearest-rank percentiles) and process exit status. Acceptance is strictly `max < 50 ms`. The historical runs below stopped **before** COMMIT; they do not establish a pass for this commit-inclusive measurement.

| Fixture / machine / build identity | 20-writer output | Result |
| --- | --- | --- |
| Head `1eeab493`, PostgreSQL 18.6, Apple M5 Pro, quiet machine (no Codex or browser run), three consecutive runs | 1: `{"writers":20,"unit":"ms","max":5.14,"p95":2.966,"p50":2.49}` · 2: `{"writers":20,"unit":"ms","max":7.095,"p95":2.908,"p50":2.52}` · 3: `{"writers":20,"unit":"ms","max":8.607,"p95":2.818,"p50":2.513}`; exit 0 each | PASS: `max < 50 ms` in all three |
| **Commit-inclusive measurement.** Head `7982b4f7` plus the dev6 benchmark change. PostgreSQL 18.6 with `synchronous_commit=on`, `fsync=on`, `wal_sync_method=open_datasync`, on an Apple M5 Pro. Quiet machine (no Codex or browser run), three consecutive runs. | 1: `{"writers":20,"unit":"ms","max":4.851,"p95":3.13,"p50":2.613}` · 2: `{"writers":20,"unit":"ms","max":5.393,"p95":3.595,"p50":2.697}` · 3: `{"writers":20,"unit":"ms","max":4.806,"p95":3.152,"p50":2.681}`. Exit 0 each. | **PASS:** `max < 50 ms` in all three, including commit. |
