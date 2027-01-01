-- B0001 / 24-comments

COMMENT ON SCHEMA "platform" IS 'Project-owned ARCH-005 time contract functions, inventory, and migration markers.';

COMMENT ON SCHEMA "public" IS 'standard public schema';

COMMENT ON FUNCTION "platform"."local_from_epoch_ms"("p_epoch_ms" bigint) IS 'One-time adapter/migration/display conversion from absolute epoch milliseconds to Asia/Shanghai LocalDateTime.';

COMMENT ON FUNCTION "platform"."local_now"() IS 'Transaction-consistent Asia/Shanghai LocalDateTime at second precision (inlinable, no SET search_path).';

COMMENT ON FUNCTION "platform"."physical_epoch_ms"() IS 'Physical clock epoch milliseconds for leases, retry, timeout, expiry, retention, and elapsed time.';

COMMENT ON TABLE "channel"."message_inbox" IS 'P1-003 Channel Message persistence and provider/message idempotency boundary.';

COMMENT ON COLUMN "channel"."message_inbox"."req_id" IS 'Provider request correlation only; never part of the business idempotency key.';

COMMENT ON COLUMN "channel"."message_inbox"."raw_payload_encrypted" IS 'Optional caller-encrypted SDK payload. Plain SDK payloads are not accepted by the Inbox API.';

COMMENT ON COLUMN "channel"."message_inbox"."response_snapshot" IS 'Opaque first-processing result returned unchanged for duplicate deliveries.';

COMMENT ON TABLE "conversation"."assignment" IS 'P2-005 current assignment state; no external identity or display data.';

COMMENT ON TABLE "conversation"."control_event" IS 'P2-005 append-only control audit and command idempotency fact.';

COMMENT ON TABLE "conversation"."handoff" IS 'P2-005 independent handoff lifecycle.';

COMMENT ON TABLE "conversation"."item" IS 'P2-002 rebuildable Session timeline read model. Source facts remain authoritative.';

COMMENT ON COLUMN "conversation"."item"."safe_content" IS 'Safe normalized JSON object only; raw provider payloads and identifiers are prohibited.';

COMMENT ON COLUMN "conversation"."item"."content_hash" IS 'Lowercase SHA-256 of canonical Item content; it excludes projection timestamps and generated UUIDs.';

COMMENT ON TABLE "conversation"."item_source_binding" IS 'P2-002 idempotency authority mapping one source identity and hash to one rebuildable Item.';

COMMENT ON COLUMN "conversation"."item_source_binding"."source_hash" IS 'Lowercase SHA-256 of the normalized safe source record used for replay/conflict detection.';

COMMENT ON TABLE "conversation"."projection_checkpoint" IS 'P2-002 scan optimization by Projector and source stream; Binding remains the replay authority.';

COMMENT ON TABLE "conversation"."read_cursor" IS 'P2-005 per-principal per-session monotonic read cursor.';

COMMENT ON TABLE "conversation"."realtime_event" IS 'P2-003 durable replay projection for authorized SSE delivery. It is not a business fact source.';

COMMENT ON COLUMN "conversation"."realtime_event"."event_id" IS 'Monotonic replay position with permitted identity gaps; consumers must not assume continuity.';

COMMENT ON COLUMN "conversation"."realtime_event"."event_key" IS 'Opaque deterministic SHA-256 identity used for idempotent append and semantic conflict detection.';

COMMENT ON COLUMN "conversation"."realtime_event"."authorization_scope_id" IS 'Internal UUID authorization boundary; it is never included in the public event view.';

COMMENT ON COLUMN "conversation"."realtime_event"."payload" IS 'Bounded safe JSON object only; message bodies and raw external identifiers are prohibited.';

COMMENT ON TABLE "conversation"."realtime_stream_state" IS 'P2-003 replay retention state by stream. It is neither a client cursor nor a business fact.';

COMMENT ON COLUMN "conversation"."realtime_stream_state"."retention_floor_event_id" IS 'All event IDs at or below this floor are no longer guaranteed replayable.';

COMMENT ON TABLE "conversation"."session" IS 'P2-001 participant-isolated conversation lifecycle and control contract. It does not copy or own Ticket state.';

COMMENT ON COLUMN "conversation"."session"."participant_key" IS 'Opaque participant boundary; required for both direct and group conversations and never logged raw.';

COMMENT ON COLUMN "conversation"."session"."service_intake_id" IS 'Optional reference to the authoritative Service Intake. No Ticket state is copied into Conversation.';

COMMENT ON COLUMN "conversation"."session"."session_scope_key" IS 'Deterministic topic/participant scope used for lookup. It is intentionally non-unique across successive Sessions.';

COMMENT ON COLUMN "conversation"."session"."creation_idempotency_key" IS 'Unique command key for exactly-once Session creation; it is separate from the reusable session scope.';

COMMENT ON COLUMN "conversation"."session"."control_mode" IS 'Defaults to HUMAN. COPILOT and AUTO remain contract values only while their feature flags are disabled.';

COMMENT ON COLUMN "conversation"."session"."generation_version" IS 'Monotonic generation fence contract. P2-001 does not start or send any AI work.';

COMMENT ON COLUMN "conversation"."session"."row_version" IS 'Optimistic concurrency version. Assignment and handoff behavior are outside P2-001.';

COMMENT ON TABLE "conversation"."thread" IS 'P2-001 durable channel conversation identity. It is not a Channel Message, Service Intake, or Ticket fact source.';

COMMENT ON COLUMN "conversation"."thread"."channel_account_id" IS 'Opaque provider account identifier (the WeCom bot identifier for WeCom); never log the raw value.';

COMMENT ON COLUMN "conversation"."thread"."external_thread_key" IS 'Opaque provider conversation key. Together with provider, account and chat type it identifies one Thread.';

COMMENT ON COLUMN "conversation"."thread"."thread_key" IS 'Opaque deterministic digest used when deriving Session scope; the natural provider tuple remains authoritative.';

COMMENT ON TABLE "intake"."channel_leg" IS 'P2-015 independent group/direct channel leg; provider identifiers are stored only as safe hashes or existing FKs.';

COMMENT ON TABLE "intake"."contact_journey" IS 'P2-015 cross-channel association without merging provider threads or owning Ticket state.';

COMMENT ON TABLE "intake"."continuation_ref" IS 'P2-015 bounded one-time continuation reference; only the token hash is persisted.';

COMMENT ON TABLE "intake"."deterministic_decision" IS 'P2-015 immutable deterministic decision, version identity, safe provenance and source window.';

COMMENT ON TABLE "intake"."manual_review_item" IS 'P2-015 first-class manual review queue; human resolution appends an override decision.';

COMMENT ON TABLE "intake"."safe_action_suggestion" IS 'P2-015 auditable safe action suggestion executed only through injected ports.';

COMMENT ON TABLE "intake"."service_intake" IS 'P1-004 service request context aggregate. It is separate from Channel Message and Pilot Ticket.';

COMMENT ON COLUMN "intake"."service_intake"."explicit_aggregation_boundary" IS 'True when the primary message explicitly starts a new report or references another ticket.';

COMMENT ON COLUMN "intake"."service_intake"."privacy_class" IS 'Strongest privacy class across all related Channel Messages.';

COMMENT ON COLUMN "intake"."service_intake"."retention_until" IS 'Earliest retention deadline across all related Channel Messages.';

COMMENT ON COLUMN "intake"."service_intake"."primary_message_id" IS 'The first Channel Message in this Intake; later messages are represented by the relation table.';

COMMENT ON COLUMN "intake"."service_intake"."pilot_ticket_id" IS 'Reciprocal Pilot Ticket reference validated against the ticket source Intake.';

COMMENT ON COLUMN "intake"."service_intake"."manual_report_snapshot" IS 'Immutable hand-entered UNVERIFIED Reporter facts at report time; never a Person or WeCom binding.';

COMMENT ON COLUMN "intake"."service_intake"."manual_actor_principal_id" IS 'Authenticated staff who recorded this report; distinct from actual Reporter.';

COMMENT ON COLUMN "intake"."service_intake"."manual_reporter_verification" IS 'Private immutable report-time observation of configured mapped identity and Directory authority; never a Person/ownership registry or public DTO.';

COMMENT ON TABLE "intake"."service_intake_event" IS 'P1-004 audit events. Payloads contain identifiers and classifications, never original report text.';

COMMENT ON COLUMN "intake"."service_intake_event"."event_ordinal" IS 'Strict per-Intake event order; aggregate_version may be shared by events from one atomic change.';

COMMENT ON TABLE "intake"."service_intake_message" IS 'One-to-many Channel Message membership with explicit primary, supplement, or clarification semantics.';

COMMENT ON TABLE "intake"."web_command_receipt" IS 'YXX durable acceptance/idempotency receipt; not a Message or Outbox.';

COMMENT ON TABLE "intake"."web_request_binding" IS 'YXX Web Request locator, owner binding and durable processing cursor; no Ticket lifecycle authority.';

COMMENT ON TABLE "intake"."web_submission" IS 'YXX Web SUBMIT/SUPPLEMENT source facts; append-only content revisions.';

COMMENT ON TABLE "notification"."card_action_task" IS 'Opaque, actor-bound, expiring Pilot card action. Provider acknowledgement is not client-visible proof.';

COMMENT ON TABLE "notification"."delivery" IS 'Per-target delivery state with idempotency, retry, lease, and dead-letter facts.';

COMMENT ON TABLE "notification"."outbox" IS 'P1-007 committed notification intent, separate from delivery attempts.';

COMMENT ON TABLE "operations"."audit_event" IS 'P1-011 append-only operational audit. Metadata is allowlisted and must contain no user text, media references, or secrets.';

COMMENT ON TABLE "operations"."backup_checkpoint" IS 'P1-011 logical-backup checkpoint metadata only; it stores no path, URL, credential, or backup payload.';

COMMENT ON TABLE "operations"."restore_drill" IS 'P1-011 isolated restore-drill result with stable failure codes only.';

COMMENT ON TABLE "pilot_ticket"."pilot_principal" IS 'P1-009 Pilot-local identity. It intentionally has no Hospital person, SSO, or organization mapping.';

COMMENT ON TABLE "pilot_ticket"."pilot_principal_role" IS 'Explicit Pilot role grants; role changes do not rewrite Ticket history.';

COMMENT ON TABLE "pilot_ticket"."ticket" IS 'P1-005 Pilot Ticket Core fact source. It has no Hospital Ticket dependency.';

COMMENT ON COLUMN "pilot_ticket"."ticket"."source_intake_id" IS 'One Service Intake creates at most one Pilot Ticket.';

COMMENT ON TABLE "pilot_ticket"."ticket_event" IS 'P1-006 append-only Pilot Ticket action timeline. Internal and external notes are separate fields.';

COMMENT ON TABLE "pilot_ticket"."ticket_supplement" IS 'P1-010 one-time Ticket-level acknowledgement of a persisted Channel Message supplement.';
