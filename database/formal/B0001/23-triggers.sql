-- B0001 / 23-triggers

CREATE TRIGGER "arch005_sync_ae4982bde689bbe2" BEFORE INSERT OR UPDATE OF "create_time", "provider_create_epoch_ms" ON "channel"."message_inbox" FOR EACH ROW EXECUTE FUNCTION "platform"."sync_local_epoch_pair"('create_time', 'provider_create_epoch_ms');

CREATE TRIGGER "arch005_sync_c252594ba85b68fe" BEFORE INSERT OR UPDATE OF "retention_until", "retention_until_epoch_ms" ON "channel"."message_inbox" FOR EACH ROW EXECUTE FUNCTION "platform"."sync_local_epoch_pair"('retention_until', 'retention_until_epoch_ms');

CREATE TRIGGER "arch005_sync_dc435602bd2f25c9" BEFORE INSERT OR UPDATE OF "received_at", "received_epoch_ms" ON "channel"."message_inbox" FOR EACH ROW EXECUTE FUNCTION "platform"."sync_local_epoch_pair"('received_at', 'received_epoch_ms');

CREATE TRIGGER "arch005_sync_18e0c5a7ccc8c251" BEFORE INSERT OR UPDATE OF "completed_at", "completed_epoch_ms" ON "communication"."delivery_attempt" FOR EACH ROW EXECUTE FUNCTION "platform"."sync_local_epoch_pair"('completed_at', 'completed_epoch_ms');

CREATE TRIGGER "arch005_sync_3342e9805023a1f7" BEFORE INSERT OR UPDATE OF "next_attempt_at", "next_attempt_epoch_ms" ON "communication"."delivery" FOR EACH ROW EXECUTE FUNCTION "platform"."sync_local_epoch_pair"('next_attempt_at', 'next_attempt_epoch_ms');

CREATE TRIGGER "arch005_sync_9d077dce2fac7614" BEFORE INSERT OR UPDATE OF "sent_at", "sent_epoch_ms" ON "communication"."delivery" FOR EACH ROW EXECUTE FUNCTION "platform"."sync_local_epoch_pair"('sent_at', 'sent_epoch_ms');

CREATE TRIGGER "arch005_sync_a74c6e62f7268702" BEFORE INSERT OR UPDATE OF "lease_expires_at", "lease_expires_epoch_ms" ON "communication"."delivery" FOR EACH ROW EXECUTE FUNCTION "platform"."sync_local_epoch_pair"('lease_expires_at', 'lease_expires_epoch_ms');

CREATE TRIGGER "arch005_sync_caec9dff8ba71cf2" BEFORE INSERT OR UPDATE OF "retention_until", "retention_until_epoch_ms" ON "communication"."message" FOR EACH ROW EXECUTE FUNCTION "platform"."sync_local_epoch_pair"('retention_until', 'retention_until_epoch_ms');

CREATE TRIGGER "arch005_sync_cc5409edc9012c3f" BEFORE INSERT OR UPDATE OF "started_at", "started_epoch_ms" ON "communication"."delivery_attempt" FOR EACH ROW EXECUTE FUNCTION "platform"."sync_local_epoch_pair"('started_at', 'started_epoch_ms');

CREATE TRIGGER "arch005_sync_d08be21f9f8ce948" BEFORE INSERT OR UPDATE OF "send_started_at", "send_started_epoch_ms" ON "communication"."delivery" FOR EACH ROW EXECUTE FUNCTION "platform"."sync_local_epoch_pair"('send_started_at', 'send_started_epoch_ms');

CREATE TRIGGER "ticket_round_notification_guard" BEFORE INSERT OR DELETE OR UPDATE ON "communication"."ticket_round_notification_binding" FOR EACH ROW EXECUTE FUNCTION "communication"."guard_ticket_round_notification_binding"();

CREATE TRIGGER "arch005_sync_4dd2bcfa3f07caf6" BEFORE INSERT OR UPDATE OF "expires_at", "expires_epoch_ms" ON "conversation"."realtime_event" FOR EACH ROW EXECUTE FUNCTION "platform"."sync_local_epoch_pair"('expires_at', 'expires_epoch_ms');

CREATE TRIGGER "arch005_sync_53043fe843e79241" BEFORE INSERT OR UPDATE OF "retention_until", "retention_until_epoch_ms" ON "conversation"."item" FOR EACH ROW EXECUTE FUNCTION "platform"."sync_local_epoch_pair"('retention_until', 'retention_until_epoch_ms');

CREATE TRIGGER "arch005_sync_f14ed20491f6cf68" BEFORE INSERT OR UPDATE OF "last_activity_at", "last_activity_epoch_ms" ON "conversation"."session" FOR EACH ROW EXECUTE FUNCTION "platform"."sync_local_epoch_pair"('last_activity_at', 'last_activity_epoch_ms');

CREATE TRIGGER "arch005_sync_5b373d29d84f203f" BEFORE INSERT OR UPDATE OF "retention_until", "retention_until_epoch_ms" ON "intake"."service_intake" FOR EACH ROW EXECUTE FUNCTION "platform"."sync_local_epoch_pair"('retention_until', 'retention_until_epoch_ms');

CREATE CONSTRAINT TRIGGER "service_intake_ticket_pair_check" AFTER INSERT OR UPDATE OF "pilot_ticket_id" ON "intake"."service_intake" DEFERRABLE INITIALLY IMMEDIATE FOR EACH ROW EXECUTE FUNCTION "pilot_ticket"."ensure_intake_ticket_pair"();

CREATE TRIGGER "ticket_reporter_profile_source_immutable" BEFORE UPDATE ON "intake"."ticket_reporter_profile" FOR EACH ROW EXECUTE FUNCTION "intake"."guard_ticket_reporter_profile_source"();

CREATE TRIGGER "web_media_identity_guard" BEFORE INSERT OR UPDATE ON "intake"."web_media_upload" FOR EACH ROW EXECUTE FUNCTION "intake"."guard_web_media_identity"();

CREATE TRIGGER "web_notification_recipient_immutable" BEFORE UPDATE ON "intake"."web_request_binding" FOR EACH ROW EXECUTE FUNCTION "intake"."guard_web_notification_recipient"();

CREATE TRIGGER "arch005_sync_03b0315b5cba0bd6" BEFORE INSERT OR UPDATE OF "occurred_at", "occurred_epoch_ms" ON "notification"."delivery_attempt" FOR EACH ROW EXECUTE FUNCTION "platform"."sync_local_epoch_pair"('occurred_at', 'occurred_epoch_ms');

CREATE TRIGGER "arch005_sync_27ebabcfc8e8588a" BEFORE INSERT OR UPDATE OF "expires_at", "expires_epoch_ms" ON "notification"."card_action_task" FOR EACH ROW EXECUTE FUNCTION "platform"."sync_local_epoch_pair"('expires_at', 'expires_epoch_ms');

CREATE TRIGGER "arch005_sync_7bacdd91a7fddbec" BEFORE INSERT OR UPDATE OF "next_attempt_at", "next_attempt_epoch_ms" ON "notification"."delivery" FOR EACH ROW EXECUTE FUNCTION "platform"."sync_local_epoch_pair"('next_attempt_at', 'next_attempt_epoch_ms');

CREATE TRIGGER "arch005_sync_f13ae2cc4d472967" BEFORE INSERT OR UPDATE OF "lease_expires_at", "lease_expires_epoch_ms" ON "notification"."delivery" FOR EACH ROW EXECUTE FUNCTION "platform"."sync_local_epoch_pair"('lease_expires_at', 'lease_expires_epoch_ms');

CREATE TRIGGER "arch005_sync_f92ec79bf685e54c" BEFORE INSERT OR UPDATE OF "sent_at", "sent_epoch_ms" ON "notification"."delivery" FOR EACH ROW EXECUTE FUNCTION "platform"."sync_local_epoch_pair"('sent_at', 'sent_epoch_ms');

CREATE TRIGGER "arch005_sync_a116239289232a51" BEFORE INSERT OR UPDATE OF "retention_until", "retention_until_epoch_ms" ON "operations"."backup_checkpoint" FOR EACH ROW EXECUTE FUNCTION "platform"."sync_local_epoch_pair"('retention_until', 'retention_until_epoch_ms');

CREATE TRIGGER "operations_audit_event_immutable" BEFORE DELETE OR UPDATE ON "operations"."audit_event" FOR EACH ROW EXECUTE FUNCTION "operations"."prevent_audit_event_mutation"();

CREATE TRIGGER "arch005_sync_5cf0291866581b89" BEFORE INSERT OR UPDATE OF "auto_complete_at", "auto_complete_epoch_ms" ON "pilot_ticket"."ticket" FOR EACH ROW EXECUTE FUNCTION "platform"."sync_local_epoch_pair"('auto_complete_at', 'auto_complete_epoch_ms');

CREATE TRIGGER "arch005_sync_8e05619b042549e2" BEFORE INSERT OR UPDATE OF "terminal_at", "terminal_epoch_ms" ON "pilot_ticket"."ticket" FOR EACH ROW EXECUTE FUNCTION "platform"."sync_local_epoch_pair"('terminal_at', 'terminal_epoch_ms');

CREATE TRIGGER "arch005_sync_ec484f37543f4bcc" BEFORE INSERT OR UPDATE OF "auto_complete_reminder_at", "auto_complete_reminder_epoch_ms" ON "pilot_ticket"."ticket" FOR EACH ROW EXECUTE FUNCTION "platform"."sync_local_epoch_pair"('auto_complete_reminder_at', 'auto_complete_reminder_epoch_ms');

CREATE TRIGGER "completion_commitment_immutable" BEFORE DELETE OR UPDATE ON "pilot_ticket"."staff_completion_notification_commitment" FOR EACH ROW EXECUTE FUNCTION "pilot_ticket"."guard_completion_commitment_immutable"();

CREATE TRIGGER "cycle_reopen_immutable" BEFORE DELETE OR UPDATE ON "pilot_ticket"."ticket_cycle_reopen" FOR EACH ROW EXECUTE FUNCTION "pilot_ticket"."guard_cycle_reopen_immutable"();

CREATE TRIGGER "staff_completion_event_guard" BEFORE UPDATE OF "staff_completion_event_id" ON "pilot_ticket"."ticket_handling_cycle" FOR EACH ROW EXECUTE FUNCTION "pilot_ticket"."guard_staff_completion_event"();

CREATE CONSTRAINT TRIGGER "ticket_intake_pair_check" AFTER INSERT OR UPDATE OF "source_intake_id" ON "pilot_ticket"."ticket" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "pilot_ticket"."ensure_ticket_intake_pair"();
