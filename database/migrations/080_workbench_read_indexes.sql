BEGIN;

-- Keep data and receipts atomic in the approved offline migration window.
CREATE INDEX service_intake_open_board_idx
    ON intake.service_intake (date_trunc('second', updated_at) DESC, id DESC)
    INCLUDE (status, retention_until)
    WHERE pilot_ticket_id IS NULL
      AND status IN ('RECEIVED', 'WAITING_DESCRIPTION', 'WAITING_TRIAGE', 'FAILED');

CREATE INDEX manual_review_pending_board_idx
    ON intake.manual_review_item (date_trunc('second', updated_at) DESC, id DESC)
    INCLUDE (service_intake_id, journey_id, linked_ticket_id, created_at)
    WHERE status = 'PENDING';

CREATE INDEX decision_intake_journey_ordinal_idx
    ON intake.deterministic_decision (service_intake_id, journey_id, decision_ordinal DESC);

CREATE INDEX ticket_event_last_transition_idx
    ON pilot_ticket.ticket_event (ticket_id, aggregate_version DESC, event_ordinal DESC)
    INCLUDE (created_at, new_status)
    WHERE old_status IS DISTINCT FROM new_status;

CREATE INDEX manual_review_resolved_board_idx
    ON intake.manual_review_item (resolved_at, service_intake_id)
    INCLUDE (resolution_decision_id, journey_id, id, resolved_by_principal_id)
    WHERE status = 'RESOLVED';

COMMIT;
