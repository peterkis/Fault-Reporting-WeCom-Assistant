-- B0001 / 22-relations

ALTER TABLE ONLY "communication"."delivery_attempt"
    ADD CONSTRAINT "communication_delivery_attempt_delivery_fk" FOREIGN KEY ("delivery_id") REFERENCES "communication"."delivery"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "communication"."delivery"
    ADD CONSTRAINT "communication_delivery_outbox_fk" FOREIGN KEY ("outbox_id") REFERENCES "communication"."outbox"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "communication"."message"
    ADD CONSTRAINT "communication_message_reply_item_fk" FOREIGN KEY ("reply_to_conversation_item_id") REFERENCES "conversation"."item"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "communication"."message"
    ADD CONSTRAINT "communication_message_session_fk" FOREIGN KEY ("session_id") REFERENCES "conversation"."session"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "communication"."outbox"
    ADD CONSTRAINT "communication_outbox_message_fk" FOREIGN KEY ("message_id") REFERENCES "communication"."message"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "communication"."incident_notification_binding"
    ADD CONSTRAINT "incident_notification_binding_communication_message_id_fkey" FOREIGN KEY ("communication_message_id") REFERENCES "communication"."message"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "communication"."incident_notification_binding"
    ADD CONSTRAINT "incident_notification_binding_incident_event_id_fkey" FOREIGN KEY ("incident_event_id") REFERENCES "incident"."incident_event"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "communication"."incident_notification_binding"
    ADD CONSTRAINT "incident_notification_binding_incident_id_fkey" FOREIGN KEY ("incident_id") REFERENCES "incident"."incident"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "communication"."incident_notification_binding"
    ADD CONSTRAINT "incident_notification_binding_origin_channel_leg_id_fkey" FOREIGN KEY ("origin_channel_leg_id") REFERENCES "intake"."channel_leg"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "communication"."incident_notification_binding"
    ADD CONSTRAINT "incident_notification_binding_reporter_subscription_id_fkey" FOREIGN KEY ("reporter_subscription_id") REFERENCES "incident"."reporter_subscription"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "communication"."incident_notification_binding"
    ADD CONSTRAINT "p2012_public_progress_direct_leg_fk" FOREIGN KEY ("direct_channel_leg_id") REFERENCES "intake"."channel_leg"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "communication"."ticket_notification_binding"
    ADD CONSTRAINT "ticket_notification_binding_delivery_id_fkey" FOREIGN KEY ("delivery_id") REFERENCES "communication"."delivery"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "communication"."ticket_notification_binding"
    ADD CONSTRAINT "ticket_notification_binding_message_id_fkey" FOREIGN KEY ("message_id") REFERENCES "communication"."message"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "communication"."ticket_notification_binding"
    ADD CONSTRAINT "ticket_notification_binding_outbox_id_fkey" FOREIGN KEY ("outbox_id") REFERENCES "communication"."outbox"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "communication"."ticket_notification_binding"
    ADD CONSTRAINT "ticket_notification_binding_ticket_event_id_fkey" FOREIGN KEY ("ticket_event_id") REFERENCES "pilot_ticket"."ticket_event"("event_id") ON DELETE RESTRICT;

ALTER TABLE ONLY "communication"."ticket_notification_binding"
    ADD CONSTRAINT "ticket_notification_binding_ticket_id_fkey" FOREIGN KEY ("ticket_id") REFERENCES "pilot_ticket"."ticket"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "communication"."ticket_round_notification_binding"
    ADD CONSTRAINT "ticket_round_notification_binding_notification_binding_id_fkey" FOREIGN KEY ("notification_binding_id") REFERENCES "communication"."ticket_notification_binding"("id");

ALTER TABLE ONLY "communication"."ticket_round_notification_binding"
    ADD CONSTRAINT "ticket_round_notification_binding_ticket_id_cycle_id_fkey" FOREIGN KEY ("ticket_id", "cycle_id") REFERENCES "pilot_ticket"."ticket_handling_cycle"("ticket_id", "id");

ALTER TABLE ONLY "conversation"."assignment"
    ADD CONSTRAINT "conversation_assignment_by_principal_fk" FOREIGN KEY ("assigned_by_principal_id") REFERENCES "pilot_ticket"."pilot_principal"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "conversation"."assignment"
    ADD CONSTRAINT "conversation_assignment_principal_fk" FOREIGN KEY ("assigned_principal_id") REFERENCES "pilot_ticket"."pilot_principal"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "conversation"."assignment"
    ADD CONSTRAINT "conversation_assignment_session_fk" FOREIGN KEY ("session_id") REFERENCES "conversation"."session"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "conversation"."control_event"
    ADD CONSTRAINT "conversation_control_event_actor_fk" FOREIGN KEY ("actor_principal_id") REFERENCES "pilot_ticket"."pilot_principal"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "conversation"."control_event"
    ADD CONSTRAINT "conversation_control_event_handoff_fk" FOREIGN KEY ("handoff_id") REFERENCES "conversation"."handoff"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "conversation"."control_event"
    ADD CONSTRAINT "conversation_control_event_session_fk" FOREIGN KEY ("session_id") REFERENCES "conversation"."session"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "conversation"."control_event"
    ADD CONSTRAINT "conversation_control_event_target_fk" FOREIGN KEY ("target_principal_id") REFERENCES "pilot_ticket"."pilot_principal"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "conversation"."handoff"
    ADD CONSTRAINT "conversation_handoff_assigned_principal_fk" FOREIGN KEY ("assigned_principal_id") REFERENCES "pilot_ticket"."pilot_principal"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "conversation"."handoff"
    ADD CONSTRAINT "conversation_handoff_requested_principal_fk" FOREIGN KEY ("requested_by_principal_id") REFERENCES "pilot_ticket"."pilot_principal"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "conversation"."handoff"
    ADD CONSTRAINT "conversation_handoff_session_fk" FOREIGN KEY ("session_id") REFERENCES "conversation"."session"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "conversation"."item"
    ADD CONSTRAINT "conversation_item_session_fk" FOREIGN KEY ("session_id") REFERENCES "conversation"."session"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "conversation"."item_source_binding"
    ADD CONSTRAINT "conversation_item_source_binding_item_session_fk" FOREIGN KEY ("item_id", "session_id") REFERENCES "conversation"."item"("id", "session_id") ON DELETE CASCADE;

ALTER TABLE ONLY "conversation"."item_source_binding"
    ADD CONSTRAINT "conversation_item_source_binding_session_fk" FOREIGN KEY ("session_id") REFERENCES "conversation"."session"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "conversation"."read_cursor"
    ADD CONSTRAINT "conversation_read_cursor_principal_fk" FOREIGN KEY ("principal_id") REFERENCES "pilot_ticket"."pilot_principal"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "conversation"."read_cursor"
    ADD CONSTRAINT "conversation_read_cursor_session_fk" FOREIGN KEY ("session_id") REFERENCES "conversation"."session"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "conversation"."session"
    ADD CONSTRAINT "conversation_session_service_intake_fk" FOREIGN KEY ("service_intake_id") REFERENCES "intake"."service_intake"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "conversation"."session"
    ADD CONSTRAINT "conversation_session_thread_fk" FOREIGN KEY ("thread_id") REFERENCES "conversation"."thread"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "directory"."membership_current"
    ADD CONSTRAINT "membership_current_source_scope_provider_department_id_fkey" FOREIGN KEY ("source_scope", "provider_department_id") REFERENCES "directory"."department_current"("source_scope", "provider_department_id") ON DELETE CASCADE;

ALTER TABLE ONLY "directory"."membership_current"
    ADD CONSTRAINT "membership_current_source_scope_provider_user_id_fkey" FOREIGN KEY ("source_scope", "provider_user_id") REFERENCES "directory"."member_current"("source_scope", "provider_user_id") ON DELETE CASCADE;

ALTER TABLE ONLY "incident"."candidate_review"
    ADD CONSTRAINT "candidate_review_confirmed_incident_id_fkey" FOREIGN KEY ("confirmed_incident_id") REFERENCES "incident"."incident"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "incident"."candidate_review"
    ADD CONSTRAINT "candidate_review_opened_by_principal_id_fkey" FOREIGN KEY ("opened_by_principal_id") REFERENCES "pilot_ticket"."pilot_principal"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "incident"."candidate_review"
    ADD CONSTRAINT "candidate_review_source_decision_id_fkey" FOREIGN KEY ("source_decision_id") REFERENCES "intake"."deterministic_decision"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "incident"."candidate_review"
    ADD CONSTRAINT "candidate_review_source_manual_review_id_fkey" FOREIGN KEY ("source_manual_review_id") REFERENCES "intake"."manual_review_item"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "incident"."command_receipt"
    ADD CONSTRAINT "command_receipt_actor_principal_id_fkey" FOREIGN KEY ("actor_principal_id") REFERENCES "pilot_ticket"."pilot_principal"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "incident"."command_receipt"
    ADD CONSTRAINT "command_receipt_candidate_review_id_fkey" FOREIGN KEY ("candidate_review_id") REFERENCES "incident"."candidate_review"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "incident"."command_receipt"
    ADD CONSTRAINT "command_receipt_delivery_id_fkey" FOREIGN KEY ("delivery_id") REFERENCES "communication"."delivery"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "incident"."command_receipt"
    ADD CONSTRAINT "command_receipt_incident_id_fkey" FOREIGN KEY ("incident_id") REFERENCES "incident"."incident"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "incident"."command_receipt"
    ADD CONSTRAINT "command_receipt_incident_report_id_fkey" FOREIGN KEY ("incident_report_id") REFERENCES "incident"."incident_report"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "incident"."incident_event"
    ADD CONSTRAINT "incident_event_actor_principal_id_fkey" FOREIGN KEY ("actor_principal_id") REFERENCES "pilot_ticket"."pilot_principal"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "incident"."incident_event"
    ADD CONSTRAINT "incident_event_candidate_review_id_fkey" FOREIGN KEY ("candidate_review_id") REFERENCES "incident"."candidate_review"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "incident"."incident_event"
    ADD CONSTRAINT "incident_event_incident_id_fkey" FOREIGN KEY ("incident_id") REFERENCES "incident"."incident"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "incident"."incident_event"
    ADD CONSTRAINT "incident_event_source_command_id_fkey" FOREIGN KEY ("source_command_id") REFERENCES "incident"."command_receipt"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "incident"."incident"
    ADD CONSTRAINT "incident_owner_principal_id_fkey" FOREIGN KEY ("owner_principal_id") REFERENCES "pilot_ticket"."pilot_principal"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "incident"."incident"
    ADD CONSTRAINT "incident_owner_team_id_fkey" FOREIGN KEY ("owner_team_id") REFERENCES "pilot_ticket"."resolver_team"("team_id") ON DELETE RESTRICT;

ALTER TABLE ONLY "incident"."incident"
    ADD CONSTRAINT "incident_primary_ticket_id_fkey" FOREIGN KEY ("primary_ticket_id") REFERENCES "pilot_ticket"."ticket"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "incident"."incident_report"
    ADD CONSTRAINT "incident_report_candidate_review_id_fkey" FOREIGN KEY ("candidate_review_id") REFERENCES "incident"."candidate_review"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "incident"."incident_report"
    ADD CONSTRAINT "incident_report_direct_channel_leg_id_fkey" FOREIGN KEY ("direct_channel_leg_id") REFERENCES "intake"."channel_leg"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "incident"."incident_report"
    ADD CONSTRAINT "incident_report_incident_id_fkey" FOREIGN KEY ("incident_id") REFERENCES "incident"."incident"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "incident"."incident_report"
    ADD CONSTRAINT "incident_report_journey_id_fkey" FOREIGN KEY ("journey_id") REFERENCES "intake"."contact_journey"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "incident"."incident_report"
    ADD CONSTRAINT "incident_report_linked_by_principal_id_fkey" FOREIGN KEY ("linked_by_principal_id") REFERENCES "pilot_ticket"."pilot_principal"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "incident"."incident_report"
    ADD CONSTRAINT "incident_report_origin_channel_leg_id_fkey" FOREIGN KEY ("origin_channel_leg_id") REFERENCES "intake"."channel_leg"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "incident"."incident_report"
    ADD CONSTRAINT "incident_report_recovered_by_principal_id_fkey" FOREIGN KEY ("recovered_by_principal_id") REFERENCES "pilot_ticket"."pilot_principal"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "incident"."incident_report"
    ADD CONSTRAINT "incident_report_service_intake_id_fkey" FOREIGN KEY ("service_intake_id") REFERENCES "intake"."service_intake"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "incident"."incident_report"
    ADD CONSTRAINT "incident_report_source_decision_id_fkey" FOREIGN KEY ("source_decision_id") REFERENCES "intake"."deterministic_decision"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "incident"."incident_report"
    ADD CONSTRAINT "incident_report_ticket_id_fkey" FOREIGN KEY ("ticket_id") REFERENCES "pilot_ticket"."ticket"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "incident"."incident_report"
    ADD CONSTRAINT "incident_report_unlinked_by_principal_id_fkey" FOREIGN KEY ("unlinked_by_principal_id") REFERENCES "pilot_ticket"."pilot_principal"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "incident"."command_receipt"
    ADD CONSTRAINT "p2012_command_event_fk" FOREIGN KEY ("result_event_id") REFERENCES "incident"."incident_event"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "incident"."reporter_subscription"
    ADD CONSTRAINT "reporter_subscription_direct_channel_leg_id_fkey" FOREIGN KEY ("direct_channel_leg_id") REFERENCES "intake"."channel_leg"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "incident"."reporter_subscription"
    ADD CONSTRAINT "reporter_subscription_incident_id_fkey" FOREIGN KEY ("incident_id") REFERENCES "incident"."incident"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "incident"."reporter_subscription"
    ADD CONSTRAINT "reporter_subscription_representative_report_id_fkey" FOREIGN KEY ("representative_report_id") REFERENCES "incident"."incident_report"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "intake"."channel_leg"
    ADD CONSTRAINT "channel_leg_conversation_session_id_fkey" FOREIGN KEY ("conversation_session_id") REFERENCES "conversation"."session"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "intake"."channel_leg"
    ADD CONSTRAINT "channel_leg_conversation_thread_id_fkey" FOREIGN KEY ("conversation_thread_id") REFERENCES "conversation"."thread"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "intake"."channel_leg"
    ADD CONSTRAINT "channel_leg_journey_id_fkey" FOREIGN KEY ("journey_id") REFERENCES "intake"."contact_journey"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "intake"."channel_leg"
    ADD CONSTRAINT "channel_leg_origin_channel_message_id_fkey" FOREIGN KEY ("origin_channel_message_id") REFERENCES "channel"."message_inbox"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "intake"."channel_leg"
    ADD CONSTRAINT "channel_leg_source_intake_id_fkey" FOREIGN KEY ("source_intake_id") REFERENCES "intake"."service_intake"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "intake"."channel_leg"
    ADD CONSTRAINT "channel_leg_web_submission_fk" FOREIGN KEY ("web_submission_id", "source_intake_id") REFERENCES "intake"."web_submission"("id", "intake_id") ON DELETE RESTRICT;

ALTER TABLE ONLY "intake"."contact_journey"
    ADD CONSTRAINT "contact_journey_current_session_id_fkey" FOREIGN KEY ("current_session_id") REFERENCES "conversation"."session"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "intake"."contact_journey"
    ADD CONSTRAINT "contact_journey_linked_ticket_id_fkey" FOREIGN KEY ("linked_ticket_id") REFERENCES "pilot_ticket"."ticket"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "intake"."contact_journey"
    ADD CONSTRAINT "contact_journey_origin_intake_id_fkey" FOREIGN KEY ("origin_intake_id") REFERENCES "intake"."service_intake"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "intake"."contact_journey"
    ADD CONSTRAINT "contact_journey_origin_session_id_fkey" FOREIGN KEY ("origin_session_id") REFERENCES "conversation"."session"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "intake"."continuation_ref"
    ADD CONSTRAINT "continuation_ref_journey_id_fkey" FOREIGN KEY ("journey_id") REFERENCES "intake"."contact_journey"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "intake"."continuation_ref"
    ADD CONSTRAINT "continuation_ref_origin_leg_id_fkey" FOREIGN KEY ("origin_leg_id") REFERENCES "intake"."channel_leg"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "intake"."continuation_ref"
    ADD CONSTRAINT "continuation_ref_target_leg_id_fkey" FOREIGN KEY ("target_leg_id") REFERENCES "intake"."channel_leg"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "intake"."deterministic_decision"
    ADD CONSTRAINT "deterministic_decision_channel_leg_id_fkey" FOREIGN KEY ("channel_leg_id") REFERENCES "intake"."channel_leg"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "intake"."deterministic_decision"
    ADD CONSTRAINT "deterministic_decision_conversation_session_id_fkey" FOREIGN KEY ("conversation_session_id") REFERENCES "conversation"."session"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "intake"."deterministic_decision"
    ADD CONSTRAINT "deterministic_decision_journey_id_fkey" FOREIGN KEY ("journey_id") REFERENCES "intake"."contact_journey"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "intake"."deterministic_decision"
    ADD CONSTRAINT "deterministic_decision_linked_ticket_id_fkey" FOREIGN KEY ("linked_ticket_id") REFERENCES "pilot_ticket"."ticket"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "intake"."deterministic_decision"
    ADD CONSTRAINT "deterministic_decision_service_intake_id_fkey" FOREIGN KEY ("service_intake_id") REFERENCES "intake"."service_intake"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "intake"."deterministic_decision"
    ADD CONSTRAINT "deterministic_decision_web_leg_fk" FOREIGN KEY ("channel_leg_id", "service_intake_id", "primary_web_submission_id") REFERENCES "intake"."channel_leg"("id", "source_intake_id", "web_submission_id") ON DELETE RESTRICT;

ALTER TABLE ONLY "intake"."deterministic_decision"
    ADD CONSTRAINT "deterministic_decision_web_submission_fk" FOREIGN KEY ("primary_web_submission_id") REFERENCES "intake"."web_submission"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "intake"."web_media_upload"
    ADD CONSTRAINT "manual_media_submission_fk" FOREIGN KEY ("manual_supplement_id", "manual_ticket_id", "manual_ticket_version") REFERENCES "workbench_reporter"."manual_supplement"("id", "ticket_id", "ticket_version") ON DELETE RESTRICT;

ALTER TABLE ONLY "intake"."web_media_upload"
    ADD CONSTRAINT "manual_media_ticket_fk" FOREIGN KEY ("manual_ticket_id") REFERENCES "pilot_ticket"."ticket"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "intake"."manual_review_item"
    ADD CONSTRAINT "manual_review_item_decision_id_fkey" FOREIGN KEY ("decision_id") REFERENCES "intake"."deterministic_decision"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "intake"."manual_review_item"
    ADD CONSTRAINT "manual_review_item_journey_id_fkey" FOREIGN KEY ("journey_id") REFERENCES "intake"."contact_journey"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "intake"."manual_review_item"
    ADD CONSTRAINT "manual_review_item_linked_ticket_id_fkey" FOREIGN KEY ("linked_ticket_id") REFERENCES "pilot_ticket"."ticket"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "intake"."manual_review_item"
    ADD CONSTRAINT "manual_review_item_resolution_decision_id_fkey" FOREIGN KEY ("resolution_decision_id") REFERENCES "intake"."deterministic_decision"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "intake"."manual_review_item"
    ADD CONSTRAINT "manual_review_item_resolved_by_principal_id_fkey" FOREIGN KEY ("resolved_by_principal_id") REFERENCES "pilot_ticket"."pilot_principal"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "intake"."manual_review_item"
    ADD CONSTRAINT "manual_review_item_service_intake_id_fkey" FOREIGN KEY ("service_intake_id") REFERENCES "intake"."service_intake"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "intake"."safe_action_suggestion"
    ADD CONSTRAINT "safe_action_suggestion_decision_id_fkey" FOREIGN KEY ("decision_id") REFERENCES "intake"."deterministic_decision"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "intake"."service_intake_event"
    ADD CONSTRAINT "service_intake_event_intake_id_fkey" FOREIGN KEY ("intake_id") REFERENCES "intake"."service_intake"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "intake"."service_intake"
    ADD CONSTRAINT "service_intake_manual_actor_principal_id_fkey" FOREIGN KEY ("manual_actor_principal_id") REFERENCES "pilot_ticket"."pilot_principal"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "intake"."service_intake"
    ADD CONSTRAINT "service_intake_manual_command_receipt_id_fkey" FOREIGN KEY ("manual_command_receipt_id") REFERENCES "pilot_ticket"."ticket_command_receipt"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "intake"."service_intake_message"
    ADD CONSTRAINT "service_intake_message_channel_message_id_fkey" FOREIGN KEY ("channel_message_id") REFERENCES "channel"."message_inbox"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "intake"."service_intake_message"
    ADD CONSTRAINT "service_intake_message_intake_id_fkey" FOREIGN KEY ("intake_id") REFERENCES "intake"."service_intake"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "intake"."service_intake"
    ADD CONSTRAINT "service_intake_pilot_ticket_fk" FOREIGN KEY ("pilot_ticket_id") REFERENCES "pilot_ticket"."ticket"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "intake"."service_intake"
    ADD CONSTRAINT "service_intake_primary_message_id_fkey" FOREIGN KEY ("primary_message_id") REFERENCES "channel"."message_inbox"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "intake"."service_intake"
    ADD CONSTRAINT "service_intake_primary_web_submission_fk" FOREIGN KEY ("primary_web_submission_id", "id") REFERENCES "intake"."web_submission"("id", "intake_id") DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE ONLY "intake"."ticket_reporter_profile"
    ADD CONSTRAINT "ticket_reporter_profile_origin" FOREIGN KEY ("ticket_id", "source_intake_id") REFERENCES "pilot_ticket"."ticket"("id", "source_intake_id") ON DELETE RESTRICT;

ALTER TABLE ONLY "intake"."ticket_reporter_profile"
    ADD CONSTRAINT "ticket_reporter_profile_source_intake_id_fkey" FOREIGN KEY ("source_intake_id") REFERENCES "intake"."service_intake"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "intake"."ticket_reporter_profile"
    ADD CONSTRAINT "ticket_reporter_profile_ticket_id_fkey" FOREIGN KEY ("ticket_id") REFERENCES "pilot_ticket"."ticket"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "intake"."web_command_receipt"
    ADD CONSTRAINT "web_command_receipt_result_intake_fk" FOREIGN KEY ("result_intake_id") REFERENCES "intake"."service_intake"("id") DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE ONLY "intake"."web_media_upload"
    ADD CONSTRAINT "web_media_submission_intake_fk" FOREIGN KEY ("submission_id", "intake_id") REFERENCES "intake"."web_submission"("id", "intake_id") ON DELETE RESTRICT;

ALTER TABLE ONLY "intake"."web_media_upload"
    ADD CONSTRAINT "web_media_upload_intake_id_fkey" FOREIGN KEY ("intake_id") REFERENCES "intake"."web_request_binding"("intake_id") ON DELETE RESTRICT;

ALTER TABLE ONLY "intake"."web_media_upload"
    ADD CONSTRAINT "web_media_upload_request_ref_fkey" FOREIGN KEY ("request_ref") REFERENCES "intake"."web_request_binding"("request_ref") ON DELETE RESTRICT;

ALTER TABLE ONLY "intake"."web_report_evaluation"
    ADD CONSTRAINT "web_report_evaluation_completed_cycle_id_fkey" FOREIGN KEY ("completed_cycle_id") REFERENCES "pilot_ticket"."ticket_handling_cycle"("id");

ALTER TABLE ONLY "intake"."web_report_evaluation"
    ADD CONSTRAINT "web_report_evaluation_completion_event_id_fkey" FOREIGN KEY ("completion_event_id") REFERENCES "pilot_ticket"."ticket_event"("event_id");

ALTER TABLE ONLY "intake"."web_report_evaluation"
    ADD CONSTRAINT "web_report_evaluation_source_intake_id_fkey" FOREIGN KEY ("source_intake_id") REFERENCES "intake"."service_intake"("id");

ALTER TABLE ONLY "intake"."web_report_evaluation"
    ADD CONSTRAINT "web_report_evaluation_ticket_id_fkey" FOREIGN KEY ("ticket_id") REFERENCES "pilot_ticket"."ticket"("id");

ALTER TABLE ONLY "intake"."web_report_urge"
    ADD CONSTRAINT "web_report_urge_cycle_id_fkey" FOREIGN KEY ("cycle_id") REFERENCES "pilot_ticket"."ticket_handling_cycle"("id");

ALTER TABLE ONLY "intake"."web_report_urge"
    ADD CONSTRAINT "web_report_urge_source_intake_id_fkey" FOREIGN KEY ("source_intake_id") REFERENCES "intake"."service_intake"("id");

ALTER TABLE ONLY "intake"."web_report_urge"
    ADD CONSTRAINT "web_report_urge_ticket_id_fkey" FOREIGN KEY ("ticket_id") REFERENCES "pilot_ticket"."ticket"("id");

ALTER TABLE ONLY "intake"."web_request_binding"
    ADD CONSTRAINT "web_request_binding_intake_id_fkey" FOREIGN KEY ("intake_id") REFERENCES "intake"."service_intake"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "intake"."web_submission"
    ADD CONSTRAINT "web_submission_command_receipt_id_fkey" FOREIGN KEY ("command_receipt_id") REFERENCES "intake"."web_command_receipt"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "intake"."web_submission"
    ADD CONSTRAINT "web_submission_intake_id_fkey" FOREIGN KEY ("intake_id") REFERENCES "intake"."service_intake"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "intake"."web_submission"
    ADD CONSTRAINT "web_submission_intake_reporter_fk" FOREIGN KEY ("intake_id", "canonical_reporter_binding") REFERENCES "intake"."web_request_binding"("intake_id", "canonical_reporter_binding") ON DELETE RESTRICT;

ALTER TABLE ONLY "notification"."card_action_receipt"
    ADD CONSTRAINT "card_action_receipt_task_id_fkey" FOREIGN KEY ("task_id") REFERENCES "notification"."card_action_task"("task_id") ON DELETE CASCADE;

ALTER TABLE ONLY "notification"."card_action_task"
    ADD CONSTRAINT "card_action_task_ticket_event_id_fkey" FOREIGN KEY ("ticket_event_id") REFERENCES "pilot_ticket"."ticket_event"("event_id") ON DELETE CASCADE;

ALTER TABLE ONLY "notification"."card_action_task"
    ADD CONSTRAINT "card_action_task_ticket_id_fkey" FOREIGN KEY ("ticket_id") REFERENCES "pilot_ticket"."ticket"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "notification"."delivery_attempt"
    ADD CONSTRAINT "delivery_attempt_delivery_id_fkey" FOREIGN KEY ("delivery_id") REFERENCES "notification"."delivery"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "notification"."delivery"
    ADD CONSTRAINT "delivery_outbox_id_fkey" FOREIGN KEY ("outbox_id") REFERENCES "notification"."outbox"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "notification"."outbox"
    ADD CONSTRAINT "outbox_ticket_event_id_fkey" FOREIGN KEY ("ticket_event_id") REFERENCES "pilot_ticket"."ticket_event"("event_id") ON DELETE CASCADE;

ALTER TABLE ONLY "notification"."outbox"
    ADD CONSTRAINT "outbox_ticket_id_fkey" FOREIGN KEY ("ticket_id") REFERENCES "pilot_ticket"."ticket"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "operations"."audit_event"
    ADD CONSTRAINT "audit_event_actor_principal_id_fkey" FOREIGN KEY ("actor_principal_id") REFERENCES "pilot_ticket"."pilot_principal"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "operations"."restore_drill"
    ADD CONSTRAINT "restore_drill_backup_checkpoint_id_fkey" FOREIGN KEY ("backup_checkpoint_id") REFERENCES "operations"."backup_checkpoint"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "pilot_ticket"."closure_record"
    ADD CONSTRAINT "closure_record_aborted_cycle_event_id_fkey" FOREIGN KEY ("aborted_cycle_event_id") REFERENCES "pilot_ticket"."ticket_event"("event_id") ON DELETE CASCADE;

ALTER TABLE ONLY "pilot_ticket"."closure_record"
    ADD CONSTRAINT "closure_record_closure_intake_event_id_fkey" FOREIGN KEY ("closure_intake_event_id") REFERENCES "intake"."service_intake_event"("event_id") ON DELETE CASCADE;

ALTER TABLE ONLY "pilot_ticket"."closure_record"
    ADD CONSTRAINT "closure_record_closure_ticket_event_id_fkey" FOREIGN KEY ("closure_ticket_event_id") REFERENCES "pilot_ticket"."ticket_event"("event_id") ON DELETE CASCADE;

ALTER TABLE ONLY "pilot_ticket"."closure_record"
    ADD CONSTRAINT "closure_record_intake_id_fkey" FOREIGN KEY ("intake_id") REFERENCES "intake"."service_intake"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "pilot_ticket"."closure_record"
    ADD CONSTRAINT "closure_record_ticket_id_fkey" FOREIGN KEY ("ticket_id") REFERENCES "pilot_ticket"."ticket"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "pilot_ticket"."closure_supplement_termination"
    ADD CONSTRAINT "closure_supplement_termination_closure_id_fkey" FOREIGN KEY ("closure_id") REFERENCES "pilot_ticket"."closure_record"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "pilot_ticket"."closure_supplement_termination"
    ADD CONSTRAINT "closure_supplement_termination_source_intake_id_fkey" FOREIGN KEY ("source_intake_id") REFERENCES "intake"."service_intake"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "pilot_ticket"."closure_supplement_termination"
    ADD CONSTRAINT "closure_supplement_termination_ticket_id_fkey" FOREIGN KEY ("ticket_id") REFERENCES "pilot_ticket"."ticket"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "pilot_ticket"."follow_up_due_signal"
    ADD CONSTRAINT "follow_up_due_signal_revision_fk" FOREIGN KEY ("ticket_id", "schedule_version") REFERENCES "pilot_ticket"."follow_up_schedule_revision"("ticket_id", "schedule_version");

ALTER TABLE ONLY "pilot_ticket"."follow_up_schedule_revision"
    ADD CONSTRAINT "follow_up_schedule_revision_ticket_id_fkey" FOREIGN KEY ("ticket_id") REFERENCES "pilot_ticket"."ticket"("id");

ALTER TABLE ONLY "pilot_ticket"."follow_up_schedule_revision"
    ADD CONSTRAINT "follow_up_schedule_revision_ticket_id_ticket_event_id_fkey" FOREIGN KEY ("ticket_id", "ticket_event_id") REFERENCES "pilot_ticket"."ticket_event"("ticket_id", "event_id");

ALTER TABLE ONLY "pilot_ticket"."follow_up_schedule"
    ADD CONSTRAINT "follow_up_schedule_ticket_id_fkey" FOREIGN KEY ("ticket_id") REFERENCES "pilot_ticket"."ticket"("id");

ALTER TABLE ONLY "pilot_ticket"."follow_up_schedule"
    ADD CONSTRAINT "follow_up_schedule_ticket_id_schedule_version_fkey" FOREIGN KEY ("ticket_id", "schedule_version") REFERENCES "pilot_ticket"."follow_up_schedule_revision"("ticket_id", "schedule_version");

ALTER TABLE ONLY "pilot_ticket"."follow_up_schedule"
    ADD CONSTRAINT "follow_up_schedule_ticket_id_scheduled_event_id_fkey" FOREIGN KEY ("ticket_id", "scheduled_event_id") REFERENCES "pilot_ticket"."ticket_event"("ticket_id", "event_id");

ALTER TABLE ONLY "pilot_ticket"."ticket_handling_cycle"
    ADD CONSTRAINT "handling_cycle_completion_event" FOREIGN KEY ("ticket_id", "id", "staff_completion_event_id") REFERENCES "pilot_ticket"."ticket_handling_cycle_event"("ticket_id", "cycle_id", "ticket_event_id");

ALTER TABLE ONLY "pilot_ticket"."reporter_access_grant"
    ADD CONSTRAINT "p2016_grant_binding" FOREIGN KEY ("public_ref_id", "ticket_id", "reporter_binding_hash") REFERENCES "pilot_ticket"."reporter_public_ref"("id", "ticket_id", "reporter_binding_hash") ON DELETE RESTRICT;

ALTER TABLE ONLY "pilot_ticket"."reporter_access_session"
    ADD CONSTRAINT "p2016_session_binding" FOREIGN KEY ("public_ref_id", "ticket_id", "reporter_binding_hash") REFERENCES "pilot_ticket"."reporter_public_ref"("id", "ticket_id", "reporter_binding_hash") ON DELETE RESTRICT;

ALTER TABLE ONLY "pilot_ticket"."personal_material_read_position"
    ADD CONSTRAINT "personal_material_read_position_principal_id_fkey" FOREIGN KEY ("principal_id") REFERENCES "pilot_ticket"."pilot_principal"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "pilot_ticket"."personal_material_read_position"
    ADD CONSTRAINT "personal_material_read_position_source_intake_id_fkey" FOREIGN KEY ("source_intake_id") REFERENCES "intake"."service_intake"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "pilot_ticket"."pilot_principal_role"
    ADD CONSTRAINT "pilot_principal_role_principal_id_fkey" FOREIGN KEY ("principal_id") REFERENCES "pilot_ticket"."pilot_principal"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "pilot_ticket"."pilot_team_member"
    ADD CONSTRAINT "pilot_team_member_principal_id_fkey" FOREIGN KEY ("principal_id") REFERENCES "pilot_ticket"."pilot_principal"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "pilot_ticket"."pilot_team_member"
    ADD CONSTRAINT "pilot_team_member_team_id_fkey" FOREIGN KEY ("team_id") REFERENCES "pilot_ticket"."resolver_team"("team_id") ON DELETE CASCADE;

ALTER TABLE ONLY "pilot_ticket"."reporter_access_event"
    ADD CONSTRAINT "reporter_access_event_actor_principal_id_fkey" FOREIGN KEY ("actor_principal_id") REFERENCES "pilot_ticket"."pilot_principal"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "pilot_ticket"."reporter_access_event"
    ADD CONSTRAINT "reporter_access_event_grant_id_fkey" FOREIGN KEY ("grant_id") REFERENCES "pilot_ticket"."reporter_access_grant"("grant_id") ON DELETE RESTRICT;

ALTER TABLE ONLY "pilot_ticket"."reporter_access_event"
    ADD CONSTRAINT "reporter_access_event_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "pilot_ticket"."reporter_access_session"("session_id") ON DELETE RESTRICT;

ALTER TABLE ONLY "pilot_ticket"."reporter_access_event"
    ADD CONSTRAINT "reporter_access_event_ticket_id_fkey" FOREIGN KEY ("ticket_id") REFERENCES "pilot_ticket"."ticket"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "pilot_ticket"."reporter_access_grant"
    ADD CONSTRAINT "reporter_access_grant_delivery_id_fkey" FOREIGN KEY ("delivery_id") REFERENCES "communication"."delivery"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "pilot_ticket"."reporter_access_grant"
    ADD CONSTRAINT "reporter_access_grant_message_id_fkey" FOREIGN KEY ("message_id") REFERENCES "communication"."message"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "pilot_ticket"."reporter_access_grant"
    ADD CONSTRAINT "reporter_access_grant_ticket_id_fkey" FOREIGN KEY ("ticket_id") REFERENCES "pilot_ticket"."ticket"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "pilot_ticket"."reporter_access_session"
    ADD CONSTRAINT "reporter_access_session_grant_id_fkey" FOREIGN KEY ("grant_id") REFERENCES "pilot_ticket"."reporter_access_grant"("grant_id") ON DELETE RESTRICT;

ALTER TABLE ONLY "pilot_ticket"."reporter_access_session"
    ADD CONSTRAINT "reporter_access_session_ticket_id_fkey" FOREIGN KEY ("ticket_id") REFERENCES "pilot_ticket"."ticket"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "pilot_ticket"."reporter_public_ref"
    ADD CONSTRAINT "reporter_public_ref_journey_id_fkey" FOREIGN KEY ("journey_id") REFERENCES "intake"."contact_journey"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "pilot_ticket"."reporter_public_ref"
    ADD CONSTRAINT "reporter_public_ref_ticket_id_fkey" FOREIGN KEY ("ticket_id") REFERENCES "pilot_ticket"."ticket"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "pilot_ticket"."staff_completion_notification_commitment"
    ADD CONSTRAINT "staff_completion_notification_ticket_id_cycle_id_ticket_ev_fkey" FOREIGN KEY ("ticket_id", "cycle_id", "ticket_event_id", "source_intake_id") REFERENCES "pilot_ticket"."ticket_handling_cycle"("ticket_id", "id", "staff_completion_event_id", "source_intake_id");

ALTER TABLE ONLY "pilot_ticket"."ticket_command_receipt"
    ADD CONSTRAINT "ticket_command_receipt_actor_principal_id_fkey" FOREIGN KEY ("actor_principal_id") REFERENCES "pilot_ticket"."pilot_principal"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "pilot_ticket"."ticket_command_receipt"
    ADD CONSTRAINT "ticket_command_receipt_closure_intake_id_fkey" FOREIGN KEY ("closure_intake_id") REFERENCES "intake"."service_intake"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "pilot_ticket"."ticket_command_receipt"
    ADD CONSTRAINT "ticket_command_receipt_conversation_session_id_fkey" FOREIGN KEY ("conversation_session_id") REFERENCES "conversation"."session"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "pilot_ticket"."ticket_command_receipt"
    ADD CONSTRAINT "ticket_command_receipt_result_control_event_id_fkey" FOREIGN KEY ("result_control_event_id") REFERENCES "conversation"."control_event"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "pilot_ticket"."ticket_command_receipt"
    ADD CONSTRAINT "ticket_command_receipt_result_ticket_event_id_fkey" FOREIGN KEY ("result_ticket_event_id") REFERENCES "pilot_ticket"."ticket_event"("event_id") ON DELETE RESTRICT;

ALTER TABLE ONLY "pilot_ticket"."ticket_command_receipt"
    ADD CONSTRAINT "ticket_command_receipt_review_id_fkey" FOREIGN KEY ("review_id") REFERENCES "intake"."manual_review_item"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "pilot_ticket"."ticket_command_receipt"
    ADD CONSTRAINT "ticket_command_receipt_source_intake_id_fkey" FOREIGN KEY ("source_intake_id") REFERENCES "intake"."service_intake"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "pilot_ticket"."ticket_command_receipt"
    ADD CONSTRAINT "ticket_command_receipt_ticket_id_fkey" FOREIGN KEY ("ticket_id") REFERENCES "pilot_ticket"."ticket"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "pilot_ticket"."ticket"
    ADD CONSTRAINT "ticket_current_handling_cycle" FOREIGN KEY ("id", "current_handling_cycle_id") REFERENCES "pilot_ticket"."ticket_handling_cycle"("ticket_id", "id");

ALTER TABLE ONLY "pilot_ticket"."ticket_cycle_reopen"
    ADD CONSTRAINT "ticket_cycle_reopen_ticket_id_completed_cycle_id_completio_fkey" FOREIGN KEY ("ticket_id", "completed_cycle_id", "completion_event_id", "source_intake_id") REFERENCES "pilot_ticket"."ticket_handling_cycle"("ticket_id", "id", "staff_completion_event_id", "source_intake_id");

ALTER TABLE ONLY "pilot_ticket"."ticket_cycle_reopen"
    ADD CONSTRAINT "ticket_cycle_reopen_ticket_id_new_cycle_id_reopen_event_id_fkey" FOREIGN KEY ("ticket_id", "new_cycle_id", "reopen_event_id") REFERENCES "pilot_ticket"."ticket_handling_cycle_event"("ticket_id", "cycle_id", "ticket_event_id");

ALTER TABLE ONLY "pilot_ticket"."ticket_cycle_reopen"
    ADD CONSTRAINT "ticket_cycle_reopen_ticket_id_reopen_event_id_fkey" FOREIGN KEY ("ticket_id", "reopen_event_id") REFERENCES "pilot_ticket"."ticket_event"("ticket_id", "event_id");

ALTER TABLE ONLY "pilot_ticket"."ticket_event"
    ADD CONSTRAINT "ticket_event_ticket_id_fkey" FOREIGN KEY ("ticket_id") REFERENCES "pilot_ticket"."ticket"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "pilot_ticket"."ticket_handling_cycle_event"
    ADD CONSTRAINT "ticket_handling_cycle_event_ticket_id_cycle_id_fkey" FOREIGN KEY ("ticket_id", "cycle_id") REFERENCES "pilot_ticket"."ticket_handling_cycle"("ticket_id", "id");

ALTER TABLE ONLY "pilot_ticket"."ticket_handling_cycle_event"
    ADD CONSTRAINT "ticket_handling_cycle_event_ticket_id_ticket_event_id_fkey" FOREIGN KEY ("ticket_id", "ticket_event_id") REFERENCES "pilot_ticket"."ticket_event"("ticket_id", "event_id");

ALTER TABLE ONLY "pilot_ticket"."ticket_handling_cycle"
    ADD CONSTRAINT "ticket_handling_cycle_first_responsibility_principal_id_fkey" FOREIGN KEY ("first_responsibility_principal_id") REFERENCES "pilot_ticket"."pilot_principal"("id");

ALTER TABLE ONLY "pilot_ticket"."ticket_handling_cycle"
    ADD CONSTRAINT "ticket_handling_cycle_first_responsibility_team_id_fkey" FOREIGN KEY ("first_responsibility_team_id") REFERENCES "pilot_ticket"."resolver_team"("team_id");

ALTER TABLE ONLY "pilot_ticket"."ticket_handling_cycle"
    ADD CONSTRAINT "ticket_handling_cycle_source_intake_id_fkey" FOREIGN KEY ("source_intake_id") REFERENCES "intake"."service_intake"("id");

ALTER TABLE ONLY "pilot_ticket"."ticket_handling_cycle"
    ADD CONSTRAINT "ticket_handling_cycle_ticket_id_cycle_start_event_id_fkey" FOREIGN KEY ("ticket_id", "cycle_start_event_id") REFERENCES "pilot_ticket"."ticket_event"("ticket_id", "event_id");

ALTER TABLE ONLY "pilot_ticket"."ticket_handling_cycle"
    ADD CONSTRAINT "ticket_handling_cycle_ticket_id_first_responsibility_event_fkey" FOREIGN KEY ("ticket_id", "first_responsibility_event_id") REFERENCES "pilot_ticket"."ticket_event"("ticket_id", "event_id");

ALTER TABLE ONLY "pilot_ticket"."ticket_handling_cycle"
    ADD CONSTRAINT "ticket_handling_cycle_ticket_id_fkey" FOREIGN KEY ("ticket_id") REFERENCES "pilot_ticket"."ticket"("id");

ALTER TABLE ONLY "pilot_ticket"."ticket_public_progress"
    ADD CONSTRAINT "ticket_public_progress_actor_principal_id_fkey" FOREIGN KEY ("actor_principal_id") REFERENCES "pilot_ticket"."pilot_principal"("id");

ALTER TABLE ONLY "pilot_ticket"."ticket_public_progress"
    ADD CONSTRAINT "ticket_public_progress_ticket_event_id_fkey" FOREIGN KEY ("ticket_event_id") REFERENCES "pilot_ticket"."ticket_event"("event_id");

ALTER TABLE ONLY "pilot_ticket"."ticket_public_progress"
    ADD CONSTRAINT "ticket_public_progress_ticket_id_fkey" FOREIGN KEY ("ticket_id") REFERENCES "pilot_ticket"."ticket"("id");

ALTER TABLE ONLY "pilot_ticket"."ticket"
    ADD CONSTRAINT "ticket_resolver_team_id_fkey" FOREIGN KEY ("resolver_team_id") REFERENCES "pilot_ticket"."resolver_team"("team_id") ON DELETE RESTRICT;

ALTER TABLE ONLY "pilot_ticket"."ticket"
    ADD CONSTRAINT "ticket_source_intake_id_fkey" FOREIGN KEY ("source_intake_id") REFERENCES "intake"."service_intake"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "pilot_ticket"."ticket_supplement"
    ADD CONSTRAINT "ticket_supplement_channel_message_id_fkey" FOREIGN KEY ("channel_message_id") REFERENCES "channel"."message_inbox"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "pilot_ticket"."ticket_supplement"
    ADD CONSTRAINT "ticket_supplement_ticket_id_fkey" FOREIGN KEY ("ticket_id") REFERENCES "pilot_ticket"."ticket"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "pilot_ticket"."workbench_auth_event"
    ADD CONSTRAINT "workbench_auth_event_principal_id_fkey" FOREIGN KEY ("principal_id") REFERENCES "pilot_ticket"."pilot_principal"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "pilot_ticket"."workbench_auth_event"
    ADD CONSTRAINT "workbench_auth_event_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "pilot_ticket"."workbench_auth_session"("session_id") ON DELETE RESTRICT;

ALTER TABLE ONLY "pilot_ticket"."workbench_auth_session"
    ADD CONSTRAINT "workbench_auth_session_principal_id_fkey" FOREIGN KEY ("principal_id") REFERENCES "pilot_ticket"."pilot_principal"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "pilot_ticket"."workbench_item_follow"
    ADD CONSTRAINT "workbench_item_follow_principal_id_fkey" FOREIGN KEY ("principal_id") REFERENCES "pilot_ticket"."pilot_principal"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "pilot_ticket"."workbench_item_follow"
    ADD CONSTRAINT "workbench_item_follow_source_intake_id_fkey" FOREIGN KEY ("source_intake_id") REFERENCES "intake"."service_intake"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "pilot_ticket"."workbench_supplement_disposition"
    ADD CONSTRAINT "workbench_supplement_disposition_actor_principal_id_fkey" FOREIGN KEY ("actor_principal_id") REFERENCES "pilot_ticket"."pilot_principal"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "pilot_ticket"."workbench_supplement_disposition"
    ADD CONSTRAINT "workbench_supplement_disposition_command_receipt_id_fkey" FOREIGN KEY ("command_receipt_id") REFERENCES "pilot_ticket"."ticket_command_receipt"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "pilot_ticket"."workbench_supplement_disposition"
    ADD CONSTRAINT "workbench_supplement_disposition_source_intake_id_fkey" FOREIGN KEY ("source_intake_id") REFERENCES "intake"."service_intake"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "pilot_ticket"."workbench_supplement_disposition"
    ADD CONSTRAINT "workbench_supplement_disposition_ticket_id_fkey" FOREIGN KEY ("ticket_id") REFERENCES "pilot_ticket"."ticket"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "pilot_ticket"."workbench_supplement_reply_binding"
    ADD CONSTRAINT "workbench_supplement_reply_binding_message_id_fkey" FOREIGN KEY ("message_id") REFERENCES "communication"."message"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "pilot_ticket"."workbench_supplement_reply_binding"
    ADD CONSTRAINT "workbench_supplement_reply_binding_source_intake_id_fkey" FOREIGN KEY ("source_intake_id") REFERENCES "intake"."service_intake"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "pilot_ticket"."workbench_supplement_reply_binding"
    ADD CONSTRAINT "workbench_supplement_reply_binding_ticket_id_fkey" FOREIGN KEY ("ticket_id") REFERENCES "pilot_ticket"."ticket"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "reporter_private"."contact"
    ADD CONSTRAINT "contact_source_scope_fkey" FOREIGN KEY ("source_scope") REFERENCES "directory"."current_snapshot"("source_scope") ON DELETE CASCADE;

ALTER TABLE ONLY "reporter_private"."identity_candidate"
    ADD CONSTRAINT "identity_candidate_source_scope_fkey" FOREIGN KEY ("source_scope") REFERENCES "directory"."current_snapshot"("source_scope") ON DELETE CASCADE;

ALTER TABLE ONLY "reporter_private"."intake_hint"
    ADD CONSTRAINT "intake_hint_intake_id_fkey" FOREIGN KEY ("intake_id") REFERENCES "intake"."service_intake"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "reporter_private"."intake_hint"
    ADD CONSTRAINT "intake_hint_source_scope_person_fkey" FOREIGN KEY ("source_scope", "person") REFERENCES "reporter_private"."gender"("source_scope", "person") ON DELETE CASCADE;

ALTER TABLE ONLY "reporter_private"."manual_identity"
    ADD CONSTRAINT "manual_identity_intake_id_fkey" FOREIGN KEY ("intake_id") REFERENCES "workbench_reporter"."manual_report_contact"("intake_id") ON DELETE CASCADE;

ALTER TABLE ONLY "reporter_search"."prefix"
    ADD CONSTRAINT "prefix_source_scope_fkey" FOREIGN KEY ("source_scope") REFERENCES "reporter_search"."publication"("source_scope") ON DELETE CASCADE;

ALTER TABLE ONLY "reporter_search"."publication"
    ADD CONSTRAINT "publication_source_scope_fkey" FOREIGN KEY ("source_scope") REFERENCES "directory"."current_snapshot"("source_scope") ON DELETE CASCADE;

ALTER TABLE ONLY "reporter_search"."reading"
    ADD CONSTRAINT "reading_source_scope_fkey" FOREIGN KEY ("source_scope") REFERENCES "reporter_search"."publication"("source_scope") ON DELETE CASCADE;

ALTER TABLE ONLY "reporter_sync"."request"
    ADD CONSTRAINT "request_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "reporter_sync"."operation"("run_id");

ALTER TABLE ONLY "reporter_sync"."operation"
    ADD CONSTRAINT "same_run_authority" FOREIGN KEY ("run_id", "authority_id") REFERENCES "reporter_sync"."request"("run_id", "request_id");

ALTER TABLE ONLY "workbench"."actor_avatar_cache"
    ADD CONSTRAINT "actor_avatar_cache_principal_id_fkey" FOREIGN KEY ("principal_id") REFERENCES "pilot_ticket"."pilot_principal"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "workbench"."source_group_name_change"
    ADD CONSTRAINT "source_group_name_change_actor_principal_id_fkey" FOREIGN KEY ("actor_principal_id") REFERENCES "pilot_ticket"."pilot_principal"("id");

ALTER TABLE ONLY "workbench"."source_group_name_change"
    ADD CONSTRAINT "source_group_name_change_group_ref_fkey" FOREIGN KEY ("group_ref") REFERENCES "workbench"."source_group_name"("ref");

ALTER TABLE ONLY "workbench"."source_group_name_receipt"
    ADD CONSTRAINT "source_group_name_receipt_actor_principal_id_fkey" FOREIGN KEY ("actor_principal_id") REFERENCES "pilot_ticket"."pilot_principal"("id");

ALTER TABLE ONLY "workbench"."source_group_name"
    ADD CONSTRAINT "source_group_name_updated_by_fkey" FOREIGN KEY ("updated_by") REFERENCES "pilot_ticket"."pilot_principal"("id");

ALTER TABLE ONLY "workbench_chat"."topic_start"
    ADD CONSTRAINT "topic_start_item_id_session_id_fkey" FOREIGN KEY ("item_id", "session_id") REFERENCES "conversation"."item"("id", "session_id") ON DELETE CASCADE;

ALTER TABLE ONLY "workbench_reporter"."manual_report_contact"
    ADD CONSTRAINT "manual_report_contact_actor_principal_id_fkey" FOREIGN KEY ("actor_principal_id") REFERENCES "pilot_ticket"."pilot_principal"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "workbench_reporter"."manual_report_contact"
    ADD CONSTRAINT "manual_report_contact_intake_id_fkey" FOREIGN KEY ("intake_id") REFERENCES "intake"."service_intake"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "workbench_reporter"."manual_supplement"
    ADD CONSTRAINT "manual_supplement_intake_id_fkey" FOREIGN KEY ("intake_id") REFERENCES "intake"."service_intake"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "workbench_reporter"."manual_supplement"
    ADD CONSTRAINT "manual_supplement_journey_id_fkey" FOREIGN KEY ("journey_id") REFERENCES "intake"."contact_journey"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "workbench_reporter"."manual_supplement"
    ADD CONSTRAINT "manual_supplement_ticket_id_fkey" FOREIGN KEY ("ticket_id") REFERENCES "pilot_ticket"."ticket"("id") ON DELETE RESTRICT;
