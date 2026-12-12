# 42B-4 · Worker row claims (migration 079)

The S5 inventory at `13fa88c8` covered 11 executable statements in eight modules. Four ran in the human workbench, four depended on configuration, and three were outside that wiring. The inventory and timings below describe that revision.

At `e1437dea`, S4 also claims source intake parents in ID order, uses `FOR NO KEY UPDATE SKIP LOCKED` for the intake, and discovers binding candidates before locking their journeys and then their legs. The other nine S5 claim statements retain their SQL. The original harness consumes one label per locking SELECT and has the S5 list. Its archived labels apply to that list. [42D plans for the changed paths](42d-claims-explain.txt) · [S4 lock order](42b-lock-order.md)

## Per-site decisions

`now` means the claim's bound physical epoch or its SQL clock, not the timestamp in a display column. Site paths are relative to `app/server/src/`. The named indexes support the specified access path; this is not a claim about which plan PostgreSQL chooses for a given distribution.

| File : function | Human MVP wiring | Eligibility and dequeue order | Index / decision | Transaction and external boundary (D7) |
|---|---|---|---|---|
| `p2-015-worker.mts` : `processDueBatch` | **Yes.** The P2-016 adapter constructs this worker; the human turn passes both rule-first and manual-review flags. | Candidate discovery orders by last message time, intake ID **before** the claim. Claim is one exact intake UUID, not DISMISSED; no sort. | `service_intake_pkey`; no queue index for this point lookup. | Directory preparation precedes `BEGIN`. Under the realtime lock: recheck intake, evaluate local rules, write decisions, tickets/reviews/outbox and projections; commit. No sender or provider in the claim. Keep atomic. |
| `p2-016-conversation-binding.mts` : `reconcileP2016ConversationBindings` | **Yes.** The same adapter invokes it in `afterBatch`, even if a batch processes no intake. | Missing leg thread or session; ID beyond optional cursor. Provider/bot/reporter, source message, unique session, thread and existing half-binding must agree. Order `leg.id`, limit 20. | **079 `channel_leg_missing_binding_idx`**: ID order within only incomplete legs. 076's separate thread/session FK keys do not provide this ordered subset. | After batch commit, separate transaction: realtime lock, lock leg and journey, validate identity hashes and fill only absent bindings; commit. DB/local hash only. |
| `p1-010-ticket-auto-completion.mts` : `runAutoCompleteReminders` | **Yes.** Human extension passes limit 20. | RESOLVED, non-null deadline in `(now, now + reminder lead]`, no previous reminder. Order deadline epoch, ticket UUID. | Reuse `pilot_ticket_auto_complete_epoch_idx` (022, renamed by 073): non-null deadline range and both order keys. Status and reminder are residual checks. | Lock bounded ticket batch, record reminder and project notification/realtime rows; commit. No external send. |
| `p1-010-ticket-auto-completion.mts` : `runAutoComplete` | **Yes.** Runs after reminders, limit 20. | RESOLVED, non-null deadline `<= now`, reminder already recorded. Same order. | Same partial deadline index. Qualify `ticket.id` so the sort uses UUID, not the `id::text` output alias. Resolve sets the deadline; confirm, reopen and auto-complete clear it. | System action, version check, ticket event, deadline clearing and projection share the transaction. Splitting would separate claim from the action it protects. |
| `p2-004-communication-delivery-worker.mts` : `claimOne` | **Conditional.** `runWorker` enables the unified sender lane with `P2_G1_SENDER_ENABLED`. | Optional exact UUID; PENDING and due, or LEASED and expired. Target advisory lock and SENT/live-SENDING window cap. Order priority, next-attempt epoch, creation time, UUID; limit 1. | **079 `delivery_claim_priority_epoch_idx`** on that order, PENDING/LEASED only; PK also available for exact UUID. 020 starts with local deadline, 022 with status; neither provides the batch order. | Claim LEASED + token and commit; admission and SENDING/STARTED attempt commit separately, then sender IPC/provider **outside** those transactions. Finalize by token/attempt. No change to idempotency or retry. |
| `p2-004-communication-delivery-worker.mts` : `recoverExpiredSending` | **Conditional.** Same sender lane, before claiming new work. | SENDING with expired lease; order expiry epoch, UUID, bounded limit. | **079 `delivery_sending_recovery_epoch_idx`**. 020 indexes local expiry, 022 has an intervening next-attempt key. Qualify `delivery.id` to sort native UUID. | Lock deliveries; mark delivery and STARTED attempt UNKNOWN / RECONCILIATION_REQUIRED in one transaction. Never call the sender or requeue an uncertain send. |
| `ticket-reporter-profiles.mts` : `claim` | **Conditional.** Human worker constructs the ticket-profile worker when reporter directory settings exist. | Matching bot or configured Web scope and matching source/journey identity; PENDING/PARTIAL, attempts < 8, due, lease absent/expired. Order next-attempt epoch, ticket UUID; limit 1. | Reuse 067 `ticket_reporter_profile_due`, same states and order. Identity, remaining attempts and lease are residual checks. | Stamp attempt, token, lease and backoff; commit before directory lookup. Write results with token and current source/identity checks. Exhausted leases retain their existing recovery behavior. |
| `yxx-h5-media.mts` : `processNextTranscode` | **Conditional.** The H5-enabled human worker mounts private storage and media tools. | Current unexpired READY/BOUND original, matching live binding when attached, lease absent or older than 60 s. Pending voice/video playback; flags add image playback and image/video thumbnails. Order created epoch, media UUID; limit 1. | 079 installs one ordered media index: `web_media_pending_playback_claim_idx` on 065 (pending playback only), or `web_media_pending_derivative_idx` with 066 (playback or pending thumbnail). 070 needs no further 079 change. TTL, binding and lease stay in SQL. | Selecting and writing the token happen in one CTE/transaction. After commit: private-file reads, conversion, current-token check, file output and guarded status update. No file or codec call inside claim. |
| `p1-007-notification-outbox.mts` : `claimOne(null)` | **No.** Legacy `notification.*` delivery adapter, not the human `communication.*` sender. | Due PENDING or expired SENDING; per-channel/target advisory and rate checks. Order cross-table CASE (waiting requester/URGENT, HIGH, else), next-attempt epoch, creation time; limit 1. | 005 `notification_delivery_claim_idx`, 022 `notification_delivery_claim_epoch_idx` help filter; neither can order a CASE spanning ticket and outbox. **Unchanged, out of scope** (D6/D7); capture its plan, no speculative index. | Stamp SENDING/lease and commit, call legacy sender, finalize in a new transaction. Do not import unified UNKNOWN semantics into this legacy lane. |
| `p1-007-notification-outbox.mts` : `claimOne(id)` | **No.** Same unmounted legacy adapter, explicit delivery. | Exact UUID plus the same eligibility, target lock and rate cap; no ORDER BY. | `notification.delivery` PK. **Unchanged, out of scope.** | Same already-separated external sender and write-back. |
| `yxx-h5-v2-profile-enricher.mts` : `runOnce` | **No.** H5 enricher needs its own directory port and current-member verifier. The human H5 runtime receives neither; its separately configured ticket-profile worker is not this job. | Live signed APP_OPEN_USERID Web binding, source/intake/journey match, all retention checks, eligible unresolved profile and snapshot, retry absent/due. Order binding `created_at,intake_id`; limit 1. | `web_binding_pending_idx` serves a different revision predicate/order; no matching dequeue index. **Unchanged, out of scope.** | Claim advances retry/attempt, then commits. Local proof, member and directory checks precede a separately guarded snapshot write. |

The active/conditional distinction follows [human role wiring](../../../../app/server/scripts/human-workbench-role.mts), the [P2-016 adapter](../../../../app/server/src/p2-016-orchestration-adapters.mts), [split-process sender](../../../../app/server/scripts/p2-g1-process-role.mts) and [H5 worker](../../../../app/server/src/yxx-h5-runtime.mts). The plan's example treating the standalone P2-015 lane as legacy does not remove its shared claim from the human runtime. None of the 11 sites requires a new transaction split; no in-scope external call was found that would wait inside an idle claim transaction (D10).

## Installation and rollback boundaries

Both media profiles require the three delivery/binding indexes. With 065 alone there is no thumbnail-column dependency. Installing 066 later makes 079 report `PENDING` only when the previously installed playback index and all three common indexes are intact. Before restarting the Worker or using the limited-write path, reapply 079 to replace just that playback index, then check for `NOOP_ALREADY_APPLIED`. A missing or altered index is drift, not permission to rebuild it.

Rollback takes DDL-conflicting locks in fixed order (delivery, channel leg, media upload), locks the receipt, and checks object identity and definition again before dropping anything. A replacement during a wait aborts the transaction and leaves the receipt and replacement in place. The catalog reader normalizes identifier quoting and search path for the probe only; callers keep their settings.

079 locks and rechecks both prerequisite receipts after waiting for the target tables. If 076 or 077 rolled back first, 079 cannot install. If 079 installs first, either predecessor rollback refuses: it checks for 079 before DDL and again in a fresh snapshot after deleting its own receipt, before commit. An already-installed 079 with a missing predecessor fails readiness and check/apply; its ownership-checked rollback remains available for recovery.

## EXPLAIN on an isolated PG18 database

After `npm run migration:typecheck` and `npm run migration:build`, set `PILOT_DATABASE_URL` to the authorized **loopback `postgres` control DB**. Each invocation creates and drops its own `ticket_card42b_s5_explain_*` database and private temporary media directory. The control DB is never migrated. The [harness](../../../../tests/helpers/skip-locked-claims-explain.mts) uses synthetic fixtures and the actual worker methods, intercepts the claim on its transaction client, and passes its actual SQL and parameters to PostgreSQL. A savepoint rolls back even the media lease UPDATE. The worker sees an empty result; no sender, directory or transcoder is invoked by the intercepted claims.

Omitting `--scale` keeps the small eligible fixture. With `--scale 50000`, its candidates stay in place while the harness adds the following completed work **before** running `ANALYZE`. These are synthetic workload assumptions for a small 2-core/4-GB workbench, not observed production rates.

| Background at 50,000 | Rows added | Reason for the ratio |
|---|---:|---|
| Unified deliveries | 50,000 SENT, with matching messages and outboxes | About 137 deliveries/day across a year, four notifications per modeled ticket. Archived targets are distinct from the live fixture's rate-limit target. |
| Intakes, tickets, reporter profiles and contact journeys | 12,500 each | One request per four deliveries: half Bot and half Web. Tickets are completed with no deadline, profiles resolved and journeys ended. |
| Bot channel legs and sessions | 6,250 each | Each historical Bot request has a session and a fully bound leg; the small incomplete-leg fixture remains. |
| Web request bindings and legacy deliveries | 6,250 each | Each historical Web request has a processed binding without a notification recipient and one already-sent legacy notification. This exercises the unmounted sites without making them runnable jobs. |
| Media upload metadata | 25,000 | Two processed images per modeled ticket, with neither derivative pending. No background media files are written. |

Scale accepts whole numbers from 0 to 100,000. For nonmultiples of eight the counts round according to the seed groups. Each claim header reports the site, source function, mode flags and actual row counts of the locked tables: `total` includes the small fixture and `background` is the measured increase. Neither is an assertion about the planner's row estimates.

```sh
# Functional check: no timings; each claim must select an eligible row.
node .build/runtime/tests/helpers/skip-locked-claims-explain.mjs --check --scale 2000
# Quiet-machine evidence. Keep all three raw outputs separate from earlier runs.
out=$(mktemp -d)
harness=.build/runtime/tests/helpers/skip-locked-claims-explain.mjs
node "$harness" --baseline --scale 50000 > "$out/077-scale50000.txt"
node "$harness" --scale 50000 > "$out/079-scale50000.txt"
node "$harness" --scale 50000 --plan-shape > "$out/079-scale50000-matching-only.txt"
```

The first two evidence commands use the same current worker SQL and leave planner settings alone; `--baseline` changes only the installed index set. The third sets `enable_seqscan=off` inside each claim's savepoint: **matching proof, not a planner choice**. This discourages sequential scans; it does not force any specific index or guarantee a sort-free plan. Timed plans and their interpretation are reserved for the orchestrator.

## EXPLAIN results (orchestrator, quiet machine)

Run on 2026-12-02. The environment was PostgreSQL 18.6 (Homebrew, aarch64) and Node 24.18.0, on a local loopback server. No Codex run, browser test or other test run was active, and the data was synthetic「（合成）」at `--scale 50000`. These raw `EXPLAIN (ANALYZE, BUFFERS)` outputs sit in this directory:

- [42b-claims-077.txt](42b-claims-077.txt): `--baseline --scale 50000` (077 index set)
- [42b-claims-079.txt](42b-claims-079.txt): `--scale 50000` (079 index set, planner unforced)
- [42b-claims-079-plan-shape.txt](42b-claims-079-plan-shape.txt): `--scale 50000 --plan-shape` (matching proof only)

With the planner unforced at 079, each 079 index is chosen for its claim:

| Claim | 079 index used (unforced) | Execution time 077 → 079 |
|---|---|---|
| p2-004 `recoverExpiredSending` | Index Scan `delivery_sending_recovery_epoch_idx` | 0.015 → 0.026 ms |
| p2-004 `claimOne(batch)` | Bitmap Index Scan `delivery_claim_priority_epoch_idx` | 0.050 → 0.049 ms |
| p2-016 `reconcileP2016ConversationBindings` | Bitmap Index Scan `channel_leg_missing_binding_idx` | 0.059 → 0.067 ms |
| media `processNextTranscode` | Index Scan `web_media_pending_derivative_idx` | 4.733 → 0.272 ms |

`web_media_pending_playback_claim_idx` is the variant for 065 without previews. It is absent here because the harness schema includes 066.

In the S5 comparison the other seven claims used existing indexes, or used the p1-007 `CASE` priority ordering for which the owner chose to keep the existing schema. All 11 single-run execution times in the unforced 079 file were below 0.5 ms.

Every timing above is one run on a development machine; none is a production latency figure. The plan shapes, meaning which index serves each claim's `WHERE` and `ORDER BY`, are the evidence. The single-run times are not.
