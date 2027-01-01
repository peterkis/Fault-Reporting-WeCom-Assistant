-- B0001 / 21-indexes

CREATE INDEX "pending_bot_due" ON "bot_reporter"."pending" USING "btree" ("app_scope", "due_ms", "intake_id");

CREATE INDEX "pending_bot_expiry" ON "bot_reporter"."pending" USING "btree" ("deadline_ms");

CREATE INDEX "channel_message_inbox_retention_epoch_idx" ON "channel"."message_inbox" USING "btree" ("retention_until_epoch_ms", "id");

CREATE INDEX "message_inbox_retention_idx" ON "channel"."message_inbox" USING "btree" ("retention_until");

CREATE INDEX "communication_delivery_attempt_order_idx" ON "communication"."delivery_attempt" USING "btree" ("delivery_id", "attempt_no");

CREATE INDEX "communication_delivery_claim_epoch_idx" ON "communication"."delivery" USING "btree" ("status", "next_attempt_epoch_ms", "lease_expires_epoch_ms", "id");

CREATE INDEX "communication_delivery_claim_idx" ON "communication"."delivery" USING "btree" ("next_attempt_at", "priority", "created_at", "id") WHERE ("status" = ANY (ARRAY['PENDING'::"text", 'LEASED'::"text"]));

CREATE INDEX "communication_delivery_lease_expiry_idx" ON "communication"."delivery" USING "btree" ("lease_expires_at", "id") WHERE ("status" = ANY (ARRAY['LEASED'::"text", 'SENDING'::"text"]));

CREATE INDEX "communication_delivery_reconciliation_idx" ON "communication"."delivery" USING "btree" ("updated_at", "id") WHERE ("status" = 'RECONCILIATION_REQUIRED'::"text");

CREATE INDEX "communication_delivery_target_rate_idx" ON "communication"."delivery" USING "btree" ("provider", "target_hash", "sent_at", "id") WHERE ("status" = ANY (ARRAY['SENDING'::"text", 'SENT'::"text"]));

CREATE INDEX "communication_message_reply_item_fk_idx" ON "communication"."message" USING "btree" ("reply_to_conversation_item_id");

CREATE INDEX "communication_message_retention_epoch_idx" ON "communication"."message" USING "btree" ("retention_until_epoch_ms", "id");

CREATE INDEX "communication_message_retention_idx" ON "communication"."message" USING "btree" ("retention_until", "id");

CREATE INDEX "communication_message_session_timeline_idx" ON "communication"."message" USING "btree" ("session_id", "created_at", "id");

CREATE INDEX "delivery_claim_priority_epoch_idx" ON "communication"."delivery" USING "btree" ("priority", "next_attempt_epoch_ms", "created_at", "id") WHERE ("status" = ANY (ARRAY['PENDING'::"text", 'LEASED'::"text"]));

CREATE INDEX "delivery_sending_recovery_epoch_idx" ON "communication"."delivery" USING "btree" ("lease_expires_epoch_ms", "id") WHERE ("status" = 'SENDING'::"text");

CREATE INDEX "p2012_notification_incident_idx" ON "communication"."incident_notification_binding" USING "btree" ("incident_id", "created_at", "id");

CREATE INDEX "p2012_public_progress_delivery_page_idx" ON "communication"."incident_notification_binding" USING "btree" ("incident_id", "incident_event_id", "created_at", "id") WHERE ("template_code" = 'INCIDENT_PUBLIC_PROGRESS_DIRECT'::"text");

CREATE INDEX "p2016_notification_ticket_idx" ON "communication"."ticket_notification_binding" USING "btree" ("ticket_id", "created_at", "id");

CREATE INDEX "ticket_round_notification_ticket_idx" ON "communication"."ticket_round_notification_binding" USING "btree" ("ticket_id", "cycle_id");

CREATE INDEX "conversation_assignment_assigned_by_fk_idx" ON "conversation"."assignment" USING "btree" ("assigned_by_principal_id");

CREATE INDEX "conversation_assignment_assigned_principal_fk_idx" ON "conversation"."assignment" USING "btree" ("assigned_principal_id");

CREATE INDEX "conversation_control_event_actor_fk_idx" ON "conversation"."control_event" USING "btree" ("actor_principal_id");

CREATE INDEX "conversation_control_event_handoff_fk_idx" ON "conversation"."control_event" USING "btree" ("handoff_id");

CREATE INDEX "conversation_control_event_target_fk_idx" ON "conversation"."control_event" USING "btree" ("target_principal_id");

CREATE INDEX "conversation_handoff_assigned_principal_fk_idx" ON "conversation"."handoff" USING "btree" ("assigned_principal_id");

CREATE UNIQUE INDEX "conversation_handoff_one_active_per_session_idx" ON "conversation"."handoff" USING "btree" ("session_id") WHERE ("status" = ANY (ARRAY['REQUESTED'::"text", 'ACCEPTED'::"text"]));

CREATE INDEX "conversation_handoff_requested_by_fk_idx" ON "conversation"."handoff" USING "btree" ("requested_by_principal_id");

CREATE INDEX "conversation_handoff_session_history_idx" ON "conversation"."handoff" USING "btree" ("session_id", "requested_at", "id");

CREATE INDEX "conversation_item_external_timeline_idx" ON "conversation"."item" USING "btree" ("session_id", "sequence_no") WHERE ("visibility" = 'EXTERNAL'::"text");

CREATE INDEX "conversation_item_retention_epoch_idx" ON "conversation"."item" USING "btree" ("retention_until_epoch_ms", "session_id", "sequence_no");

CREATE INDEX "conversation_item_retention_idx" ON "conversation"."item" USING "btree" ("retention_until");

CREATE INDEX "conversation_item_source_binding_item_session_fk_idx" ON "conversation"."item_source_binding" USING "btree" ("item_id", "session_id");

CREATE INDEX "conversation_item_source_binding_session_order_idx" ON "conversation"."item_source_binding" USING "btree" ("session_id", "canonical_order_key");

CREATE INDEX "conversation_read_cursor_session_idx" ON "conversation"."read_cursor" USING "btree" ("session_id", "principal_id");

CREATE INDEX "conversation_realtime_event_authorization_scope_event_idx" ON "conversation"."realtime_event" USING "btree" ("authorization_scope_type", "authorization_scope_id", "event_id");

CREATE INDEX "conversation_realtime_event_visibility_event_idx" ON "conversation"."realtime_event" USING "btree" ("visibility_scope", "event_id");

CREATE INDEX "conversation_realtime_expiry_epoch_idx" ON "conversation"."realtime_event" USING "btree" ("expires_epoch_ms", "event_id");

CREATE INDEX "conversation_realtime_stream_tail_idx" ON "conversation"."realtime_event" USING "btree" ("stream_name", "occurred_at" DESC, "event_id" DESC);

CREATE UNIQUE INDEX "conversation_session_one_active_participant_idx" ON "conversation"."session" USING "btree" ("thread_id", "participant_key") WHERE ("status" <> 'ENDED'::"text");

CREATE INDEX "conversation_session_scope_idx" ON "conversation"."session" USING "btree" ("session_scope_key");

CREATE INDEX "conversation_session_service_intake_fk_idx" ON "conversation"."session" USING "btree" ("service_intake_id");

CREATE INDEX "conversation_session_thread_activity_idx" ON "conversation"."session" USING "btree" ("thread_id", "last_activity_at" DESC);

CREATE INDEX "conversation_thread_last_activity_idx" ON "conversation"."thread" USING "btree" ("last_activity_at" DESC);

CREATE INDEX "directory_department_parent_idx" ON "directory"."department_current" USING "btree" ("source_scope", "parent_provider_department_id", "provider_department_id");

CREATE INDEX "directory_identity_binding_member_idx" ON "directory"."identity_binding" USING "btree" ("source_scope", "provider_user_id", "binding_status");

CREATE INDEX "directory_member_employee_idx" ON "directory"."member_current" USING "btree" ("source_scope", "employee_id");

CREATE INDEX "directory_membership_department_idx" ON "directory"."membership_current" USING "btree" ("source_scope", "provider_department_id", "provider_user_id");

CREATE INDEX "directory_sync_run_scope_idx" ON "directory"."sync_run" USING "btree" ("source_scope", "started_at" DESC, "run_id" DESC);

CREATE INDEX "incident_event_actor_principal_fk_idx" ON "incident"."incident_event" USING "btree" ("actor_principal_id");

CREATE INDEX "incident_report_ticket_fk_idx" ON "incident"."incident_report" USING "btree" ("ticket_id");

CREATE INDEX "incident_retention_epoch_idx" ON "incident"."incident" USING "btree" ("retention_until_epoch_ms", "id");

CREATE INDEX "p2012_candidate_expiry_idx" ON "incident"."candidate_review" USING "btree" ("expires_epoch_ms", "id") WHERE ("status" = 'CANDIDATE'::"text");

CREATE INDEX "p2012_candidate_queue_idx" ON "incident"."candidate_review" USING "btree" ("status", "created_at", "id");

CREATE INDEX "p2012_event_candidate_idx" ON "incident"."incident_event" USING "btree" ("candidate_review_id", "occurred_at", "event_ordinal");

CREATE INDEX "p2012_event_incident_idx" ON "incident"."incident_event" USING "btree" ("incident_id", "occurred_at", "event_ordinal");

CREATE INDEX "p2012_incident_queue_idx" ON "incident"."incident" USING "btree" ("status", "updated_at" DESC, "id" DESC);

CREATE INDEX "p2012_internal_note_page_idx" ON "incident"."incident_event" USING "btree" ("incident_id", "event_ordinal", "id") WHERE ("event_type" = 'incident.internal_note_added'::"text");

CREATE INDEX "p2012_public_progress_page_idx" ON "incident"."incident_event" USING "btree" ("incident_id", "event_ordinal", "id") WHERE ("event_type" = 'incident.public_progress_published'::"text");

CREATE INDEX "p2012_report_incident_idx" ON "incident"."incident_report" USING "btree" ("incident_id", "created_at", "id");

CREATE INDEX "p2012_report_reporter_idx" ON "incident"."incident_report" USING "btree" ("incident_id", "reporter_identity_hash", "link_state", "id");

CREATE INDEX "p2012_subscription_incident_idx" ON "incident"."reporter_subscription" USING "btree" ("incident_id", "created_at", "id");

CREATE INDEX "p2012_ticket_link_idx" ON "incident"."incident_report" USING "btree" ("ticket_id", "incident_id") WHERE (("link_state" = 'LINKED'::"text") AND ("ticket_id" IS NOT NULL));

CREATE INDEX "channel_leg_conversation_session_fk_idx" ON "intake"."channel_leg" USING "btree" ("conversation_session_id");

CREATE INDEX "channel_leg_conversation_thread_fk_idx" ON "intake"."channel_leg" USING "btree" ("conversation_thread_id");

CREATE INDEX "channel_leg_journey_ordinal_idx" ON "intake"."channel_leg" USING "btree" ("journey_id", "leg_ordinal");

CREATE INDEX "channel_leg_missing_binding_idx" ON "intake"."channel_leg" USING "btree" ("id") WHERE (("conversation_session_id" IS NULL) OR ("conversation_thread_id" IS NULL));

CREATE INDEX "channel_leg_origin_channel_message_fk_idx" ON "intake"."channel_leg" USING "btree" ("origin_channel_message_id");

CREATE INDEX "channel_leg_session_idx" ON "intake"."channel_leg" USING "btree" ("conversation_session_id") WHERE ("conversation_session_id" IS NOT NULL);

CREATE INDEX "channel_leg_source_message_idx" ON "intake"."channel_leg" USING "btree" ("origin_channel_message_id") WHERE ("origin_channel_message_id" IS NOT NULL);

CREATE INDEX "channel_leg_web_submission_intake_fk_idx" ON "intake"."channel_leg" USING "btree" ("web_submission_id", "source_intake_id");

CREATE INDEX "contact_journey_current_session_fk_idx" ON "intake"."contact_journey" USING "btree" ("current_session_id");

CREATE INDEX "contact_journey_evaluation_due_idx" ON "intake"."contact_journey" USING "btree" ("evaluation_due_epoch_ms", "id") WHERE ("status" = ANY (ARRAY['OPEN'::"text", 'WAITING_DESCRIPTION'::"text"]));

CREATE INDEX "contact_journey_linked_ticket_fk_idx" ON "intake"."contact_journey" USING "btree" ("linked_ticket_id");

CREATE INDEX "contact_journey_linked_ticket_idx" ON "intake"."contact_journey" USING "btree" ("linked_ticket_id") WHERE ("linked_ticket_id" IS NOT NULL);

CREATE INDEX "contact_journey_origin_intake_idx" ON "intake"."contact_journey" USING "btree" ("origin_intake_id");

CREATE INDEX "contact_journey_origin_session_fk_idx" ON "intake"."contact_journey" USING "btree" ("origin_session_id");

CREATE INDEX "contact_journey_reporter_status_activity_idx" ON "intake"."contact_journey" USING "btree" ("reporter_identity_hash", "status", "last_activity_at" DESC, "id");

CREATE INDEX "contact_journey_retention_epoch_idx" ON "intake"."contact_journey" USING "btree" ("retention_until_epoch_ms", "id");

CREATE INDEX "continuation_ref_active_journey_purpose_idx" ON "intake"."continuation_ref" USING "btree" ("journey_id", "purpose", "expires_epoch_ms", "id") WHERE ("state" = ANY (ARRAY['ISSUED'::"text", 'BOUND'::"text"]));

CREATE INDEX "continuation_ref_expiry_state_idx" ON "intake"."continuation_ref" USING "btree" ("expires_epoch_ms", "state", "id");

CREATE INDEX "continuation_ref_journey_fk_idx" ON "intake"."continuation_ref" USING "btree" ("journey_id");

CREATE INDEX "continuation_ref_origin_leg_fk_idx" ON "intake"."continuation_ref" USING "btree" ("origin_leg_id");

CREATE INDEX "continuation_ref_target_leg_fk_idx" ON "intake"."continuation_ref" USING "btree" ("target_leg_id");

CREATE INDEX "decision_intake_journey_ordinal_idx" ON "intake"."deterministic_decision" USING "btree" ("service_intake_id", "journey_id", "decision_ordinal" DESC);

CREATE INDEX "decision_web_submission_idx" ON "intake"."deterministic_decision" USING "btree" ("primary_web_submission_id", "basis_input_revision") WHERE ("source_kind" = 'WEB'::"text");

CREATE INDEX "deterministic_decision_leg_intake_sub_fk_idx" ON "intake"."deterministic_decision" USING "btree" ("channel_leg_id", "service_intake_id", "primary_web_submission_id");

CREATE INDEX "deterministic_decision_linked_ticket_fk_idx" ON "intake"."deterministic_decision" USING "btree" ("linked_ticket_id");

CREATE INDEX "deterministic_decision_primary_web_sub_fk_idx" ON "intake"."deterministic_decision" USING "btree" ("primary_web_submission_id");

CREATE INDEX "deterministic_decision_result_review_idx" ON "intake"."deterministic_decision" USING "btree" ("result_code", "requires_manual_review", "status", "created_at", "id");

CREATE INDEX "deterministic_decision_session_fk_idx" ON "intake"."deterministic_decision" USING "btree" ("conversation_session_id");

CREATE INDEX "deterministic_decision_source_window_idx" ON "intake"."deterministic_decision" USING "btree" ("service_intake_id", "source_window_start_sequence", "source_window_end_sequence");

CREATE INDEX "manual_media_submission" ON "intake"."web_media_upload" USING "btree" ("manual_supplement_id") WHERE ("manual_supplement_id" IS NOT NULL);

CREATE INDEX "manual_media_ticket" ON "intake"."web_media_upload" USING "btree" ("manual_ticket_id", "manual_ticket_version") WHERE ("manual_ticket_id" IS NOT NULL);

CREATE INDEX "manual_review_item_decision_fk_idx" ON "intake"."manual_review_item" USING "btree" ("decision_id");

CREATE INDEX "manual_review_item_linked_ticket_fk_idx" ON "intake"."manual_review_item" USING "btree" ("linked_ticket_id");

CREATE INDEX "manual_review_item_resolution_decision_fk_idx" ON "intake"."manual_review_item" USING "btree" ("resolution_decision_id");

CREATE INDEX "manual_review_item_resolved_by_fk_idx" ON "intake"."manual_review_item" USING "btree" ("resolved_by_principal_id");

CREATE INDEX "manual_review_item_service_intake_fk_idx" ON "intake"."manual_review_item" USING "btree" ("service_intake_id");

CREATE UNIQUE INDEX "manual_review_one_pending_per_decision_idx" ON "intake"."manual_review_item" USING "btree" ("decision_id") WHERE ("status" = 'PENDING'::"text");

CREATE INDEX "manual_review_pending_board_idx" ON "intake"."manual_review_item" USING "btree" ("date_trunc"('second'::"text", "updated_at") DESC, "id" DESC) INCLUDE ("service_intake_id", "journey_id", "linked_ticket_id", "created_at") WHERE ("status" = 'PENDING'::"text");

CREATE INDEX "manual_review_pending_priority_keyset_idx" ON "intake"."manual_review_item" USING "btree" ((
CASE "priority"
    WHEN 'URGENT'::"text" THEN 1
    WHEN 'HIGH'::"text" THEN 2
    WHEN 'NORMAL'::"text" THEN 3
    ELSE 4
END), "created_at", "id") WHERE ("status" = 'PENDING'::"text");

CREATE INDEX "manual_review_resolved_board_idx" ON "intake"."manual_review_item" USING "btree" ("resolved_at", "service_intake_id") INCLUDE ("resolution_decision_id", "journey_id", "id", "resolved_by_principal_id") WHERE ("status" = 'RESOLVED'::"text");

CREATE INDEX "manual_review_ticket_journey_idx" ON "intake"."manual_review_item" USING "btree" ("journey_id", "linked_ticket_id", "id");

CREATE INDEX "safe_action_result_ref_idx" ON "intake"."safe_action_suggestion" USING "btree" ("result_ref_type", "result_ref_id") WHERE ("result_ref_id" IS NOT NULL);

CREATE INDEX "safe_action_state_created_idx" ON "intake"."safe_action_suggestion" USING "btree" ("state", "created_at", "id");

CREATE INDEX "service_intake_aggregation_idx" ON "intake"."service_intake" USING "btree" ("source_provider", "source_bot_id", "source_chat_type", "source_chat_id", "reporter_wecom_userid", "last_message_at" DESC) WHERE ("status" = ANY (ARRAY['RECEIVED'::"text", 'WAITING_DESCRIPTION'::"text", 'WAITING_TRIAGE'::"text", 'TICKET_CREATED'::"text"]));

CREATE INDEX "service_intake_event_intake_version_idx" ON "intake"."service_intake_event" USING "btree" ("intake_id", "aggregate_version", "occurred_at");

CREATE UNIQUE INDEX "service_intake_event_ordinal_unique" ON "intake"."service_intake_event" USING "btree" ("intake_id", "event_ordinal");

CREATE INDEX "service_intake_manual_actor_fk_idx" ON "intake"."service_intake" USING "btree" ("manual_actor_principal_id");

CREATE INDEX "service_intake_open_board_idx" ON "intake"."service_intake" USING "btree" ("date_trunc"('second'::"text", "updated_at") DESC, "id" DESC) INCLUDE ("status", "retention_until") WHERE (("pilot_ticket_id" IS NULL) AND ("status" = ANY (ARRAY['RECEIVED'::"text", 'WAITING_DESCRIPTION'::"text", 'WAITING_TRIAGE'::"text", 'FAILED'::"text"])));

CREATE INDEX "service_intake_primary_web_sub_id_fk_idx" ON "intake"."service_intake" USING "btree" ("primary_web_submission_id", "id");

CREATE INDEX "service_intake_retention_epoch_idx" ON "intake"."service_intake" USING "btree" ("retention_until_epoch_ms", "id");

CREATE INDEX "ticket_reporter_profile_due" ON "intake"."ticket_reporter_profile" USING "btree" ("next_attempt_epoch_ms", "ticket_id") WHERE ("state" = ANY (ARRAY['PENDING'::"text", 'PARTIAL'::"text"]));

CREATE INDEX "ticket_reporter_profile_source_intake_fk_idx" ON "intake"."ticket_reporter_profile" USING "btree" ("source_intake_id");

CREATE INDEX "web_binding_member_created_idx" ON "intake"."web_request_binding" USING "btree" ("canonical_reporter_binding", "created_at" DESC, "intake_id" DESC);

CREATE INDEX "web_binding_pending_idx" ON "intake"."web_request_binding" USING "btree" ("next_attempt_epoch_ms", "intake_id") WHERE (("processed_revision" < "input_revision") AND ("revoked_at" IS NULL));

CREATE INDEX "web_media_intake" ON "intake"."web_media_upload" USING "btree" ("intake_id", "created_epoch_ms", "media_ref") WHERE ("state" = 'BOUND'::"text");

CREATE INDEX "web_media_pending_derivative_idx" ON "intake"."web_media_upload" USING "btree" ("created_epoch_ms", "media_ref") WHERE (("state" = ANY (ARRAY['READY'::"text", 'BOUND'::"text"])) AND (("playback_status" = 'PENDING'::"text") OR (("kind" = ANY (ARRAY['IMAGE'::"text", 'VIDEO'::"text"])) AND ("thumbnail_status" = 'PENDING'::"text"))));

CREATE INDEX "web_media_pending_playback" ON "intake"."web_media_upload" USING "btree" ("created_epoch_ms", "media_ref") WHERE (("kind" = ANY (ARRAY['VOICE'::"text", 'VIDEO'::"text"])) AND ("state" = ANY (ARRAY['READY'::"text", 'BOUND'::"text"])) AND ("playback_status" = 'PENDING'::"text"));

CREATE INDEX "web_media_pending_thumbnail" ON "intake"."web_media_upload" USING "btree" ("created_epoch_ms", "media_ref") WHERE (("kind" = ANY (ARRAY['IMAGE'::"text", 'VIDEO'::"text"])) AND ("state" = ANY (ARRAY['READY'::"text", 'BOUND'::"text"])) AND ("thumbnail_status" = 'PENDING'::"text"));

CREATE INDEX "web_media_scope_unbound" ON "intake"."web_media_upload" USING "btree" ("scope_hash", "expires_epoch_ms") WHERE ("state" = ANY (ARRAY['RESERVED'::"text", 'WRITING'::"text", 'READY'::"text"]));

CREATE INDEX "web_media_upload_intake_fk_idx" ON "intake"."web_media_upload" USING "btree" ("intake_id");

CREATE INDEX "web_media_upload_request_ref_fk_idx" ON "intake"."web_media_upload" USING "btree" ("request_ref");

CREATE INDEX "web_media_upload_submission_intake_fk_idx" ON "intake"."web_media_upload" USING "btree" ("submission_id", "intake_id");

CREATE INDEX "web_receipt_result_idx" ON "intake"."web_command_receipt" USING "btree" ("result_intake_id", "accepted_at" DESC);

CREATE INDEX "web_report_evaluation_completion_event_fk_idx" ON "intake"."web_report_evaluation" USING "btree" ("completion_event_id");

CREATE INDEX "web_report_evaluation_retention_epoch_idx" ON "intake"."web_report_evaluation" USING "btree" ("retention_until_epoch_ms", "id");

CREATE INDEX "web_report_evaluation_source_intake_fk_idx" ON "intake"."web_report_evaluation" USING "btree" ("source_intake_id");

CREATE INDEX "web_report_evaluation_ticket_fk_idx" ON "intake"."web_report_evaluation" USING "btree" ("ticket_id");

CREATE INDEX "web_report_urge_current_idx" ON "intake"."web_report_urge" USING "btree" ("ticket_id", "cycle_id", "occurred_epoch_ms" DESC);

CREATE INDEX "web_report_urge_cycle_fk_idx" ON "intake"."web_report_urge" USING "btree" ("cycle_id");

CREATE INDEX "web_report_urge_retention_epoch_idx" ON "intake"."web_report_urge" USING "btree" ("retention_until_epoch_ms", "id");

CREATE INDEX "web_report_urge_source_intake_fk_idx" ON "intake"."web_report_urge" USING "btree" ("source_intake_id");

CREATE INDEX "web_request_binding_retention_epoch_idx" ON "intake"."web_request_binding" USING "btree" ("retention_until_epoch_ms", "intake_id");

CREATE INDEX "web_submission_command_receipt_fk_idx" ON "intake"."web_submission" USING "btree" ("command_receipt_id");

CREATE INDEX "web_submission_intake_received_idx" ON "intake"."web_submission" USING "btree" ("intake_id", "input_revision", "received_at");

CREATE INDEX "web_submission_intake_reporter_fk_idx" ON "intake"."web_submission" USING "btree" ("intake_id", "canonical_reporter_binding");

CREATE INDEX "web_submission_retention_epoch_idx" ON "intake"."web_submission" USING "btree" ("retention_until_epoch_ms", "id");

CREATE INDEX "card_action_task_expiry_idx" ON "notification"."card_action_task" USING "btree" ("expires_at") WHERE ("consumed_at" IS NULL);

CREATE INDEX "card_action_task_ticket_fk_idx" ON "notification"."card_action_task" USING "btree" ("ticket_id");

CREATE INDEX "notification_delivery_claim_epoch_idx" ON "notification"."delivery" USING "btree" ("status", "next_attempt_epoch_ms", "lease_expires_epoch_ms", "id");

CREATE INDEX "notification_delivery_claim_idx" ON "notification"."delivery" USING "btree" ("status", "next_attempt_at", "created_at");

CREATE INDEX "notification_outbox_ticket_idx" ON "notification"."outbox" USING "btree" ("ticket_id", "aggregate_version", "created_at");

CREATE INDEX "audit_event_actor_principal_fk_idx" ON "operations"."audit_event" USING "btree" ("actor_principal_id");

CREATE INDEX "operations_audit_event_actor_idx" ON "operations"."audit_event" USING "btree" ("actor_principal_id", "occurred_at" DESC) WHERE ("actor_principal_id" IS NOT NULL);

CREATE INDEX "operations_audit_event_occurred_idx" ON "operations"."audit_event" USING "btree" ("occurred_at" DESC, "id" DESC);

CREATE INDEX "operations_backup_checkpoint_retention_idx" ON "operations"."backup_checkpoint" USING "btree" ("retention_until", "created_at" DESC);

CREATE INDEX "operations_backup_retention_epoch_id_idx" ON "operations"."backup_checkpoint" USING "btree" ("retention_until_epoch_ms", "id");

CREATE INDEX "operations_backup_retention_epoch_idx" ON "operations"."backup_checkpoint" USING "btree" ("retention_until_epoch_ms", "created_at" DESC);

CREATE INDEX "operations_restore_drill_backup_idx" ON "operations"."restore_drill" USING "btree" ("backup_checkpoint_id", "completed_at" DESC);

CREATE UNIQUE INDEX "closure_intake_current_idx" ON "pilot_ticket"."closure_record" USING "btree" ("intake_id") WHERE (("intake_id" IS NOT NULL) AND ("restored_at" IS NULL));

CREATE INDEX "closure_intake_version_idx" ON "pilot_ticket"."closure_record" USING "btree" ("intake_id", "before_version") WHERE ("intake_id" IS NOT NULL);

CREATE INDEX "closure_pending_notification_idx" ON "pilot_ticket"."closure_record" USING "btree" ("ended_at", "id") WHERE ("notification_processed_at" IS NULL);

CREATE INDEX "closure_pending_restore_notification_idx" ON "pilot_ticket"."closure_record" USING "btree" ("restored_at", "id") WHERE (("restored_at" IS NOT NULL) AND ("restoration_notification_processed_at" IS NULL));

CREATE INDEX "closure_record_aborted_cycle_event_fk_idx" ON "pilot_ticket"."closure_record" USING "btree" ("aborted_cycle_event_id");

CREATE INDEX "closure_record_intake_event_fk_idx" ON "pilot_ticket"."closure_record" USING "btree" ("closure_intake_event_id");

CREATE INDEX "closure_record_intake_fk_idx" ON "pilot_ticket"."closure_record" USING "btree" ("intake_id");

CREATE INDEX "closure_record_ticket_event_fk_idx" ON "pilot_ticket"."closure_record" USING "btree" ("closure_ticket_event_id");

CREATE INDEX "closure_record_ticket_fk_idx" ON "pilot_ticket"."closure_record" USING "btree" ("ticket_id");

CREATE INDEX "closure_supplement_target_idx" ON "pilot_ticket"."closure_supplement_termination" USING "btree" ("ticket_id", "source_intake_id", "source_ref", "revision");

CREATE INDEX "closure_supplement_term_source_intake_fk_idx" ON "pilot_ticket"."closure_supplement_termination" USING "btree" ("source_intake_id");

CREATE UNIQUE INDEX "closure_ticket_current_idx" ON "pilot_ticket"."closure_record" USING "btree" ("ticket_id") WHERE (("ticket_id" IS NOT NULL) AND ("restored_at" IS NULL));

CREATE INDEX "closure_ticket_version_idx" ON "pilot_ticket"."closure_record" USING "btree" ("ticket_id", "before_version") WHERE ("ticket_id" IS NOT NULL);

CREATE INDEX "follow_up_current_due_idx" ON "pilot_ticket"."follow_up_schedule" USING "btree" ("due_epoch_ms", "ticket_id") WHERE ("due_epoch_ms" IS NOT NULL);

CREATE INDEX "follow_up_schedule_rev_ticket_event_fk_idx" ON "pilot_ticket"."follow_up_schedule_revision" USING "btree" ("ticket_id", "ticket_event_id");

CREATE INDEX "follow_up_schedule_ticket_event_fk_idx" ON "pilot_ticket"."follow_up_schedule" USING "btree" ("ticket_id", "scheduled_event_id");

CREATE INDEX "follow_up_schedule_ticket_version_fk_idx" ON "pilot_ticket"."follow_up_schedule" USING "btree" ("ticket_id", "schedule_version");

CREATE UNIQUE INDEX "follow_up_ticket_event_reference_idx" ON "pilot_ticket"."ticket_event" USING "btree" ("ticket_id", "event_id");

CREATE INDEX "p2016_access_event_actor_idx" ON "pilot_ticket"."reporter_access_event" USING "btree" ("actor_principal_id");

CREATE INDEX "p2016_access_event_grant_idx" ON "pilot_ticket"."reporter_access_event" USING "btree" ("grant_id");

CREATE INDEX "p2016_access_event_session_idx" ON "pilot_ticket"."reporter_access_event" USING "btree" ("session_id");

CREATE INDEX "p2016_access_event_ticket_idx" ON "pilot_ticket"."reporter_access_event" USING "btree" ("ticket_id", "occurred_at", "id");

CREATE INDEX "p2016_command_actor_idx" ON "pilot_ticket"."ticket_command_receipt" USING "btree" ("actor_principal_id");

CREATE INDEX "p2016_command_control_event_idx" ON "pilot_ticket"."ticket_command_receipt" USING "btree" ("result_control_event_id");

CREATE INDEX "p2016_command_review_idx" ON "pilot_ticket"."ticket_command_receipt" USING "btree" ("review_id");

CREATE INDEX "p2016_command_session_idx" ON "pilot_ticket"."ticket_command_receipt" USING "btree" ("conversation_session_id");

CREATE INDEX "p2016_command_ticket_event_idx" ON "pilot_ticket"."ticket_command_receipt" USING "btree" ("result_ticket_event_id");

CREATE INDEX "p2016_command_ticket_idx" ON "pilot_ticket"."ticket_command_receipt" USING "btree" ("ticket_id", "created_at", "id");

CREATE INDEX "p2016_grant_expiry_idx" ON "pilot_ticket"."reporter_access_grant" USING "btree" ("state", "expires_epoch_ms");

CREATE INDEX "p2016_grant_message_idx" ON "pilot_ticket"."reporter_access_grant" USING "btree" ("message_id");

CREATE INDEX "p2016_grant_public_ref_idx" ON "pilot_ticket"."reporter_access_grant" USING "btree" ("public_ref_id", "ticket_id", "reporter_binding_hash");

CREATE INDEX "p2016_grant_ticket_idx" ON "pilot_ticket"."reporter_access_grant" USING "btree" ("ticket_id");

CREATE INDEX "p2016_public_ref_journey_idx" ON "pilot_ticket"."reporter_public_ref" USING "btree" ("journey_id");

CREATE INDEX "p2016_session_expiry_idx" ON "pilot_ticket"."reporter_access_session" USING "btree" ("state", "expires_epoch_ms");

CREATE INDEX "p2016_session_public_ref_idx" ON "pilot_ticket"."reporter_access_session" USING "btree" ("public_ref_id", "ticket_id", "reporter_binding_hash");

CREATE INDEX "p2016_session_ticket_idx" ON "pilot_ticket"."reporter_access_session" USING "btree" ("ticket_id");

CREATE INDEX "p2016_ticket_keyset_idx" ON "pilot_ticket"."ticket" USING "btree" ("updated_at" DESC, "id" DESC);

CREATE INDEX "personal_material_read_source_intake_fk_idx" ON "pilot_ticket"."personal_material_read_position" USING "btree" ("source_intake_id");

CREATE INDEX "pilot_team_member_principal_idx" ON "pilot_ticket"."pilot_team_member" USING "btree" ("principal_id", "team_id");

CREATE INDEX "pilot_ticket_auto_complete_epoch_idx" ON "pilot_ticket"."ticket" USING "btree" ("auto_complete_epoch_ms", "id") WHERE ("auto_complete_epoch_ms" IS NOT NULL);

CREATE INDEX "staff_completion_commit_cycle_fk_idx" ON "pilot_ticket"."staff_completion_notification_commitment" USING "btree" ("ticket_id", "cycle_id", "ticket_event_id", "source_intake_id");

CREATE INDEX "supplement_disposition_target_idx" ON "pilot_ticket"."workbench_supplement_disposition" USING "btree" ("ticket_id", "source_intake_id", "source_ref", "revision", "occurred_at", "id");

CREATE INDEX "supplement_reply_target_idx" ON "pilot_ticket"."workbench_supplement_reply_binding" USING "btree" ("ticket_id", "source_intake_id", "source_ref", "revision", "message_id");

CREATE INDEX "ticket_auto_complete_idx" ON "pilot_ticket"."ticket" USING "btree" ("auto_complete_at") WHERE (("status" = 'RESOLVED'::"text") AND ("auto_complete_at" IS NOT NULL));

CREATE INDEX "ticket_command_receipt_closure_intake_fk_idx" ON "pilot_ticket"."ticket_command_receipt" USING "btree" ("closure_intake_id");

CREATE INDEX "ticket_command_receipt_source_intake_fk_idx" ON "pilot_ticket"."ticket_command_receipt" USING "btree" ("source_intake_id");

CREATE INDEX "ticket_cycle_reopen_completed_cycle_fk_idx" ON "pilot_ticket"."ticket_cycle_reopen" USING "btree" ("ticket_id", "completed_cycle_id", "completion_event_id", "source_intake_id");

CREATE INDEX "ticket_cycle_reopen_new_cycle_event_fk_idx" ON "pilot_ticket"."ticket_cycle_reopen" USING "btree" ("ticket_id", "new_cycle_id", "reopen_event_id");

CREATE INDEX "ticket_cycle_reopen_reopen_event_fk_idx" ON "pilot_ticket"."ticket_cycle_reopen" USING "btree" ("ticket_id", "reopen_event_id");

CREATE INDEX "ticket_event_last_transition_idx" ON "pilot_ticket"."ticket_event" USING "btree" ("ticket_id", "aggregate_version" DESC, "event_ordinal" DESC) INCLUDE ("created_at", "new_status") WHERE ("old_status" IS DISTINCT FROM "new_status");

CREATE INDEX "ticket_event_ticket_version_idx" ON "pilot_ticket"."ticket_event" USING "btree" ("ticket_id", "aggregate_version", "event_ordinal");

CREATE INDEX "ticket_handling_cycle_event_ticket_event_fk_idx" ON "pilot_ticket"."ticket_handling_cycle_event" USING "btree" ("ticket_id", "ticket_event_id");

CREATE INDEX "ticket_handling_cycle_first_event_fk_idx" ON "pilot_ticket"."ticket_handling_cycle" USING "btree" ("ticket_id", "first_responsibility_event_id");

CREATE INDEX "ticket_handling_cycle_first_principal_fk_idx" ON "pilot_ticket"."ticket_handling_cycle" USING "btree" ("first_responsibility_principal_id");

CREATE INDEX "ticket_handling_cycle_first_team_fk_idx" ON "pilot_ticket"."ticket_handling_cycle" USING "btree" ("first_responsibility_team_id");

CREATE INDEX "ticket_handling_cycle_source_intake_fk_idx" ON "pilot_ticket"."ticket_handling_cycle" USING "btree" ("source_intake_id");

CREATE INDEX "ticket_handling_cycle_start_event_fk_idx" ON "pilot_ticket"."ticket_handling_cycle" USING "btree" ("ticket_id", "cycle_start_event_id");

CREATE INDEX "ticket_id_current_handling_cycle_fk_idx" ON "pilot_ticket"."ticket" USING "btree" ("id", "current_handling_cycle_id");

CREATE INDEX "ticket_open_updated_idx" ON "pilot_ticket"."ticket" USING "btree" ("date_trunc"('second'::"text", "updated_at") DESC, "id" DESC) WHERE ("status" <> ALL (ARRAY['RESOLVED'::"text", 'COMPLETED'::"text", 'DISMISSED'::"text"]));

CREATE INDEX "ticket_public_progress_latest_idx" ON "pilot_ticket"."ticket_public_progress" USING "btree" ("ticket_id", "ticket_version" DESC);

CREATE INDEX "ticket_public_progress_ticket_event_fk_idx" ON "pilot_ticket"."ticket_public_progress" USING "btree" ("ticket_event_id");

CREATE INDEX "ticket_queue_idx" ON "pilot_ticket"."ticket" USING "btree" ("resolver_team_id", "status", "created_at");

CREATE INDEX "ticket_resolved_terminal_idx" ON "pilot_ticket"."ticket" USING "btree" ("terminal_at" DESC, "id" DESC) WHERE ("status" = 'RESOLVED'::"text");

CREATE INDEX "ticket_terminal_idx" ON "pilot_ticket"."ticket" USING "btree" ("terminal_at" DESC, "id" DESC) WHERE ("status" = ANY (ARRAY['COMPLETED'::"text", 'DISMISSED'::"text"]));

CREATE INDEX "workbench_auth_event_principal_idx" ON "pilot_ticket"."workbench_auth_event" USING "btree" ("principal_id", "occurred_at", "id");

CREATE INDEX "workbench_auth_event_session_idx" ON "pilot_ticket"."workbench_auth_event" USING "btree" ("session_id", "occurred_at", "id");

CREATE INDEX "workbench_auth_session_expiry_idx" ON "pilot_ticket"."workbench_auth_session" USING "btree" ("state", "expires_epoch_ms");

CREATE INDEX "workbench_auth_session_principal_idx" ON "pilot_ticket"."workbench_auth_session" USING "btree" ("principal_id", "state", "expires_epoch_ms");

CREATE INDEX "workbench_item_follow_active_idx" ON "pilot_ticket"."workbench_item_follow" USING "btree" ("principal_id", "source_intake_id") WHERE "following";

CREATE INDEX "workbench_item_follow_source_intake_fk_idx" ON "pilot_ticket"."workbench_item_follow" USING "btree" ("source_intake_id");

CREATE INDEX "workbench_login_intent_expiry_idx" ON "pilot_ticket"."workbench_login_intent" USING "btree" ("expires_epoch_ms", "consumed_epoch_ms");

CREATE INDEX "workbench_supp_disp_actor_fk_idx" ON "pilot_ticket"."workbench_supplement_disposition" USING "btree" ("actor_principal_id");

CREATE INDEX "workbench_supp_disp_source_intake_fk_idx" ON "pilot_ticket"."workbench_supplement_disposition" USING "btree" ("source_intake_id");

CREATE INDEX "workbench_supp_reply_source_intake_fk_idx" ON "pilot_ticket"."workbench_supplement_reply_binding" USING "btree" ("source_intake_id");

CREATE INDEX "reporter_gender_due" ON "reporter_private"."gender" USING "btree" ("source_scope", "requested_ms") WHERE ("requested_ms" IS NOT NULL);

CREATE UNIQUE INDEX "one_queued_per_scope" ON "reporter_sync"."operation" USING "btree" ("source_scope") WHERE (("trigger_kind" = 'MANUAL'::"text") AND ("authority_id" IS NULL) AND ("withdrawn_at" IS NULL));

CREATE INDEX "recent_runs" ON "reporter_sync"."operation" USING "btree" ("source_scope", "requested_at" DESC, "run_id" DESC);

CREATE INDEX "manual_supplement_expiry" ON "workbench_reporter"."manual_supplement" USING "btree" ("retention_until_epoch_ms", "id");

CREATE INDEX "manual_supplement_journey" ON "workbench_reporter"."manual_supplement" USING "btree" ("journey_id");

CREATE INDEX "manual_supplement_ticket" ON "workbench_reporter"."manual_supplement" USING "btree" ("ticket_id", "input_revision");
