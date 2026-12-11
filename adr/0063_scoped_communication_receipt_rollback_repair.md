# ADR-0063 · Scoped communication receipt rollback repair

Status: Accepted for implementation under the user's explicit local authorization for card 42D on 2026-12-09.

## Authority and scope

This decision extends [ADR-0046](0046_scoped_communication_lock_order_repair.md) for one successor of its Thread-before-Session repair. Card 42B-S2b-2 changed the communication core in commit `10f9227c58501a62846f4e9308f393111479fd6e`. PR #262 merged that commit for issue #245. Round 7 of card 42D demonstrated that the original query substitution alone could not reproduce the successor. [Issue #245](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/issues/245) · [PR #262](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/pull/262)

The approval covers three edits to `app/server/src/p2-004-communication-core.mts`, logical source `src/p2-004-communication-core.mjs`, from Git blob `a57dd478aaf92636b03dae3a83b3cc4fa0e2480e` to `2a40b5e72a37c63c182cc0b566021573f50e8387`.

1. `mapStorageError` classifies SQLSTATE `23503` on `communication_message_reply_item_fk`, and SQLSTATE `22P05`, as invalid command input.
2. An external reply locks the Conversation Thread and Session, checks command and applicable follow-up authorization, and replays the matching receipt before checking the expected Session version. A new reply still checks the version and any applicable Reporter quote before creating a Communication Message.
3. An Internal Note checks command authorization and replays its matching receipt before checking the expected Session version. A new note still checks the version and writes with an empty destination list.

The replay order lets an authorized caller recover a committed result with the original command UUID after a lost commit acknowledgement and a later Session version change. Internal Notes remain staff-only. [S2b-2 receipt evidence](../docs/db/evidence/v232-card42/42b-s2b-2-receipt-writers.md)

## Validation and rollback

ARCH-006 first applies the full v1 query check against its frozen predecessor. For the successor, the parent blob of the S2b-2 commit must pass that same check. The v2 record binds the parent and result blobs and both complete compiler-erased module hashes. The working source must also reproduce the result blob with Git checkout line endings. ARCH-006 checks this file even when it already matches `origin/main`. [v1 approval](../contracts/communication_lock_order_repair.v1.json) · [v2 approval](../contracts/communication_lock_order_repair.v2.json)

Authorization `LOCAL_COMMUNICATION_RECEIPT_ROLLBACK_REPAIR_2026_12_09` has `local_only: true`, `live_authorized: false` and `parent_gate_advanced: false`. ADR-0045 governs YXX readiness separately. Revert the validator, v2 record, resource registration, tests and documentation together to restore v1-only validation. Reverting the S2b-2 application commit requires a separate decision.
