-- B0001 / 20-keys

ALTER TABLE ONLY "bot_reporter"."pending"
    ADD CONSTRAINT "pending_pkey" PRIMARY KEY ("intake_id");

ALTER TABLE ONLY "channel"."message_inbox"
    ADD CONSTRAINT "message_inbox_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "channel"."message_inbox"
    ADD CONSTRAINT "message_inbox_provider_msg_unique" UNIQUE ("provider", "msg_id");

ALTER TABLE ONLY "communication"."delivery_attempt"
    ADD CONSTRAINT "communication_delivery_attempt_number_unique" UNIQUE ("delivery_id", "attempt_no");

ALTER TABLE ONLY "communication"."delivery"
    ADD CONSTRAINT "communication_delivery_target_unique" UNIQUE ("outbox_id", "provider", "channel_account_id", "target_type", "target_hash");

ALTER TABLE ONLY "communication"."message"
    ADD CONSTRAINT "communication_message_command_unique" UNIQUE ("idempotency_scope", "client_command_id");

ALTER TABLE ONLY "communication"."delivery_attempt"
    ADD CONSTRAINT "delivery_attempt_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "communication"."delivery"
    ADD CONSTRAINT "delivery_idempotency_key_key" UNIQUE ("idempotency_key");

ALTER TABLE ONLY "communication"."delivery"
    ADD CONSTRAINT "delivery_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "communication"."incident_notification_binding"
    ADD CONSTRAINT "incident_notification_binding_communication_message_id_key" UNIQUE ("communication_message_id");

ALTER TABLE ONLY "communication"."incident_notification_binding"
    ADD CONSTRAINT "incident_notification_binding_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "communication"."message"
    ADD CONSTRAINT "message_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "communication"."outbox"
    ADD CONSTRAINT "outbox_idempotency_key_key" UNIQUE ("idempotency_key");

ALTER TABLE ONLY "communication"."outbox"
    ADD CONSTRAINT "outbox_message_id_key" UNIQUE ("message_id");

ALTER TABLE ONLY "communication"."outbox"
    ADD CONSTRAINT "outbox_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "communication"."incident_notification_binding"
    ADD CONSTRAINT "p2012_notification_identity" UNIQUE ("incident_event_id", "audience_type", "audience_binding_hash", "template_code", "template_version");

ALTER TABLE ONLY "communication"."ticket_notification_binding"
    ADD CONSTRAINT "p2016_notification_identity" UNIQUE ("ticket_event_id", "notification_type", "recipient_binding_hash", "destination_type", "template_version");

ALTER TABLE ONLY "communication"."ticket_notification_binding"
    ADD CONSTRAINT "ticket_notification_binding_delivery_id_key" UNIQUE ("delivery_id");

ALTER TABLE ONLY "communication"."ticket_notification_binding"
    ADD CONSTRAINT "ticket_notification_binding_message_id_key" UNIQUE ("message_id");

ALTER TABLE ONLY "communication"."ticket_notification_binding"
    ADD CONSTRAINT "ticket_notification_binding_outbox_id_key" UNIQUE ("outbox_id");

ALTER TABLE ONLY "communication"."ticket_notification_binding"
    ADD CONSTRAINT "ticket_notification_binding_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "communication"."ticket_round_notification_binding"
    ADD CONSTRAINT "ticket_round_notification_bin_cycle_id_node_destination_typ_key" UNIQUE ("cycle_id", "node", "destination_type");

ALTER TABLE ONLY "communication"."ticket_round_notification_binding"
    ADD CONSTRAINT "ticket_round_notification_binding_notification_binding_id_key" UNIQUE ("notification_binding_id");

ALTER TABLE ONLY "communication"."ticket_round_notification_binding"
    ADD CONSTRAINT "ticket_round_notification_binding_pkey" PRIMARY KEY ("cycle_id", "node", "recipient_binding_hash", "destination_type");

ALTER TABLE ONLY "conversation"."assignment"
    ADD CONSTRAINT "assignment_pkey" PRIMARY KEY ("session_id");

ALTER TABLE ONLY "conversation"."control_event"
    ADD CONSTRAINT "control_event_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "conversation"."control_event"
    ADD CONSTRAINT "conversation_control_event_command_unique" UNIQUE ("idempotency_scope", "client_command_id");

ALTER TABLE ONLY "conversation"."control_event"
    ADD CONSTRAINT "conversation_control_event_ordinal_unique" UNIQUE ("session_id", "event_ordinal");

ALTER TABLE ONLY "conversation"."item"
    ADD CONSTRAINT "conversation_item_id_session_unique" UNIQUE ("id", "session_id");

ALTER TABLE ONLY "conversation"."item"
    ADD CONSTRAINT "conversation_item_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "conversation"."item"
    ADD CONSTRAINT "conversation_item_session_sequence_unique" UNIQUE ("session_id", "sequence_no");

ALTER TABLE ONLY "conversation"."item_source_binding"
    ADD CONSTRAINT "conversation_item_source_binding_identity_unique" UNIQUE ("projector_name", "source_stream", "source_type", "source_id", "projection_variant", "session_id");

ALTER TABLE ONLY "conversation"."item_source_binding"
    ADD CONSTRAINT "conversation_item_source_binding_pkey" PRIMARY KEY ("item_id");

ALTER TABLE ONLY "conversation"."projection_checkpoint"
    ADD CONSTRAINT "conversation_projection_checkpoint_pkey" PRIMARY KEY ("projector_name", "source_stream");

ALTER TABLE ONLY "conversation"."read_cursor"
    ADD CONSTRAINT "conversation_read_cursor_pkey" PRIMARY KEY ("principal_id", "session_id");

ALTER TABLE ONLY "conversation"."realtime_event"
    ADD CONSTRAINT "conversation_realtime_event_event_key_unique" UNIQUE ("event_key");

ALTER TABLE ONLY "conversation"."realtime_event"
    ADD CONSTRAINT "conversation_realtime_event_pkey" PRIMARY KEY ("event_id");

ALTER TABLE ONLY "conversation"."realtime_stream_state"
    ADD CONSTRAINT "conversation_realtime_stream_state_pkey" PRIMARY KEY ("stream_name");

ALTER TABLE ONLY "conversation"."session"
    ADD CONSTRAINT "conversation_session_creation_idempotency_key_unique" UNIQUE ("creation_idempotency_key");

ALTER TABLE ONLY "conversation"."thread"
    ADD CONSTRAINT "conversation_thread_key_unique" UNIQUE ("thread_key");

ALTER TABLE ONLY "conversation"."thread"
    ADD CONSTRAINT "conversation_thread_natural_key_unique" UNIQUE ("provider", "channel_account_id", "chat_type", "external_thread_key");

ALTER TABLE ONLY "conversation"."handoff"
    ADD CONSTRAINT "handoff_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "conversation"."handoff"
    ADD CONSTRAINT "handoff_request_command_id_key" UNIQUE ("request_command_id");

ALTER TABLE ONLY "conversation"."session"
    ADD CONSTRAINT "session_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "conversation"."thread"
    ADD CONSTRAINT "thread_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "directory"."current_snapshot"
    ADD CONSTRAINT "current_snapshot_pkey" PRIMARY KEY ("source_scope");

ALTER TABLE ONLY "directory"."department_current"
    ADD CONSTRAINT "department_current_pkey" PRIMARY KEY ("source_scope", "provider_department_id");

ALTER TABLE ONLY "directory"."identity_binding"
    ADD CONSTRAINT "identity_binding_pkey" PRIMARY KEY ("source_scope", "reporter_identity_hash");

ALTER TABLE ONLY "directory"."member_current"
    ADD CONSTRAINT "member_current_pkey" PRIMARY KEY ("source_scope", "provider_user_id");

ALTER TABLE ONLY "directory"."membership_current"
    ADD CONSTRAINT "membership_current_pkey" PRIMARY KEY ("source_scope", "provider_user_id", "provider_department_id");

ALTER TABLE ONLY "directory"."sync_run"
    ADD CONSTRAINT "sync_run_pkey" PRIMARY KEY ("run_id");

ALTER TABLE ONLY "incident"."candidate_review"
    ADD CONSTRAINT "candidate_review_candidate_key_key" UNIQUE ("candidate_key");

ALTER TABLE ONLY "incident"."candidate_review"
    ADD CONSTRAINT "candidate_review_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "incident"."command_receipt"
    ADD CONSTRAINT "command_receipt_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "incident"."incident_event"
    ADD CONSTRAINT "incident_event_event_key_key" UNIQUE ("event_key");

ALTER TABLE ONLY "incident"."incident_event"
    ADD CONSTRAINT "incident_event_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "incident"."incident"
    ADD CONSTRAINT "incident_incident_no_key" UNIQUE ("incident_no");

ALTER TABLE ONLY "incident"."incident"
    ADD CONSTRAINT "incident_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "incident"."incident_report"
    ADD CONSTRAINT "incident_report_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "incident"."candidate_review"
    ADD CONSTRAINT "p2012_candidate_identity" UNIQUE ("source_decision_id", "source_result_hash");

ALTER TABLE ONLY "incident"."command_receipt"
    ADD CONSTRAINT "p2012_command_identity" UNIQUE ("command_scope", "client_command_id");

ALTER TABLE ONLY "incident"."incident_event"
    ADD CONSTRAINT "p2012_event_candidate_ordinal" UNIQUE ("candidate_review_id", "event_ordinal");

ALTER TABLE ONLY "incident"."incident_event"
    ADD CONSTRAINT "p2012_event_incident_ordinal" UNIQUE ("incident_id", "event_ordinal");

ALTER TABLE ONLY "incident"."incident_report"
    ADD CONSTRAINT "p2012_report_identity" UNIQUE ("incident_id", "source_decision_id");

ALTER TABLE ONLY "incident"."reporter_subscription"
    ADD CONSTRAINT "p2012_subscription_identity" UNIQUE ("incident_id", "reporter_identity_hash");

ALTER TABLE ONLY "incident"."reporter_subscription"
    ADD CONSTRAINT "reporter_subscription_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "intake"."channel_leg"
    ADD CONSTRAINT "channel_leg_journey_ordinal_unique" UNIQUE ("journey_id", "leg_ordinal");

ALTER TABLE ONLY "intake"."channel_leg"
    ADD CONSTRAINT "channel_leg_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "intake"."channel_leg"
    ADD CONSTRAINT "channel_leg_source_intake_id_key" UNIQUE ("source_intake_id");

ALTER TABLE ONLY "intake"."channel_leg"
    ADD CONSTRAINT "channel_leg_web_identity_unique" UNIQUE ("id", "source_intake_id", "web_submission_id");

ALTER TABLE ONLY "intake"."contact_journey"
    ADD CONSTRAINT "contact_journey_creation_key_key" UNIQUE ("creation_key");

ALTER TABLE ONLY "intake"."contact_journey"
    ADD CONSTRAINT "contact_journey_origin_intake_id_key" UNIQUE ("origin_intake_id");

ALTER TABLE ONLY "intake"."contact_journey"
    ADD CONSTRAINT "contact_journey_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "intake"."continuation_ref"
    ADD CONSTRAINT "continuation_ref_issue_idempotency_key_key" UNIQUE ("issue_idempotency_key");

ALTER TABLE ONLY "intake"."continuation_ref"
    ADD CONSTRAINT "continuation_ref_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "intake"."continuation_ref"
    ADD CONSTRAINT "continuation_ref_token_hash_key" UNIQUE ("token_hash");

ALTER TABLE ONLY "intake"."deterministic_decision"
    ADD CONSTRAINT "deterministic_decision_decision_key_key" UNIQUE ("decision_key");

ALTER TABLE ONLY "intake"."deterministic_decision"
    ADD CONSTRAINT "deterministic_decision_journey_ordinal_unique" UNIQUE ("journey_id", "decision_ordinal");

ALTER TABLE ONLY "intake"."deterministic_decision"
    ADD CONSTRAINT "deterministic_decision_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "intake"."manual_review_item"
    ADD CONSTRAINT "manual_review_item_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "intake"."manual_review_item"
    ADD CONSTRAINT "manual_review_item_review_key_key" UNIQUE ("review_key");

ALTER TABLE ONLY "intake"."safe_action_suggestion"
    ADD CONSTRAINT "safe_action_decision_ordinal_unique" UNIQUE ("decision_id", "action_ordinal");

ALTER TABLE ONLY "intake"."safe_action_suggestion"
    ADD CONSTRAINT "safe_action_suggestion_action_key_key" UNIQUE ("action_key");

ALTER TABLE ONLY "intake"."safe_action_suggestion"
    ADD CONSTRAINT "safe_action_suggestion_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "intake"."service_intake_event"
    ADD CONSTRAINT "service_intake_event_pkey" PRIMARY KEY ("event_id");

ALTER TABLE ONLY "intake"."service_intake"
    ADD CONSTRAINT "service_intake_intake_no_key" UNIQUE ("intake_no");

ALTER TABLE ONLY "intake"."service_intake"
    ADD CONSTRAINT "service_intake_manual_command_receipt_id_key" UNIQUE ("manual_command_receipt_id");

ALTER TABLE ONLY "intake"."service_intake_message"
    ADD CONSTRAINT "service_intake_message_channel_message_id_key" UNIQUE ("channel_message_id");

ALTER TABLE ONLY "intake"."service_intake_message"
    ADD CONSTRAINT "service_intake_message_pkey" PRIMARY KEY ("intake_id", "channel_message_id");

ALTER TABLE ONLY "intake"."service_intake_message"
    ADD CONSTRAINT "service_intake_message_sequence_unique" UNIQUE ("intake_id", "sequence_no");

ALTER TABLE ONLY "intake"."service_intake"
    ADD CONSTRAINT "service_intake_pilot_ticket_unique" UNIQUE ("pilot_ticket_id");

ALTER TABLE ONLY "intake"."service_intake"
    ADD CONSTRAINT "service_intake_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "intake"."service_intake"
    ADD CONSTRAINT "service_intake_primary_message_id_key" UNIQUE ("primary_message_id");

ALTER TABLE ONLY "intake"."ticket_reporter_profile"
    ADD CONSTRAINT "ticket_reporter_profile_pkey" PRIMARY KEY ("ticket_id");

ALTER TABLE ONLY "intake"."web_request_binding"
    ADD CONSTRAINT "web_binding_intake_reporter_unique" UNIQUE ("intake_id", "canonical_reporter_binding");

ALTER TABLE ONLY "intake"."web_command_receipt"
    ADD CONSTRAINT "web_command_receipt_idempotency_unique" UNIQUE ("scope_hash", "client_command_id");

ALTER TABLE ONLY "intake"."web_command_receipt"
    ADD CONSTRAINT "web_command_receipt_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "intake"."web_media_upload"
    ADD CONSTRAINT "web_media_idempotency" UNIQUE ("scope_hash", "client_command_id");

ALTER TABLE ONLY "intake"."web_media_upload"
    ADD CONSTRAINT "web_media_upload_pkey" PRIMARY KEY ("media_ref");

ALTER TABLE ONLY "intake"."web_report_evaluation"
    ADD CONSTRAINT "web_report_evaluation_completed_cycle_id_key" UNIQUE ("completed_cycle_id");

ALTER TABLE ONLY "intake"."web_report_evaluation"
    ADD CONSTRAINT "web_report_evaluation_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "intake"."web_report_evaluation"
    ADD CONSTRAINT "web_report_evaluation_scope_hash_client_command_id_key" UNIQUE ("scope_hash", "client_command_id");

ALTER TABLE ONLY "intake"."web_report_urge"
    ADD CONSTRAINT "web_report_urge_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "intake"."web_report_urge"
    ADD CONSTRAINT "web_report_urge_scope_hash_client_command_id_key" UNIQUE ("scope_hash", "client_command_id");

ALTER TABLE ONLY "intake"."web_report_urge"
    ADD CONSTRAINT "web_report_urge_sequence_no_key" UNIQUE ("sequence_no");

ALTER TABLE ONLY "intake"."web_request_binding"
    ADD CONSTRAINT "web_request_binding_pkey" PRIMARY KEY ("intake_id");

ALTER TABLE ONLY "intake"."web_request_binding"
    ADD CONSTRAINT "web_request_binding_request_ref_key" UNIQUE ("request_ref");

ALTER TABLE ONLY "intake"."web_submission"
    ADD CONSTRAINT "web_submission_id_intake_unique" UNIQUE ("id", "intake_id");

ALTER TABLE ONLY "intake"."web_submission"
    ADD CONSTRAINT "web_submission_intake_revision_unique" UNIQUE ("intake_id", "input_revision");

ALTER TABLE ONLY "intake"."web_submission"
    ADD CONSTRAINT "web_submission_intake_sequence_unique" UNIQUE ("intake_id", "sequence_no");

ALTER TABLE ONLY "intake"."web_submission"
    ADD CONSTRAINT "web_submission_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "notification"."card_action_receipt"
    ADD CONSTRAINT "card_action_receipt_pkey" PRIMARY KEY ("task_id", "event_req_id");

ALTER TABLE ONLY "notification"."card_action_task"
    ADD CONSTRAINT "card_action_task_event_action_actor_unique" UNIQUE ("ticket_event_id", "action_key", "actor_wecom_user_id");

ALTER TABLE ONLY "notification"."card_action_task"
    ADD CONSTRAINT "card_action_task_pkey" PRIMARY KEY ("task_id");

ALTER TABLE ONLY "notification"."delivery_attempt"
    ADD CONSTRAINT "delivery_attempt_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "notification"."delivery"
    ADD CONSTRAINT "delivery_idempotency_key_key" UNIQUE ("idempotency_key");

ALTER TABLE ONLY "notification"."delivery"
    ADD CONSTRAINT "delivery_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "notification"."delivery_attempt"
    ADD CONSTRAINT "notification_delivery_attempt_unique" UNIQUE ("delivery_id", "attempt_no");

ALTER TABLE ONLY "notification"."delivery"
    ADD CONSTRAINT "notification_delivery_outbox_target_unique" UNIQUE ("outbox_id", "channel", "target_key");

ALTER TABLE ONLY "notification"."outbox"
    ADD CONSTRAINT "notification_outbox_event_template_unique" UNIQUE ("ticket_event_id", "template_code");

ALTER TABLE ONLY "notification"."outbox"
    ADD CONSTRAINT "outbox_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "operations"."audit_event"
    ADD CONSTRAINT "audit_event_event_key_key" UNIQUE ("event_key");

ALTER TABLE ONLY "operations"."audit_event"
    ADD CONSTRAINT "audit_event_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "operations"."backup_checkpoint"
    ADD CONSTRAINT "backup_checkpoint_backup_id_key" UNIQUE ("backup_id");

ALTER TABLE ONLY "operations"."backup_checkpoint"
    ADD CONSTRAINT "backup_checkpoint_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "operations"."restore_drill"
    ADD CONSTRAINT "restore_drill_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "operations"."restore_drill"
    ADD CONSTRAINT "restore_drill_restore_id_key" UNIQUE ("restore_id");

ALTER TABLE ONLY "pilot_ticket"."closure_record"
    ADD CONSTRAINT "closure_record_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "pilot_ticket"."closure_supplement_termination"
    ADD CONSTRAINT "closure_supplement_termination_pkey" PRIMARY KEY ("closure_id", "source_intake_id", "source_ref", "revision");

ALTER TABLE ONLY "pilot_ticket"."follow_up_due_signal"
    ADD CONSTRAINT "follow_up_due_signal_pkey" PRIMARY KEY ("ticket_id", "schedule_version");

ALTER TABLE ONLY "pilot_ticket"."follow_up_schedule"
    ADD CONSTRAINT "follow_up_schedule_pkey" PRIMARY KEY ("ticket_id");

ALTER TABLE ONLY "pilot_ticket"."follow_up_schedule_revision"
    ADD CONSTRAINT "follow_up_schedule_revision_pkey" PRIMARY KEY ("ticket_id", "schedule_version");

ALTER TABLE ONLY "pilot_ticket"."follow_up_schedule_revision"
    ADD CONSTRAINT "follow_up_schedule_revision_ticket_event_id_key" UNIQUE ("ticket_event_id");

ALTER TABLE ONLY "pilot_ticket"."ticket_handling_cycle"
    ADD CONSTRAINT "handling_cycle_completion_source" UNIQUE ("ticket_id", "id", "staff_completion_event_id", "source_intake_id");

ALTER TABLE ONLY "pilot_ticket"."ticket_handling_cycle_event"
    ADD CONSTRAINT "handling_cycle_event_identity" UNIQUE ("ticket_id", "cycle_id", "ticket_event_id");

ALTER TABLE ONLY "pilot_ticket"."ticket_command_receipt"
    ADD CONSTRAINT "p2016_command_identity" UNIQUE ("command_scope", "client_command_id");

ALTER TABLE ONLY "pilot_ticket"."reporter_public_ref"
    ADD CONSTRAINT "p2016_public_ref_binding" UNIQUE ("id", "ticket_id", "reporter_binding_hash");

ALTER TABLE ONLY "pilot_ticket"."personal_material_read_position"
    ADD CONSTRAINT "personal_material_read_position_pkey" PRIMARY KEY ("principal_id", "source_kind", "source_intake_id");

ALTER TABLE ONLY "pilot_ticket"."pilot_principal"
    ADD CONSTRAINT "pilot_principal_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "pilot_ticket"."pilot_principal_role"
    ADD CONSTRAINT "pilot_principal_role_pkey" PRIMARY KEY ("principal_id", "role");

ALTER TABLE ONLY "pilot_ticket"."pilot_principal"
    ADD CONSTRAINT "pilot_principal_wecom_user_id_key" UNIQUE ("wecom_user_id");

ALTER TABLE ONLY "pilot_ticket"."pilot_team_member"
    ADD CONSTRAINT "pilot_team_member_pkey" PRIMARY KEY ("team_id", "principal_id");

ALTER TABLE ONLY "pilot_ticket"."reporter_access_event"
    ADD CONSTRAINT "reporter_access_event_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "pilot_ticket"."reporter_access_grant"
    ADD CONSTRAINT "reporter_access_grant_delivery_id_key" UNIQUE ("delivery_id");

ALTER TABLE ONLY "pilot_ticket"."reporter_access_grant"
    ADD CONSTRAINT "reporter_access_grant_pkey" PRIMARY KEY ("grant_id");

ALTER TABLE ONLY "pilot_ticket"."reporter_access_grant"
    ADD CONSTRAINT "reporter_access_grant_token_hash_key" UNIQUE ("token_hash");

ALTER TABLE ONLY "pilot_ticket"."reporter_access_session"
    ADD CONSTRAINT "reporter_access_session_grant_id_key" UNIQUE ("grant_id");

ALTER TABLE ONLY "pilot_ticket"."reporter_access_session"
    ADD CONSTRAINT "reporter_access_session_pkey" PRIMARY KEY ("session_id");

ALTER TABLE ONLY "pilot_ticket"."reporter_access_session"
    ADD CONSTRAINT "reporter_access_session_session_token_hash_key" UNIQUE ("session_token_hash");

ALTER TABLE ONLY "pilot_ticket"."reporter_public_ref"
    ADD CONSTRAINT "reporter_public_ref_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "pilot_ticket"."reporter_public_ref"
    ADD CONSTRAINT "reporter_public_ref_public_ref_key" UNIQUE ("public_ref");

ALTER TABLE ONLY "pilot_ticket"."reporter_public_ref"
    ADD CONSTRAINT "reporter_public_ref_ticket_id_key" UNIQUE ("ticket_id");

ALTER TABLE ONLY "pilot_ticket"."resolver_team"
    ADD CONSTRAINT "resolver_team_pkey" PRIMARY KEY ("team_id");

ALTER TABLE ONLY "pilot_ticket"."staff_completion_notification_commitment"
    ADD CONSTRAINT "staff_completion_notification_commitment_pkey" PRIMARY KEY ("cycle_id");

ALTER TABLE ONLY "pilot_ticket"."staff_completion_notification_commitment"
    ADD CONSTRAINT "staff_completion_notification_commitment_ticket_event_id_key" UNIQUE ("ticket_event_id");

ALTER TABLE ONLY "pilot_ticket"."ticket_command_receipt"
    ADD CONSTRAINT "ticket_command_receipt_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "pilot_ticket"."ticket_cycle_reopen"
    ADD CONSTRAINT "ticket_cycle_reopen_new_cycle_id_key" UNIQUE ("new_cycle_id");

ALTER TABLE ONLY "pilot_ticket"."ticket_cycle_reopen"
    ADD CONSTRAINT "ticket_cycle_reopen_pkey" PRIMARY KEY ("completed_cycle_id");

ALTER TABLE ONLY "pilot_ticket"."ticket_cycle_reopen"
    ADD CONSTRAINT "ticket_cycle_reopen_reopen_event_id_key" UNIQUE ("reopen_event_id");

ALTER TABLE ONLY "pilot_ticket"."ticket_event"
    ADD CONSTRAINT "ticket_event_ordinal_unique" UNIQUE ("ticket_id", "event_ordinal");

ALTER TABLE ONLY "pilot_ticket"."ticket_event"
    ADD CONSTRAINT "ticket_event_pkey" PRIMARY KEY ("event_id");

ALTER TABLE ONLY "pilot_ticket"."ticket_event"
    ADD CONSTRAINT "ticket_event_ticket_identity" UNIQUE ("ticket_id", "event_id");

ALTER TABLE ONLY "pilot_ticket"."ticket_handling_cycle_event"
    ADD CONSTRAINT "ticket_handling_cycle_event_pkey" PRIMARY KEY ("ticket_event_id");

ALTER TABLE ONLY "pilot_ticket"."ticket_handling_cycle"
    ADD CONSTRAINT "ticket_handling_cycle_first_responsibility_event_id_key" UNIQUE ("first_responsibility_event_id");

ALTER TABLE ONLY "pilot_ticket"."ticket_handling_cycle"
    ADD CONSTRAINT "ticket_handling_cycle_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "pilot_ticket"."ticket_handling_cycle"
    ADD CONSTRAINT "ticket_handling_cycle_staff_completion_event_id_key" UNIQUE ("staff_completion_event_id");

ALTER TABLE ONLY "pilot_ticket"."ticket_handling_cycle"
    ADD CONSTRAINT "ticket_handling_cycle_ticket_id_cycle_no_key" UNIQUE ("ticket_id", "cycle_no");

ALTER TABLE ONLY "pilot_ticket"."ticket_handling_cycle"
    ADD CONSTRAINT "ticket_handling_cycle_ticket_id_id_key" UNIQUE ("ticket_id", "id");

ALTER TABLE ONLY "pilot_ticket"."ticket"
    ADD CONSTRAINT "ticket_number_unique" UNIQUE ("ticket_no");

ALTER TABLE ONLY "pilot_ticket"."ticket"
    ADD CONSTRAINT "ticket_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "pilot_ticket"."ticket_public_progress"
    ADD CONSTRAINT "ticket_public_progress_actor_principal_id_client_command_id_key" UNIQUE ("actor_principal_id", "client_command_id");

ALTER TABLE ONLY "pilot_ticket"."ticket_public_progress"
    ADD CONSTRAINT "ticket_public_progress_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "pilot_ticket"."ticket_public_progress"
    ADD CONSTRAINT "ticket_public_progress_ticket_id_ticket_version_key" UNIQUE ("ticket_id", "ticket_version");

ALTER TABLE ONLY "pilot_ticket"."ticket"
    ADD CONSTRAINT "ticket_reporter_origin" UNIQUE ("id", "source_intake_id");

ALTER TABLE ONLY "pilot_ticket"."ticket"
    ADD CONSTRAINT "ticket_source_intake_id_key" UNIQUE ("source_intake_id");

ALTER TABLE ONLY "pilot_ticket"."ticket_supplement"
    ADD CONSTRAINT "ticket_supplement_channel_message_id_key" UNIQUE ("channel_message_id");

ALTER TABLE ONLY "pilot_ticket"."ticket_supplement"
    ADD CONSTRAINT "ticket_supplement_pkey" PRIMARY KEY ("ticket_id", "channel_message_id");

ALTER TABLE ONLY "pilot_ticket"."workbench_auth_event"
    ADD CONSTRAINT "workbench_auth_event_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "pilot_ticket"."workbench_auth_session"
    ADD CONSTRAINT "workbench_auth_session_pkey" PRIMARY KEY ("session_id");

ALTER TABLE ONLY "pilot_ticket"."workbench_auth_session"
    ADD CONSTRAINT "workbench_auth_session_session_token_hash_key" UNIQUE ("session_token_hash");

ALTER TABLE ONLY "pilot_ticket"."workbench_item_follow"
    ADD CONSTRAINT "workbench_item_follow_pkey" PRIMARY KEY ("principal_id", "source_intake_id");

ALTER TABLE ONLY "pilot_ticket"."workbench_login_intent"
    ADD CONSTRAINT "workbench_login_intent_pkey" PRIMARY KEY ("intent_id");

ALTER TABLE ONLY "pilot_ticket"."workbench_login_intent"
    ADD CONSTRAINT "workbench_login_intent_state_hash_key" UNIQUE ("state_hash");

ALTER TABLE ONLY "pilot_ticket"."workbench_supplement_disposition"
    ADD CONSTRAINT "workbench_supplement_disposition_command_receipt_id_key" UNIQUE ("command_receipt_id");

ALTER TABLE ONLY "pilot_ticket"."workbench_supplement_disposition"
    ADD CONSTRAINT "workbench_supplement_disposition_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "pilot_ticket"."workbench_supplement_reply_binding"
    ADD CONSTRAINT "workbench_supplement_reply_binding_pkey" PRIMARY KEY ("message_id");

ALTER TABLE ONLY "platform"."time_contract"
    ADD CONSTRAINT "time_contract_pkey" PRIMARY KEY ("contract_version");

ALTER TABLE ONLY "reporter_private"."contact"
    ADD CONSTRAINT "contact_pkey" PRIMARY KEY ("source_scope", "person");

ALTER TABLE ONLY "reporter_private"."gender"
    ADD CONSTRAINT "gender_pkey" PRIMARY KEY ("source_scope", "person");

ALTER TABLE ONLY "reporter_private"."identity_candidate"
    ADD CONSTRAINT "identity_candidate_pkey" PRIMARY KEY ("source_scope", "person");

ALTER TABLE ONLY "reporter_private"."identity_candidate"
    ADD CONSTRAINT "identity_candidate_source_scope_owner_hash_key" UNIQUE ("source_scope", "owner_hash");

ALTER TABLE ONLY "reporter_private"."intake_hint"
    ADD CONSTRAINT "intake_hint_pkey" PRIMARY KEY ("intake_id");

ALTER TABLE ONLY "reporter_private"."manual_identity"
    ADD CONSTRAINT "manual_identity_pkey" PRIMARY KEY ("intake_id");

ALTER TABLE ONLY "reporter_search"."prefix"
    ADD CONSTRAINT "prefix_pkey" PRIMARY KEY ("source_scope", "term", "person");

ALTER TABLE ONLY "reporter_search"."publication"
    ADD CONSTRAINT "publication_pkey" PRIMARY KEY ("source_scope");

ALTER TABLE ONLY "reporter_search"."reading"
    ADD CONSTRAINT "reading_pkey" PRIMARY KEY ("source_scope", "person", "alias");

ALTER TABLE ONLY "reporter_sync"."operation"
    ADD CONSTRAINT "operation_pkey" PRIMARY KEY ("run_id");

ALTER TABLE ONLY "reporter_sync"."request"
    ADD CONSTRAINT "request_pkey" PRIMARY KEY ("principal_id", "command_id");

ALTER TABLE ONLY "reporter_sync"."request"
    ADD CONSTRAINT "request_run_id_request_id_key" UNIQUE ("run_id", "request_id");

ALTER TABLE ONLY "workbench"."actor_avatar_cache"
    ADD CONSTRAINT "actor_avatar_cache_pkey" PRIMARY KEY ("principal_id");

ALTER TABLE ONLY "workbench"."source_group_name_change"
    ADD CONSTRAINT "source_group_name_change_group_ref_row_version_key" UNIQUE ("group_ref", "row_version");

ALTER TABLE ONLY "workbench"."source_group_name_change"
    ADD CONSTRAINT "source_group_name_change_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "workbench"."source_group_name"
    ADD CONSTRAINT "source_group_name_pkey" PRIMARY KEY ("ref");

ALTER TABLE ONLY "workbench"."source_group_name_receipt"
    ADD CONSTRAINT "source_group_name_receipt_pkey" PRIMARY KEY ("actor_principal_id", "client_command_id");

ALTER TABLE ONLY "workbench_chat"."topic_start"
    ADD CONSTRAINT "topic_start_actor_id_command_id_key" UNIQUE ("actor_id", "command_id");

ALTER TABLE ONLY "workbench_chat"."topic_start"
    ADD CONSTRAINT "topic_start_pkey" PRIMARY KEY ("item_id");

ALTER TABLE ONLY "workbench_reporter"."manual_report_contact"
    ADD CONSTRAINT "manual_report_contact_pkey" PRIMARY KEY ("intake_id");

ALTER TABLE ONLY "workbench_reporter"."manual_supplement"
    ADD CONSTRAINT "manual_supplement_command" UNIQUE ("owner_hash", "client_command_id");

ALTER TABLE ONLY "workbench_reporter"."manual_supplement"
    ADD CONSTRAINT "manual_supplement_id_ticket_id_ticket_version_key" UNIQUE ("id", "ticket_id", "ticket_version");

ALTER TABLE ONLY "workbench_reporter"."manual_supplement"
    ADD CONSTRAINT "manual_supplement_intake_id_input_revision_key" UNIQUE ("intake_id", "input_revision");

ALTER TABLE ONLY "workbench_reporter"."manual_supplement"
    ADD CONSTRAINT "manual_supplement_pkey" PRIMARY KEY ("id");
