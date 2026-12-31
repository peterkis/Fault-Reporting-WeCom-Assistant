-- B0001 / 13-tickets

CREATE TABLE "pilot_ticket"."closure_record" (
    "id" "uuid" DEFAULT "uuidv7"() NOT NULL,
    "subject_type" "text" NOT NULL,
    "ticket_id" "uuid",
    "intake_id" "uuid",
    "reason_code" "text" NOT NULL,
    "secondary_reason_code" "text",
    "note" "text",
    "duplicate_of_ref" "text",
    "notify_reporter" boolean NOT NULL,
    "before_status" "text" NOT NULL,
    "before_assignee_id" "uuid",
    "before_team_id" "text",
    "before_version" integer NOT NULL,
    "before_cycle_id" "uuid",
    "before_snapshot" "jsonb" NOT NULL,
    "ended_by" "text",
    "source" "text" NOT NULL,
    "ended_at" timestamp(0) without time zone DEFAULT "date_trunc"('second'::"text", ("clock_timestamp"() AT TIME ZONE 'Asia/Shanghai'::"text")) CONSTRAINT "closure_record_closed_at_not_null" NOT NULL,
    "closure_ticket_event_id" "uuid",
    "closure_intake_event_id" "uuid",
    "aborted_cycle_event_id" "uuid",
    "notification_message_id" "uuid",
    "notification_processed_at" timestamp(0) without time zone,
    "restored_at" timestamp(0) without time zone,
    "restored_by" "uuid",
    "restoration_event_id" "uuid",
    "restoration_notification_message_id" "uuid",
    "restoration_notification_processed_at" timestamp(0) without time zone,
    "restore_source" "text" GENERATED ALWAYS AS (
CASE
    WHEN ("restored_at" IS NULL) THEN NULL::"text"
    WHEN ("restored_by" IS NULL) THEN 'SYSTEM'::"text"
    ELSE 'MANUAL'::"text"
END) STORED,
    CONSTRAINT "closure_notify_matrix" CHECK ((("reason_code" = 'OTHER'::"text") OR ("notify_reporter" = ("reason_code" <> 'FALSE_REPORT_OR_TEST'::"text")))),
    CONSTRAINT "closure_reason_details" CHECK (((("reason_code" = 'NOT_IT_SCOPE'::"text") = ("secondary_reason_code" IS NOT NULL)) AND (("reason_code" <> 'OTHER'::"text") OR ("note" IS NOT NULL)) AND (("duplicate_of_ref" IS NULL) OR ("reason_code" = 'DUPLICATE'::"text")))),
    CONSTRAINT "closure_record_before_snapshot_check" CHECK (("jsonb_typeof"("before_snapshot") = 'object'::"text")),
    CONSTRAINT "closure_record_before_version_check" CHECK (("before_version" >= 1)),
    CONSTRAINT "closure_record_duplicate_of_ref_check" CHECK ((("duplicate_of_ref" IS NULL) OR (("char_length"("duplicate_of_ref") >= 1) AND ("char_length"("duplicate_of_ref") <= 128)))),
    CONSTRAINT "closure_record_note_check" CHECK ((("note" IS NULL) OR ((("char_length"("note") >= 1) AND ("char_length"("note") <= 2000)) AND ("note" ~ '[^[:space:]]'::"text")))),
    CONSTRAINT "closure_record_reason_code_check" CHECK (("reason_code" = ANY (ARRAY['FALSE_REPORT_OR_TEST'::"text", 'DUPLICATE'::"text", 'NOT_IT_SCOPE'::"text", 'REPORTER_WITHDREW'::"text", 'REPORTER_UNREACHABLE'::"text", 'OTHER'::"text"]))),
    CONSTRAINT "closure_record_secondary_reason_code_check" CHECK (("secondary_reason_code" = ANY (ARRAY['HUMAN_CONFIRMED'::"text", 'INFORMATION_INSUFFICIENT'::"text", 'BUSINESS_CONSULTATION_CONFIRMED'::"text", 'ACKNOWLEDGED'::"text", 'OUT_OF_SCOPE_CONFIRMED'::"text", 'SERVICE_REQUEST_CONFIRMED'::"text", 'INCIDENT_REVIEW_PENDING'::"text", 'STALE_REVIEW_CANCELLED'::"text"]))),
    CONSTRAINT "closure_record_source_check" CHECK (("source" = ANY (ARRAY['MANUAL'::"text", 'SYSTEM'::"text"]))),
    CONSTRAINT "closure_record_subject_type_check" CHECK (("subject_type" = ANY (ARRAY['TICKET'::"text", 'INTAKE'::"text"]))),
    CONSTRAINT "closure_restore_actor" CHECK (((("restored_at" IS NULL) AND ("restored_by" IS NULL) AND ("restoration_event_id" IS NULL)) OR (("restored_at" IS NOT NULL) AND ("restoration_event_id" IS NOT NULL) AND ("restored_at" >= "ended_at") AND (("restored_by" IS NOT NULL) OR (("source" = 'SYSTEM'::"text") AND ("subject_type" = 'INTAKE'::"text") AND ("reason_code" = 'NOT_IT_SCOPE'::"text") AND ("secondary_reason_code" = 'OUT_OF_SCOPE_CONFIRMED'::"text")))))),
    CONSTRAINT "closure_source_actor" CHECK (((("source" = 'SYSTEM'::"text") AND ("ended_by" IS NULL)) OR (("source" = 'MANUAL'::"text") AND ("ended_by" IS NOT NULL)))),
    CONSTRAINT "closure_subject" CHECK (((("subject_type" = 'TICKET'::"text") AND ("ticket_id" IS NOT NULL) AND ("intake_id" IS NULL) AND ("closure_ticket_event_id" IS NOT NULL) AND ("closure_intake_event_id" IS NULL)) OR (("subject_type" = 'INTAKE'::"text") AND ("intake_id" IS NOT NULL) AND ("ticket_id" IS NULL) AND ("closure_intake_event_id" IS NOT NULL) AND ("closure_ticket_event_id" IS NULL))))
);

CREATE TABLE "pilot_ticket"."closure_supplement_termination" (
    "closure_id" "uuid" NOT NULL,
    "ticket_id" "uuid" NOT NULL,
    "source_intake_id" "uuid" NOT NULL,
    "source_ref" "text" NOT NULL,
    "revision" bigint NOT NULL,
    CONSTRAINT "closure_supplement_termination_revision_check" CHECK (("revision" >= 1))
);

CREATE TABLE "pilot_ticket"."follow_up_due_signal" (
    "ticket_id" "uuid" NOT NULL,
    "schedule_version" bigint NOT NULL,
    "published_at" timestamp(0) without time zone NOT NULL,
    CONSTRAINT "follow_up_due_signal_positive_version" CHECK (("schedule_version" >= 1))
);

CREATE TABLE "pilot_ticket"."follow_up_schedule" (
    "ticket_id" "uuid" NOT NULL,
    "schedule_version" bigint NOT NULL,
    "due_at" timestamp(0) without time zone,
    "due_epoch_ms" bigint,
    "scheduled_event_id" "uuid",
    CONSTRAINT "follow_up_current_time_pair" CHECK (((("due_at" IS NULL) AND ("due_epoch_ms" IS NULL) AND ("scheduled_event_id" IS NULL)) OR (("due_at" IS NOT NULL) AND ("due_epoch_ms" IS NOT NULL) AND ("due_epoch_ms" >= 0) AND (("due_epoch_ms" % (1000)::bigint) = 0) AND ("scheduled_event_id" IS NOT NULL) AND ("due_at" = "platform"."local_from_epoch_ms"("due_epoch_ms"))))),
    CONSTRAINT "follow_up_schedule_schedule_version_check" CHECK (("schedule_version" >= 1))
);

CREATE TABLE "pilot_ticket"."follow_up_schedule_revision" (
    "ticket_id" "uuid" NOT NULL,
    "schedule_version" bigint NOT NULL,
    "action" "text" NOT NULL,
    "due_at" timestamp(0) without time zone NOT NULL,
    "due_epoch_ms" bigint NOT NULL,
    "ticket_event_id" "uuid" NOT NULL,
    "occurred_at" timestamp(0) without time zone NOT NULL,
    CONSTRAINT "follow_up_revision_time_pair" CHECK (("due_at" = "platform"."local_from_epoch_ms"("due_epoch_ms"))),
    CONSTRAINT "follow_up_schedule_revision_action_check" CHECK (("action" = ANY (ARRAY['SET'::"text", 'CANCEL'::"text"]))),
    CONSTRAINT "follow_up_schedule_revision_due_epoch_ms_check" CHECK ((("due_epoch_ms" >= 0) AND (("due_epoch_ms" % (1000)::bigint) = 0))),
    CONSTRAINT "follow_up_schedule_revision_schedule_version_check" CHECK (("schedule_version" >= 1))
);

CREATE TABLE "pilot_ticket"."personal_material_read_position" (
    "principal_id" "uuid" NOT NULL,
    "source_kind" "text" NOT NULL,
    "source_intake_id" "uuid" NOT NULL,
    "last_read_position" bigint NOT NULL,
    "row_version" bigint DEFAULT 1 NOT NULL,
    "updated_at" timestamp without time zone DEFAULT "platform"."local_now"() NOT NULL,
    CONSTRAINT "personal_material_read_position_last_read_position_check" CHECK (("last_read_position" >= 1)),
    CONSTRAINT "personal_material_read_position_row_version_check" CHECK (("row_version" >= 1)),
    CONSTRAINT "personal_material_read_position_source_kind_check" CHECK (("source_kind" = ANY (ARRAY['BOT'::"text", 'WEB'::"text", 'MANUAL'::"text"])))
);

CREATE TABLE "pilot_ticket"."pilot_principal" (
    "id" "uuid" DEFAULT "uuidv7"() NOT NULL,
    "wecom_user_id" "text" NOT NULL,
    "display_name" "text" NOT NULL,
    "is_active" boolean DEFAULT true NOT NULL,
    "created_at" timestamp without time zone DEFAULT "platform"."local_now"() NOT NULL,
    "updated_at" timestamp without time zone DEFAULT "platform"."local_now"() NOT NULL,
    CONSTRAINT "arch005_local_25da4500def1dd8a" CHECK ((("updated_at" IS NULL) OR ("updated_at" = "date_trunc"('second'::"text", "updated_at")))),
    CONSTRAINT "arch005_local_51b5072c62d3caae" CHECK ((("created_at" IS NULL) OR ("created_at" = "date_trunc"('second'::"text", "created_at")))),
    CONSTRAINT "pilot_principal_display_name_check" CHECK ((("char_length"("display_name") >= 1) AND ("char_length"("display_name") <= 128))),
    CONSTRAINT "pilot_principal_wecom_user_check" CHECK ((("char_length"("wecom_user_id") >= 1) AND ("char_length"("wecom_user_id") <= 256)))
);

CREATE TABLE "pilot_ticket"."pilot_principal_role" (
    "principal_id" "uuid" NOT NULL,
    "role" "text" NOT NULL,
    CONSTRAINT "pilot_principal_role_check" CHECK (("role" = ANY (ARRAY['REPORTER'::"text", 'HANDLER'::"text", 'DISPATCHER'::"text", 'ADMIN'::"text"])))
);

CREATE TABLE "pilot_ticket"."pilot_team_member" (
    "team_id" "text" NOT NULL,
    "principal_id" "uuid" NOT NULL,
    "created_at" timestamp without time zone DEFAULT "platform"."local_now"() NOT NULL,
    CONSTRAINT "arch005_local_8921b5d6bbda7c4e" CHECK ((("created_at" IS NULL) OR ("created_at" = "date_trunc"('second'::"text", "created_at"))))
);

CREATE TABLE "pilot_ticket"."reporter_access_event" (
    "id" "uuid" DEFAULT "uuidv7"() NOT NULL,
    "ticket_id" "uuid",
    "grant_id" "uuid",
    "session_id" "uuid",
    "event_type" "text" NOT NULL,
    "actor_principal_id" "uuid",
    "reason_code" "text" NOT NULL,
    "occurred_at" timestamp without time zone DEFAULT "platform"."local_now"() NOT NULL,
    CONSTRAINT "reporter_access_event_event_type_check" CHECK (("event_type" = ANY (ARRAY['GRANT_ISSUED'::"text", 'EXCHANGE_SUCCEEDED'::"text", 'ACCESS_DENIED'::"text", 'TIMELINE_READ'::"text", 'LOGOUT'::"text", 'REVOKED'::"text"]))),
    CONSTRAINT "reporter_access_event_reason_code_check" CHECK (("reason_code" ~ '^[A-Z][A-Z0-9_]{0,63}$'::"text"))
);

CREATE TABLE "pilot_ticket"."reporter_access_grant" (
    "grant_id" "uuid" DEFAULT "uuidv7"() NOT NULL,
    "ticket_id" "uuid" NOT NULL,
    "public_ref_id" "uuid" NOT NULL,
    "delivery_id" "uuid" NOT NULL,
    "message_id" "uuid" NOT NULL,
    "reporter_binding_hash" "text" NOT NULL,
    "nonce" "text" NOT NULL,
    "token_hash" "text" NOT NULL,
    "purpose" "text" DEFAULT 'REPORTER_TIMELINE'::"text" NOT NULL,
    "state" "text" DEFAULT 'ISSUED'::"text" NOT NULL,
    "row_version" bigint DEFAULT 1 NOT NULL,
    "issued_at" timestamp without time zone NOT NULL,
    "issued_epoch_ms" bigint NOT NULL,
    "expires_at" timestamp without time zone NOT NULL,
    "expires_epoch_ms" bigint NOT NULL,
    "consumed_at" timestamp without time zone,
    "consumed_epoch_ms" bigint,
    "revoked_at" timestamp without time zone,
    "revoked_epoch_ms" bigint,
    CONSTRAINT "p2016_grant_consumed" CHECK (((("consumed_at" IS NULL) AND ("consumed_epoch_ms" IS NULL)) OR (("consumed_at" IS NOT NULL) AND ("consumed_epoch_ms" IS NOT NULL) AND ("consumed_epoch_ms" >= "issued_epoch_ms") AND ("consumed_at" = "platform"."local_from_epoch_ms"("consumed_epoch_ms"))))),
    CONSTRAINT "p2016_grant_expiry" CHECK ((("expires_epoch_ms" > "issued_epoch_ms") AND (("expires_epoch_ms" - "issued_epoch_ms") <= 1800000) AND ("expires_at" = "platform"."local_from_epoch_ms"("expires_epoch_ms")))),
    CONSTRAINT "p2016_grant_issued" CHECK ((("issued_epoch_ms" >= 0) AND ("issued_at" = "platform"."local_from_epoch_ms"("issued_epoch_ms")))),
    CONSTRAINT "p2016_grant_revoked" CHECK (((("revoked_at" IS NULL) AND ("revoked_epoch_ms" IS NULL)) OR (("revoked_at" IS NOT NULL) AND ("revoked_epoch_ms" IS NOT NULL) AND ("revoked_epoch_ms" >= "issued_epoch_ms") AND ("revoked_at" = "platform"."local_from_epoch_ms"("revoked_epoch_ms"))))),
    CONSTRAINT "p2016_grant_state" CHECK (((("state" = ANY (ARRAY['ISSUED'::"text", 'EXPIRED'::"text"])) AND ("consumed_at" IS NULL) AND ("revoked_at" IS NULL)) OR (("state" = 'CONSUMED'::"text") AND ("consumed_at" IS NOT NULL) AND ("revoked_at" IS NULL)) OR (("state" = 'REVOKED'::"text") AND ("revoked_at" IS NOT NULL)))),
    CONSTRAINT "reporter_access_grant_nonce_check" CHECK (("nonce" ~ '^[A-Za-z0-9_-]{43}$'::"text")),
    CONSTRAINT "reporter_access_grant_purpose_check" CHECK (("purpose" = 'REPORTER_TIMELINE'::"text")),
    CONSTRAINT "reporter_access_grant_reporter_binding_hash_check" CHECK (("reporter_binding_hash" ~ '^[a-f0-9]{64}$'::"text")),
    CONSTRAINT "reporter_access_grant_row_version_check" CHECK (("row_version" >= 1)),
    CONSTRAINT "reporter_access_grant_state_check" CHECK (("state" = ANY (ARRAY['ISSUED'::"text", 'CONSUMED'::"text", 'REVOKED'::"text", 'EXPIRED'::"text"]))),
    CONSTRAINT "reporter_access_grant_token_hash_check" CHECK (("token_hash" ~ '^[a-f0-9]{64}$'::"text"))
);

CREATE TABLE "pilot_ticket"."reporter_access_session" (
    "session_id" "uuid" DEFAULT "uuidv7"() NOT NULL,
    "session_token_hash" "text" NOT NULL,
    "public_ref_id" "uuid" NOT NULL,
    "ticket_id" "uuid" NOT NULL,
    "reporter_binding_hash" "text" NOT NULL,
    "grant_id" "uuid" NOT NULL,
    "state" "text" DEFAULT 'ACTIVE'::"text" NOT NULL,
    "issued_at" timestamp without time zone NOT NULL,
    "issued_epoch_ms" bigint NOT NULL,
    "expires_at" timestamp without time zone NOT NULL,
    "expires_epoch_ms" bigint NOT NULL,
    "last_seen_at" timestamp without time zone NOT NULL,
    "last_seen_epoch_ms" bigint NOT NULL,
    "revoked_at" timestamp without time zone,
    "revoked_epoch_ms" bigint,
    CONSTRAINT "p2016_session_expiry" CHECK ((("expires_epoch_ms" > "issued_epoch_ms") AND (("expires_epoch_ms" - "issued_epoch_ms") <= 86400000) AND ("expires_at" = "platform"."local_from_epoch_ms"("expires_epoch_ms")))),
    CONSTRAINT "p2016_session_issued" CHECK ((("issued_epoch_ms" >= 0) AND ("issued_at" = "platform"."local_from_epoch_ms"("issued_epoch_ms")))),
    CONSTRAINT "p2016_session_revoked" CHECK (((("revoked_at" IS NULL) AND ("revoked_epoch_ms" IS NULL)) OR (("revoked_at" IS NOT NULL) AND ("revoked_epoch_ms" IS NOT NULL) AND ("revoked_epoch_ms" >= "issued_epoch_ms") AND ("revoked_at" = "platform"."local_from_epoch_ms"("revoked_epoch_ms"))))),
    CONSTRAINT "p2016_session_seen" CHECK ((("last_seen_epoch_ms" >= "issued_epoch_ms") AND ("last_seen_at" = "platform"."local_from_epoch_ms"("last_seen_epoch_ms")))),
    CONSTRAINT "p2016_session_state" CHECK (((("state" = ANY (ARRAY['ACTIVE'::"text", 'EXPIRED'::"text"])) AND ("revoked_at" IS NULL)) OR (("state" = 'REVOKED'::"text") AND ("revoked_at" IS NOT NULL)))),
    CONSTRAINT "reporter_access_session_reporter_binding_hash_check" CHECK (("reporter_binding_hash" ~ '^[a-f0-9]{64}$'::"text")),
    CONSTRAINT "reporter_access_session_session_token_hash_check" CHECK (("session_token_hash" ~ '^[a-f0-9]{64}$'::"text")),
    CONSTRAINT "reporter_access_session_state_check" CHECK (("state" = ANY (ARRAY['ACTIVE'::"text", 'REVOKED'::"text", 'EXPIRED'::"text"])))
);

CREATE TABLE "pilot_ticket"."reporter_public_ref" (
    "id" "uuid" DEFAULT "uuidv7"() NOT NULL,
    "ticket_id" "uuid" NOT NULL,
    "public_ref" "text" NOT NULL,
    "reporter_binding_hash" "text" NOT NULL,
    "journey_id" "uuid",
    "status" "text" DEFAULT 'ACTIVE'::"text" NOT NULL,
    "created_at" timestamp without time zone DEFAULT "platform"."local_now"() NOT NULL,
    "revoked_at" timestamp without time zone,
    "row_version" bigint DEFAULT 1 NOT NULL,
    CONSTRAINT "p2016_public_ref_state" CHECK (((("status" = 'ACTIVE'::"text") AND ("revoked_at" IS NULL)) OR (("status" = 'REVOKED'::"text") AND ("revoked_at" IS NOT NULL)))),
    CONSTRAINT "reporter_public_ref_public_ref_check" CHECK (("public_ref" ~ '^[A-Za-z0-9_-]{32}$'::"text")),
    CONSTRAINT "reporter_public_ref_reporter_binding_hash_check" CHECK (("reporter_binding_hash" ~ '^[a-f0-9]{64}$'::"text")),
    CONSTRAINT "reporter_public_ref_row_version_check" CHECK (("row_version" >= 1)),
    CONSTRAINT "reporter_public_ref_status_check" CHECK (("status" = ANY (ARRAY['ACTIVE'::"text", 'REVOKED'::"text"])))
);

CREATE TABLE "pilot_ticket"."resolver_team" (
    "team_id" "text" NOT NULL,
    "display_name" "text" NOT NULL,
    "is_active" boolean DEFAULT true NOT NULL,
    "created_at" timestamp without time zone DEFAULT "platform"."local_now"() NOT NULL,
    CONSTRAINT "arch005_local_96eee0f42ab48b7e" CHECK ((("created_at" IS NULL) OR ("created_at" = "date_trunc"('second'::"text", "created_at")))),
    CONSTRAINT "resolver_team_display_name_check" CHECK ((("char_length"("display_name") >= 1) AND ("char_length"("display_name") <= 128))),
    CONSTRAINT "resolver_team_id_check" CHECK (("team_id" ~ '^[A-Z][A-Z0-9_]{1,63}$'::"text"))
);

CREATE TABLE "pilot_ticket"."staff_completion_notification_commitment" (
    "cycle_id" "uuid" NOT NULL,
    "ticket_id" "uuid" NOT NULL,
    "ticket_event_id" "uuid" CONSTRAINT "staff_completion_notification_commitme_ticket_event_id_not_null" NOT NULL,
    "source_intake_id" "uuid" CONSTRAINT "staff_completion_notification_commitm_source_intake_id_not_null" NOT NULL
);

CREATE TABLE "pilot_ticket"."ticket" (
    "id" "uuid" DEFAULT "uuidv7"() NOT NULL,
    "ticket_no" "text" NOT NULL,
    "source_intake_id" "uuid" NOT NULL,
    "title" "text" NOT NULL,
    "request_type" "text" NOT NULL,
    "status" "text" NOT NULL,
    "priority" "text" DEFAULT 'NORMAL'::"text" NOT NULL,
    "resolver_team_id" "text" NOT NULL,
    "assignee_id" "uuid",
    "reported_campus_id" "text",
    "reported_department_id" "text",
    "reported_location_text" "text",
    "external_result" "text",
    "closure_reason" "text",
    "version" integer DEFAULT 1 NOT NULL,
    "created_at" timestamp without time zone DEFAULT "platform"."local_now"() NOT NULL,
    "updated_at" timestamp without time zone DEFAULT "platform"."local_now"() NOT NULL,
    "auto_complete_at" timestamp without time zone,
    "auto_complete_reminder_at" timestamp without time zone,
    "auto_complete_epoch_ms" bigint,
    "auto_complete_reminder_epoch_ms" bigint,
    "current_handling_cycle_id" "uuid",
    "terminal_at" timestamp without time zone,
    "terminal_epoch_ms" bigint,
    CONSTRAINT "arch005_epoch_464bc47a935c1c8e" CHECK (((("auto_complete_reminder_at" IS NULL) AND ("auto_complete_reminder_epoch_ms" IS NULL)) OR (("auto_complete_reminder_at" IS NOT NULL) AND ("auto_complete_reminder_epoch_ms" IS NOT NULL) AND ("auto_complete_reminder_epoch_ms" >= 0) AND ("auto_complete_reminder_at" = "platform"."local_from_epoch_ms"("auto_complete_reminder_epoch_ms"))))),
    CONSTRAINT "arch005_epoch_63ddefe35c83a4a4" CHECK (((("auto_complete_at" IS NULL) AND ("auto_complete_epoch_ms" IS NULL)) OR (("auto_complete_at" IS NOT NULL) AND ("auto_complete_epoch_ms" IS NOT NULL) AND ("auto_complete_epoch_ms" >= 0) AND ("auto_complete_at" = "platform"."local_from_epoch_ms"("auto_complete_epoch_ms"))))),
    CONSTRAINT "arch005_local_16e3eabb78823626" CHECK ((("auto_complete_reminder_at" IS NULL) OR ("auto_complete_reminder_at" = "date_trunc"('second'::"text", "auto_complete_reminder_at")))),
    CONSTRAINT "arch005_local_4aa676648a27fa99" CHECK ((("created_at" IS NULL) OR ("created_at" = "date_trunc"('second'::"text", "created_at")))),
    CONSTRAINT "arch005_local_7e197349a1de23e4" CHECK ((("updated_at" IS NULL) OR ("updated_at" = "date_trunc"('second'::"text", "updated_at")))),
    CONSTRAINT "arch005_local_c40600a25e9ec229" CHECK ((("auto_complete_at" IS NULL) OR ("auto_complete_at" = "date_trunc"('second'::"text", "auto_complete_at")))),
    CONSTRAINT "ticket_campus_check" CHECK ((("reported_campus_id" IS NULL) OR ("char_length"("reported_campus_id") <= 64))),
    CONSTRAINT "ticket_closure_reason_check" CHECK ((("closure_reason" IS NULL) OR (("char_length"("closure_reason") >= 1) AND ("char_length"("closure_reason") <= 128)))),
    CONSTRAINT "ticket_department_check" CHECK ((("reported_department_id" IS NULL) OR ("char_length"("reported_department_id") <= 64))),
    CONSTRAINT "ticket_external_result_check" CHECK ((("external_result" IS NULL) OR ("char_length"("external_result") <= 2000))),
    CONSTRAINT "ticket_location_check" CHECK ((("reported_location_text" IS NULL) OR ("char_length"("reported_location_text") <= 500))),
    CONSTRAINT "ticket_number_check" CHECK (("ticket_no" ~ '^IT-[0-9]{8}-[0-9]{4,}$'::"text")),
    CONSTRAINT "ticket_priority_check" CHECK (("priority" = ANY (ARRAY['LOW'::"text", 'NORMAL'::"text", 'HIGH'::"text", 'URGENT'::"text"]))),
    CONSTRAINT "ticket_request_type_check" CHECK (("request_type" = ANY (ARRAY['INCIDENT'::"text", 'SERVICE_REQUEST'::"text", 'QUESTION'::"text", 'COMPLAINT'::"text", 'STATUS_QUERY'::"text", 'FOLLOW_UP'::"text", 'CHATTER'::"text", 'UNKNOWN'::"text"]))),
    CONSTRAINT "ticket_status_check" CHECK (("status" = ANY (ARRAY['NEW'::"text", 'QUEUED'::"text", 'ACCEPTED'::"text", 'IN_PROGRESS'::"text", 'WAITING_REQUESTER'::"text", 'WAITING_VENDOR'::"text", 'RESOLVED'::"text", 'COMPLETED'::"text", 'REOPENED'::"text", 'DISMISSED'::"text"]))),
    CONSTRAINT "ticket_terminal_at_second_check" CHECK ((("terminal_at" IS NULL) OR ("terminal_at" = "date_trunc"('second'::"text", "terminal_at")))),
    CONSTRAINT "ticket_terminal_epoch_check" CHECK (((("terminal_at" IS NULL) AND ("terminal_epoch_ms" IS NULL)) OR (("terminal_at" IS NOT NULL) AND ("terminal_epoch_ms" IS NOT NULL) AND ("terminal_epoch_ms" >= 0) AND ("terminal_at" = "platform"."local_from_epoch_ms"("terminal_epoch_ms"))))),
    CONSTRAINT "ticket_terminal_status_check" CHECK ((("status" = ANY (ARRAY['RESOLVED'::"text", 'COMPLETED'::"text", 'DISMISSED'::"text"])) = ("terminal_at" IS NOT NULL))),
    CONSTRAINT "ticket_time_check" CHECK (("updated_at" >= "created_at")),
    CONSTRAINT "ticket_title_check" CHECK ((("char_length"("title") >= 1) AND ("char_length"("title") <= 200))),
    CONSTRAINT "ticket_version_check" CHECK (("version" >= 1))
);

CREATE TABLE "pilot_ticket"."ticket_command_receipt" (
    "id" "uuid" DEFAULT "uuidv7"() NOT NULL,
    "command_scope" "text" NOT NULL,
    "client_command_id" "uuid" NOT NULL,
    "command_hash" "text" NOT NULL,
    "command_type" "text" NOT NULL,
    "ticket_id" "uuid",
    "review_id" "uuid",
    "conversation_session_id" "uuid",
    "actor_principal_id" "uuid",
    "expected_ticket_version" integer,
    "expected_session_version" bigint,
    "state" "text" DEFAULT 'STARTED'::"text" NOT NULL,
    "result_ticket_version" integer,
    "result_ticket_event_id" "uuid",
    "result_control_event_id" "uuid",
    "result_snapshot" "jsonb",
    "error_code" "text",
    "retryable" boolean,
    "created_at" timestamp without time zone DEFAULT "platform"."local_now"() NOT NULL,
    "updated_at" timestamp without time zone DEFAULT "platform"."local_now"() NOT NULL,
    "completed_at" timestamp without time zone,
    "source_intake_id" "uuid",
    "closure_intake_id" "uuid",
    CONSTRAINT "bot_feedback_actor_purpose" CHECK (((("command_type" <> ALL (ARRAY['BOT_REPORTER_FEEDBACK'::"text", 'MANUAL_REPORTER_FEEDBACK'::"text"])) AND ("actor_principal_id" IS NOT NULL) AND ("command_scope" !~~ 'BOT_REPORTER_FEEDBACK:%'::"text") AND ("command_scope" !~~ 'MANUAL_REPORTER_FEEDBACK:%'::"text")) OR (("command_type" = ANY (ARRAY['BOT_REPORTER_FEEDBACK'::"text", 'MANUAL_REPORTER_FEEDBACK'::"text"])) AND ("actor_principal_id" IS NULL) AND ("command_scope" ~ (('^'::"text" || "command_type") || ':[a-f0-9]{64}$'::"text")) AND ("ticket_id" IS NOT NULL) AND ("review_id" IS NULL) AND ("conversation_session_id" IS NULL) AND ("expected_ticket_version" IS NOT NULL) AND ("expected_session_version" IS NULL) AND ("state" = 'COMMITTED'::"text") AND ("result_ticket_event_id" IS NOT NULL) AND ("result_control_event_id" IS NULL) AND ("result_ticket_version" IS NOT NULL) AND (("result_ticket_version")::bigint = (("expected_ticket_version")::bigint + 1)) AND COALESCE((("jsonb_typeof"(("result_snapshot" -> 'public_ref'::"text")) = 'string'::"text") AND (("result_snapshot" ->> 'public_ref'::"text") ~ '^[A-Za-z0-9_-]{32}$'::"text")), false)))),
    CONSTRAINT "p2016_command_resource" CHECK ((("ticket_id" IS NOT NULL) OR ("review_id" IS NOT NULL) OR ("source_intake_id" IS NOT NULL) OR (("command_type" = 'WORKBENCH_MANUAL_REPORT'::"text") AND ("ticket_id" IS NULL) AND ("review_id" IS NULL) AND ("conversation_session_id" IS NULL)) OR (("command_type" = ANY (ARRAY['CONVERSATION_DELIVERY_RETRY'::"text", 'CONVERSATION_DELIVERY_RECONCILE'::"text"])) AND ("conversation_session_id" IS NOT NULL)) OR ("closure_intake_id" IS NOT NULL))),
    CONSTRAINT "p2016_command_result" CHECK (((("state" = 'STARTED'::"text") AND ("completed_at" IS NULL) AND ("result_snapshot" IS NULL) AND ("error_code" IS NULL)) OR (("state" = 'COMMITTED'::"text") AND ("completed_at" IS NOT NULL) AND ("jsonb_typeof"("result_snapshot") = 'object'::"text") AND ("error_code" IS NULL)) OR (("state" = 'FAILED'::"text") AND ("completed_at" IS NOT NULL) AND ("result_snapshot" IS NULL) AND ("error_code" IS NOT NULL) AND ("retryable" IS NOT NULL)))),
    CONSTRAINT "p2016_conversation_delivery_command" CHECK ((("command_type" <> ALL (ARRAY['CONVERSATION_DELIVERY_RETRY'::"text", 'CONVERSATION_DELIVERY_RECONCILE'::"text"])) OR (("actor_principal_id" IS NOT NULL) AND ("command_scope" = ('P2_006_DELIVERY:'::"text" || ("actor_principal_id")::"text")) AND ("conversation_session_id" IS NOT NULL) AND ("ticket_id" IS NULL) AND ("review_id" IS NULL) AND ("source_intake_id" IS NULL) AND ("expected_ticket_version" IS NULL) AND ("expected_session_version" IS NULL) AND ("result_ticket_version" IS NULL) AND ("result_ticket_event_id" IS NULL) AND ("result_control_event_id" IS NULL) AND ((("state" = ANY (ARRAY['STARTED'::"text", 'FAILED'::"text"])) AND ("result_snapshot" IS NULL)) OR (("state" = 'COMMITTED'::"text") AND ("result_snapshot" IS NOT NULL) AND ("jsonb_typeof"("result_snapshot") = 'object'::"text") AND (("result_snapshot" - ARRAY['ok'::"text", 'reason_code'::"text", 'resolution'::"text", 'expected_delivery_attempt_count'::"text", 'result'::"text"]) = '{}'::"jsonb") AND ("result_snapshot" ?& ARRAY['ok'::"text", 'reason_code'::"text", 'resolution'::"text", 'expected_delivery_attempt_count'::"text", 'result'::"text"]) AND (("result_snapshot" -> 'ok'::"text") = 'true'::"jsonb") AND ("jsonb_typeof"(("result_snapshot" -> 'reason_code'::"text")) = 'string'::"text") AND (("result_snapshot" ->> 'reason_code'::"text") ~ '^[A-Z0-9_]{1,128}$'::"text") AND ((("command_type" = 'CONVERSATION_DELIVERY_RETRY'::"text") AND (("result_snapshot" -> 'resolution'::"text") = 'null'::"jsonb")) OR (("command_type" = 'CONVERSATION_DELIVERY_RECONCILE'::"text") AND ("jsonb_typeof"(("result_snapshot" -> 'resolution'::"text")) = 'string'::"text") AND (("result_snapshot" ->> 'resolution'::"text") = ANY (ARRAY['CONFIRMED_SENT'::"text", 'CONFIRMED_NOT_SENT_REQUEUE'::"text", 'CANCEL'::"text"])))) AND ("jsonb_typeof"(("result_snapshot" -> 'expected_delivery_attempt_count'::"text")) = 'number'::"text") AND (("result_snapshot" ->> 'expected_delivery_attempt_count'::"text") ~ '^(0|[1-9][0-9]{0,9})$'::"text") AND (((("result_snapshot" ->> 'expected_delivery_attempt_count'::"text"))::numeric >= (0)::numeric) AND ((("result_snapshot" ->> 'expected_delivery_attempt_count'::"text"))::numeric <= (2147483647)::numeric)) AND ("jsonb_typeof"(("result_snapshot" -> 'result'::"text")) = 'object'::"text") AND ((("result_snapshot" -> 'result'::"text") - ARRAY['ok'::"text", 'session_id'::"text", 'delivery_id'::"text", 'client_command_id'::"text", 'status'::"text", 'side_effect_state'::"text", 'attempt_count'::"text", 'replayed'::"text"]) = '{}'::"jsonb") AND (("result_snapshot" -> 'result'::"text") ?& ARRAY['ok'::"text", 'session_id'::"text", 'delivery_id'::"text", 'client_command_id'::"text", 'status'::"text", 'side_effect_state'::"text", 'attempt_count'::"text", 'replayed'::"text"]) AND ((("result_snapshot" -> 'result'::"text") -> 'ok'::"text") = 'true'::"jsonb") AND ("jsonb_typeof"((("result_snapshot" -> 'result'::"text") -> 'session_id'::"text")) = 'string'::"text") AND ((("result_snapshot" -> 'result'::"text") ->> 'session_id'::"text") = ("conversation_session_id")::"text") AND ("jsonb_typeof"((("result_snapshot" -> 'result'::"text") -> 'client_command_id'::"text")) = 'string'::"text") AND ((("result_snapshot" -> 'result'::"text") ->> 'client_command_id'::"text") = ("client_command_id")::"text") AND ("jsonb_typeof"((("result_snapshot" -> 'result'::"text") -> 'delivery_id'::"text")) = 'string'::"text") AND ((("result_snapshot" -> 'result'::"text") ->> 'delivery_id'::"text") ~ '^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$'::"text") AND ("jsonb_typeof"((("result_snapshot" -> 'result'::"text") -> 'status'::"text")) = 'string'::"text") AND ((("result_snapshot" -> 'result'::"text") ->> 'status'::"text") = ANY (ARRAY['PENDING'::"text", 'LEASED'::"text", 'SENDING'::"text", 'SENT'::"text", 'RECONCILIATION_REQUIRED'::"text", 'DEAD_LETTER'::"text", 'CANCELLED'::"text"])) AND ("jsonb_typeof"((("result_snapshot" -> 'result'::"text") -> 'side_effect_state'::"text")) = 'string'::"text") AND ((("result_snapshot" -> 'result'::"text") ->> 'side_effect_state'::"text") = ANY (ARRAY['NOT_ATTEMPTED'::"text", 'ACKNOWLEDGED'::"text", 'UNKNOWN'::"text"])) AND ("jsonb_typeof"((("result_snapshot" -> 'result'::"text") -> 'attempt_count'::"text")) = 'number'::"text") AND ((("result_snapshot" -> 'result'::"text") ->> 'attempt_count'::"text") ~ '^(0|[1-9][0-9]{0,9})$'::"text") AND ((((("result_snapshot" -> 'result'::"text") ->> 'attempt_count'::"text"))::numeric >= (0)::numeric) AND (((("result_snapshot" -> 'result'::"text") ->> 'attempt_count'::"text"))::numeric <= (2147483647)::numeric)) AND ((("result_snapshot" -> 'result'::"text") -> 'replayed'::"text") = 'false'::"jsonb")))))),
    CONSTRAINT "ticket_command_receipt_command_hash_check" CHECK (("command_hash" ~ '^[a-f0-9]{64}$'::"text")),
    CONSTRAINT "ticket_command_receipt_command_scope_check" CHECK ((("char_length"("command_scope") >= 1) AND ("char_length"("command_scope") <= 128))),
    CONSTRAINT "ticket_command_receipt_command_type_check" CHECK ((("char_length"("command_type") >= 1) AND ("char_length"("command_type") <= 64))),
    CONSTRAINT "ticket_command_receipt_error_code_check" CHECK (("error_code" ~ '^[A-Z][A-Z0-9_]{0,127}$'::"text")),
    CONSTRAINT "ticket_command_receipt_expected_session_version_check" CHECK (("expected_session_version" >= 1)),
    CONSTRAINT "ticket_command_receipt_expected_ticket_version_check" CHECK (("expected_ticket_version" >= 1)),
    CONSTRAINT "ticket_command_receipt_state_check" CHECK (("state" = ANY (ARRAY['STARTED'::"text", 'COMMITTED'::"text", 'FAILED'::"text"])))
);

CREATE TABLE "pilot_ticket"."ticket_cycle_reopen" (
    "completed_cycle_id" "uuid" NOT NULL,
    "ticket_id" "uuid" NOT NULL,
    "completion_event_id" "uuid" NOT NULL,
    "source_intake_id" "uuid" NOT NULL,
    "reopen_event_id" "uuid" NOT NULL,
    "new_cycle_id" "uuid" NOT NULL,
    "origin" "text" NOT NULL,
    "client_command_id" "uuid" NOT NULL,
    "created_at" timestamp without time zone DEFAULT "platform"."local_now"() NOT NULL,
    CONSTRAINT "ticket_cycle_reopen_check" CHECK (("completed_cycle_id" <> "new_cycle_id")),
    CONSTRAINT "ticket_cycle_reopen_origin_check" CHECK (("origin" = ANY (ARRAY['WEB_REPORTER'::"text", 'BOT_REPORTER'::"text", 'MANUAL_REPORTER'::"text", 'STAFF'::"text"])))
);

CREATE TABLE "pilot_ticket"."ticket_event" (
    "event_id" "uuid" DEFAULT "uuidv7"() NOT NULL,
    "ticket_id" "uuid" NOT NULL,
    "event_type" "text" NOT NULL,
    "old_status" "text",
    "new_status" "text" NOT NULL,
    "aggregate_version" integer NOT NULL,
    "event_ordinal" integer NOT NULL,
    "operator_type" "text" NOT NULL,
    "operator_id" "text",
    "internal_note" "text",
    "external_note" "text",
    "reason_code" "text",
    "attachment_ids" "jsonb" DEFAULT '[]'::"jsonb" NOT NULL,
    "trace_id" "text" NOT NULL,
    "created_at" timestamp without time zone DEFAULT "platform"."local_now"() NOT NULL,
    "assignment_metadata" "jsonb",
    CONSTRAINT "arch005_local_875625bff59bf0d2" CHECK ((("created_at" IS NULL) OR ("created_at" = "date_trunc"('second'::"text", "created_at")))),
    CONSTRAINT "p2016_assignment_metadata_check" CHECK (((("event_type" <> 'ticket.returned_to_dispatch'::"text") AND ((("event_type" <> ALL (ARRAY['ticket.unassigned'::"text", 'ticket.returned_to_dispatch'::"text"])) AND (("assignment_metadata" IS NULL) OR (("event_type" = 'ticket.assignment_transferred'::"text") AND ("jsonb_typeof"("assignment_metadata") = 'object'::"text") AND (("assignment_metadata" - ARRAY['old_assignee_id'::"text", 'new_assignee_id'::"text", 'old_team_id'::"text", 'new_team_id'::"text"]) = '{}'::"jsonb")))) OR (("event_type" = ANY (ARRAY['ticket.unassigned'::"text", 'ticket.returned_to_dispatch'::"text"])) AND ("assignment_metadata" IS NOT NULL) AND ("jsonb_typeof"("assignment_metadata") = 'object'::"text") AND ("assignment_metadata" ?& ARRAY['old_assignee_id'::"text", 'new_assignee_id'::"text", 'old_team_id'::"text", 'new_team_id'::"text"]) AND (("assignment_metadata" - ARRAY['old_assignee_id'::"text", 'new_assignee_id'::"text", 'old_team_id'::"text", 'new_team_id'::"text"]) = '{}'::"jsonb") AND ("jsonb_typeof"(("assignment_metadata" -> 'old_assignee_id'::"text")) = 'string'::"text") AND (("assignment_metadata" ->> 'old_assignee_id'::"text") ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'::"text") AND (("assignment_metadata" -> 'new_assignee_id'::"text") = 'null'::"jsonb") AND ("jsonb_typeof"(("assignment_metadata" -> 'old_team_id'::"text")) = 'string'::"text") AND (("assignment_metadata" ->> 'old_team_id'::"text") ~ '^[A-Z][A-Z0-9_]{0,63}$'::"text") AND (("assignment_metadata" -> 'old_team_id'::"text") = ("assignment_metadata" -> 'new_team_id'::"text")) AND ("old_status" IS NOT NULL) AND ("new_status" = 'QUEUED'::"text") AND ((("event_type" = 'ticket.unassigned'::"text") AND ("old_status" = ANY (ARRAY['QUEUED'::"text", 'ACCEPTED'::"text"]))) OR (("event_type" = 'ticket.returned_to_dispatch'::"text") AND ("old_status" = ANY (ARRAY['IN_PROGRESS'::"text", 'WAITING_REQUESTER'::"text", 'WAITING_VENDOR'::"text"])))) AND ("operator_type" = 'PILOT_USER'::"text") AND ("operator_id" IS NOT NULL) AND ("internal_note" IS NOT NULL) AND (("char_length"("internal_note") >= 1) AND ("char_length"("internal_note") <= 2000)) AND ("btrim"("internal_note") <> ''::"text") AND ("external_note" IS NULL) AND ("reason_code" IS NOT NULL)))) OR (("event_type" = 'ticket.returned_to_dispatch'::"text") AND ("assignment_metadata" IS NOT NULL) AND ("jsonb_typeof"("assignment_metadata") = 'object'::"text") AND ("assignment_metadata" ?& ARRAY['old_assignee_id'::"text", 'new_assignee_id'::"text", 'old_team_id'::"text", 'new_team_id'::"text"]) AND (("assignment_metadata" - ARRAY['old_assignee_id'::"text", 'new_assignee_id'::"text", 'old_team_id'::"text", 'new_team_id'::"text"]) = '{}'::"jsonb") AND ("jsonb_typeof"(("assignment_metadata" -> 'old_assignee_id'::"text")) = 'string'::"text") AND (("assignment_metadata" ->> 'old_assignee_id'::"text") ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'::"text") AND (("assignment_metadata" -> 'new_assignee_id'::"text") = 'null'::"jsonb") AND ("jsonb_typeof"(("assignment_metadata" -> 'old_team_id'::"text")) = 'string'::"text") AND (("assignment_metadata" ->> 'old_team_id'::"text") ~ '^[A-Z][A-Z0-9_]{0,63}$'::"text") AND (("assignment_metadata" -> 'old_team_id'::"text") = ("assignment_metadata" -> 'new_team_id'::"text")) AND ("old_status" IS NOT NULL) AND ("old_status" = ANY (ARRAY['IN_PROGRESS'::"text", 'WAITING_REQUESTER'::"text", 'WAITING_VENDOR'::"text"])) AND ("new_status" = 'QUEUED'::"text") AND ("operator_type" = 'PILOT_USER'::"text") AND ("operator_id" IS NOT NULL) AND ("internal_note" IS NOT NULL) AND (("char_length"("internal_note") >= 1) AND ("char_length"("internal_note") <= 2000)) AND ("btrim"("internal_note") <> ''::"text") AND ("external_note" IS NULL) AND ("reason_code" IS NOT NULL)))),
    CONSTRAINT "ticket_event_attachment_ids_check" CHECK (("jsonb_typeof"("attachment_ids") = 'array'::"text")),
    CONSTRAINT "ticket_event_external_note_check" CHECK ((("external_note" IS NULL) OR (("char_length"("external_note") >= 1) AND ("char_length"("external_note") <= 2000)))),
    CONSTRAINT "ticket_event_internal_note_check" CHECK ((("internal_note" IS NULL) OR (("char_length"("internal_note") >= 1) AND ("char_length"("internal_note") <= 2000)))),
    CONSTRAINT "ticket_event_operator_id_check" CHECK ((("operator_id" IS NULL) OR (("char_length"("operator_id") >= 1) AND ("char_length"("operator_id") <= 256)))),
    CONSTRAINT "ticket_event_operator_type_check" CHECK (("operator_type" = ANY (ARRAY['PILOT_USER'::"text", 'REPORTER'::"text", 'SYSTEM'::"text"]))),
    CONSTRAINT "ticket_event_ordinal_check" CHECK (("event_ordinal" >= 1)),
    CONSTRAINT "ticket_event_reason_code_check" CHECK ((("reason_code" IS NULL) OR (("char_length"("reason_code") >= 1) AND ("char_length"("reason_code") <= 128)))),
    CONSTRAINT "ticket_event_status_check" CHECK (((("old_status" IS NULL) OR ("old_status" = ANY (ARRAY['NEW'::"text", 'QUEUED'::"text", 'ACCEPTED'::"text", 'IN_PROGRESS'::"text", 'WAITING_REQUESTER'::"text", 'WAITING_VENDOR'::"text", 'RESOLVED'::"text", 'COMPLETED'::"text", 'REOPENED'::"text", 'DISMISSED'::"text"]))) AND ("new_status" = ANY (ARRAY['NEW'::"text", 'QUEUED'::"text", 'ACCEPTED'::"text", 'IN_PROGRESS'::"text", 'WAITING_REQUESTER'::"text", 'WAITING_VENDOR'::"text", 'RESOLVED'::"text", 'COMPLETED'::"text", 'REOPENED'::"text", 'DISMISSED'::"text"])))),
    CONSTRAINT "ticket_event_trace_id_check" CHECK ((("char_length"("trace_id") >= 1) AND ("char_length"("trace_id") <= 128))),
    CONSTRAINT "ticket_event_type_check" CHECK ((("event_type" = ANY (ARRAY['ticket.created'::"text", 'ticket.queued'::"text", 'ticket.accepted'::"text", 'ticket.started'::"text", 'ticket.waiting_requester'::"text", 'ticket.waiting_vendor'::"text", 'ticket.resumed'::"text", 'ticket.resolved'::"text", 'ticket.completed'::"text", 'ticket.reopened'::"text", 'ticket.dismissed'::"text", 'ticket.note_added'::"text", 'ticket.information_added'::"text", 'ticket.auto_complete_reminder'::"text", 'ticket.assignment_transferred'::"text", 'ticket.unassigned'::"text", 'ticket.returned_to_dispatch'::"text"])) OR ("event_type" = ANY (ARRAY['ticket.follow_up_scheduled'::"text", 'ticket.follow_up_cancelled'::"text"])) OR ("event_type" = ANY (ARRAY['ticket.returned_to_dispatch'::"text", 'ticket.follow_up_scheduled'::"text", 'ticket.follow_up_cancelled'::"text"])) OR ("event_type" = ANY (ARRAY['ticket.restored'::"text", 'ticket.handling_aborted'::"text"])))),
    CONSTRAINT "ticket_event_version_check" CHECK (("aggregate_version" >= 1))
);

CREATE TABLE "pilot_ticket"."ticket_handling_cycle" (
    "id" "uuid" DEFAULT "uuidv7"() NOT NULL,
    "ticket_id" "uuid" NOT NULL,
    "cycle_no" integer NOT NULL,
    "source_intake_id" "uuid" NOT NULL,
    "cycle_start_event_id" "uuid" NOT NULL,
    "first_responsibility_event_id" "uuid",
    "first_responsibility_principal_id" "uuid",
    "first_responsibility_team_id" "text",
    "client_command_id" "uuid" NOT NULL,
    "created_at" timestamp without time zone DEFAULT "platform"."local_now"() NOT NULL,
    "staff_completion_event_id" "uuid",
    CONSTRAINT "ticket_handling_cycle_check" CHECK (((("first_responsibility_event_id" IS NULL) AND ("first_responsibility_principal_id" IS NULL) AND ("first_responsibility_team_id" IS NULL)) OR (("first_responsibility_event_id" IS NOT NULL) AND ("first_responsibility_principal_id" IS NOT NULL) AND ("first_responsibility_team_id" IS NOT NULL)))),
    CONSTRAINT "ticket_handling_cycle_cycle_no_check" CHECK (("cycle_no" > 0))
);

CREATE TABLE "pilot_ticket"."ticket_handling_cycle_event" (
    "ticket_id" "uuid" NOT NULL,
    "cycle_id" "uuid" NOT NULL,
    "ticket_event_id" "uuid" NOT NULL
);

CREATE SEQUENCE "pilot_ticket"."ticket_number_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

CREATE TABLE "pilot_ticket"."ticket_public_progress" (
    "id" "uuid" DEFAULT "uuidv7"() NOT NULL,
    "ticket_id" "uuid" NOT NULL,
    "ticket_version" integer NOT NULL,
    "ticket_event_id" "uuid" NOT NULL,
    "actor_principal_id" "uuid" NOT NULL,
    "client_command_id" "uuid" NOT NULL,
    "command_hash" "text" NOT NULL,
    "summary" "text" NOT NULL,
    "estimated_at" timestamp without time zone,
    "estimated_epoch_ms" bigint,
    "occurred_at" timestamp without time zone NOT NULL,
    "occurred_epoch_ms" bigint NOT NULL,
    "result_snapshot" "jsonb" NOT NULL,
    CONSTRAINT "ticket_public_progress_check" CHECK (((("estimated_at" IS NULL) AND ("estimated_epoch_ms" IS NULL)) OR (("estimated_at" IS NOT NULL) AND ("estimated_epoch_ms" IS NOT NULL) AND ("estimated_at" = "platform"."local_from_epoch_ms"("estimated_epoch_ms"))))),
    CONSTRAINT "ticket_public_progress_check1" CHECK (("occurred_at" = "platform"."local_from_epoch_ms"("occurred_epoch_ms"))),
    CONSTRAINT "ticket_public_progress_command_hash_check" CHECK (("command_hash" ~ '^[a-f0-9]{64}$'::"text")),
    CONSTRAINT "ticket_public_progress_result_snapshot_check" CHECK (("jsonb_typeof"("result_snapshot") = 'object'::"text")),
    CONSTRAINT "ticket_public_progress_summary_check" CHECK ((("char_length"("summary") >= 1) AND ("char_length"("summary") <= 500))),
    CONSTRAINT "ticket_public_progress_ticket_version_check" CHECK (("ticket_version" > 0))
);

CREATE TABLE "pilot_ticket"."ticket_supplement" (
    "ticket_id" "uuid" NOT NULL,
    "channel_message_id" bigint NOT NULL,
    "reporter_wecom_user_id" "text" NOT NULL,
    "created_at" timestamp without time zone DEFAULT "platform"."local_now"() NOT NULL,
    CONSTRAINT "arch005_local_6a7af5ce47cf7cb6" CHECK ((("created_at" IS NULL) OR ("created_at" = "date_trunc"('second'::"text", "created_at")))),
    CONSTRAINT "ticket_supplement_reporter_check" CHECK ((("char_length"("reporter_wecom_user_id") >= 1) AND ("char_length"("reporter_wecom_user_id") <= 256)))
);

CREATE TABLE "pilot_ticket"."workbench_auth_event" (
    "id" "uuid" DEFAULT "uuidv7"() NOT NULL,
    "session_id" "uuid",
    "principal_id" "uuid",
    "identity_hash" "text",
    "event_type" "text" NOT NULL,
    "reason_code" "text" NOT NULL,
    "provider_errcode" integer,
    "occurred_at" timestamp without time zone DEFAULT "platform"."local_now"() NOT NULL,
    CONSTRAINT "workbench_auth_event_event_type_check" CHECK (("event_type" = ANY (ARRAY['LOGIN_STARTED'::"text", 'LOGIN_SUCCEEDED'::"text", 'LOGIN_REJECTED'::"text", 'OAUTH_FAILED'::"text", 'LOGOUT'::"text", 'SESSION_EXPIRED'::"text", 'SESSION_REVOKED'::"text"]))),
    CONSTRAINT "workbench_auth_event_identity_hash_check" CHECK ((("identity_hash" IS NULL) OR ("identity_hash" ~ '^[a-f0-9]{64}$'::"text"))),
    CONSTRAINT "workbench_auth_event_reason_code_check" CHECK (("reason_code" ~ '^[A-Z][A-Z0-9_]{0,63}$'::"text"))
);

CREATE TABLE "pilot_ticket"."workbench_auth_session" (
    "session_id" "uuid" DEFAULT "uuidv7"() NOT NULL,
    "session_token_hash" "text" NOT NULL,
    "csrf_token_hash" "text" NOT NULL,
    "principal_id" "uuid" NOT NULL,
    "identity_hash" "text" NOT NULL,
    "state" "text" DEFAULT 'ACTIVE'::"text" NOT NULL,
    "created_at" timestamp without time zone NOT NULL,
    "created_epoch_ms" bigint NOT NULL,
    "last_seen_at" timestamp without time zone NOT NULL,
    "last_seen_epoch_ms" bigint NOT NULL,
    "expires_at" timestamp without time zone NOT NULL,
    "expires_epoch_ms" bigint NOT NULL,
    "revoked_at" timestamp without time zone,
    "revoked_epoch_ms" bigint,
    CONSTRAINT "workbench_auth_session_created_time_check" CHECK (("created_at" = "platform"."local_from_epoch_ms"("created_epoch_ms"))),
    CONSTRAINT "workbench_auth_session_csrf_token_hash_check" CHECK (("csrf_token_hash" ~ '^[a-f0-9]{64}$'::"text")),
    CONSTRAINT "workbench_auth_session_expiry_check" CHECK ((("expires_epoch_ms" > "created_epoch_ms") AND (("expires_epoch_ms" - "created_epoch_ms") <= 86400000) AND ("expires_at" = "platform"."local_from_epoch_ms"("expires_epoch_ms")))),
    CONSTRAINT "workbench_auth_session_identity_hash_check" CHECK (("identity_hash" ~ '^[a-f0-9]{64}$'::"text")),
    CONSTRAINT "workbench_auth_session_revoked_time_check" CHECK (((("revoked_at" IS NULL) AND ("revoked_epoch_ms" IS NULL)) OR (("revoked_at" = "platform"."local_from_epoch_ms"("revoked_epoch_ms")) AND ("revoked_epoch_ms" >= "created_epoch_ms")))),
    CONSTRAINT "workbench_auth_session_seen_time_check" CHECK ((("last_seen_at" = "platform"."local_from_epoch_ms"("last_seen_epoch_ms")) AND ("last_seen_epoch_ms" >= "created_epoch_ms"))),
    CONSTRAINT "workbench_auth_session_session_token_hash_check" CHECK (("session_token_hash" ~ '^[a-f0-9]{64}$'::"text")),
    CONSTRAINT "workbench_auth_session_state_check" CHECK (((("state" = ANY (ARRAY['ACTIVE'::"text", 'EXPIRED'::"text"])) AND ("revoked_at" IS NULL)) OR (("state" = 'REVOKED'::"text") AND ("revoked_at" IS NOT NULL))))
);

CREATE TABLE "pilot_ticket"."workbench_item_follow" (
    "principal_id" "uuid" NOT NULL,
    "source_intake_id" "uuid" NOT NULL,
    "following" boolean NOT NULL,
    "row_version" bigint DEFAULT 1 NOT NULL,
    "created_at" timestamp without time zone DEFAULT "platform"."local_now"() NOT NULL,
    "updated_at" timestamp without time zone DEFAULT "platform"."local_now"() NOT NULL,
    CONSTRAINT "workbench_item_follow_row_version_check" CHECK (("row_version" >= 1))
);

CREATE TABLE "pilot_ticket"."workbench_login_intent" (
    "intent_id" "uuid" DEFAULT "uuidv7"() NOT NULL,
    "state_hash" "text" NOT NULL,
    "browser_binding_hash" "text" NOT NULL,
    "return_path" "text" NOT NULL,
    "created_at" timestamp without time zone NOT NULL,
    "created_epoch_ms" bigint NOT NULL,
    "expires_at" timestamp without time zone NOT NULL,
    "expires_epoch_ms" bigint NOT NULL,
    "consumed_at" timestamp without time zone,
    "consumed_epoch_ms" bigint,
    CONSTRAINT "workbench_login_intent_browser_binding_hash_check" CHECK (("browser_binding_hash" ~ '^[a-f0-9]{64}$'::"text")),
    CONSTRAINT "workbench_login_intent_consumed_time_check" CHECK (((("consumed_at" IS NULL) AND ("consumed_epoch_ms" IS NULL)) OR (("consumed_at" = "platform"."local_from_epoch_ms"("consumed_epoch_ms")) AND ("consumed_epoch_ms" >= "created_epoch_ms")))),
    CONSTRAINT "workbench_login_intent_created_time_check" CHECK (("created_at" = "platform"."local_from_epoch_ms"("created_epoch_ms"))),
    CONSTRAINT "workbench_login_intent_expiry_check" CHECK ((("expires_epoch_ms" > "created_epoch_ms") AND (("expires_epoch_ms" - "created_epoch_ms") <= 600000) AND ("expires_at" = "platform"."local_from_epoch_ms"("expires_epoch_ms")))),
    CONSTRAINT "workbench_login_intent_return_path_check" CHECK (("return_path" = ANY (ARRAY['/workbench'::"text", '/workbench/'::"text", '/workbench/lifecycle'::"text", '/workbench/incidents'::"text"]))),
    CONSTRAINT "workbench_login_intent_state_hash_check" CHECK (("state_hash" ~ '^[a-f0-9]{64}$'::"text"))
);

CREATE TABLE "pilot_ticket"."workbench_supplement_disposition" (
    "id" "uuid" DEFAULT "uuidv7"() NOT NULL,
    "command_receipt_id" "uuid" NOT NULL,
    "ticket_id" "uuid" NOT NULL,
    "source_intake_id" "uuid" NOT NULL,
    "source_kind" "text" NOT NULL,
    "source_ref" "text" NOT NULL,
    "revision" bigint NOT NULL,
    "actor_principal_id" "uuid" NOT NULL,
    "disposition_note" "text" NOT NULL,
    "occurred_at" timestamp without time zone DEFAULT "platform"."local_now"() NOT NULL,
    CONSTRAINT "supplement_disposition_source_kind" CHECK (((("source_kind" = 'WEB'::"text") AND ("source_ref" ~~ 'web:%'::"text")) OR (("source_kind" = 'BOT'::"text") AND ("source_ref" ~~ 'channel:%'::"text")))),
    CONSTRAINT "workbench_supplement_disposition_disposition_note_check" CHECK (((("char_length"("disposition_note") >= 1) AND ("char_length"("disposition_note") <= 2000)) AND ("disposition_note" ~ '[^[:space:]]'::"text"))),
    CONSTRAINT "workbench_supplement_disposition_revision_check" CHECK (("revision" >= 1)),
    CONSTRAINT "workbench_supplement_disposition_source_kind_check" CHECK (("source_kind" = ANY (ARRAY['WEB'::"text", 'BOT'::"text"]))),
    CONSTRAINT "workbench_supplement_disposition_source_ref_check" CHECK (("source_ref" ~ '^(web:[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}|channel:[1-9][0-9]{0,18})$'::"text"))
);

CREATE TABLE "pilot_ticket"."workbench_supplement_reply_binding" (
    "message_id" "uuid" NOT NULL,
    "ticket_id" "uuid" NOT NULL,
    "source_intake_id" "uuid" NOT NULL,
    "source_kind" "text" NOT NULL,
    "source_ref" "text" NOT NULL,
    "revision" bigint NOT NULL,
    CONSTRAINT "supplement_reply_source_kind" CHECK (((("source_kind" = 'WEB'::"text") AND ("source_ref" ~~ 'web:%'::"text")) OR (("source_kind" = 'BOT'::"text") AND ("source_ref" ~~ 'channel:%'::"text")))),
    CONSTRAINT "workbench_supplement_reply_binding_revision_check" CHECK (("revision" >= 1)),
    CONSTRAINT "workbench_supplement_reply_binding_source_kind_check" CHECK (("source_kind" = ANY (ARRAY['WEB'::"text", 'BOT'::"text"]))),
    CONSTRAINT "workbench_supplement_reply_binding_source_ref_check" CHECK (("source_ref" ~ '^(web:[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}|channel:[1-9][0-9]{0,18})$'::"text"))
);

CREATE TABLE "workbench"."actor_avatar_cache" (
    "principal_id" "uuid" NOT NULL,
    "identity_hash" "text" NOT NULL,
    "status" "text" NOT NULL,
    "avatar_bytes" "bytea",
    "avatar_sha256" "text",
    "error_code" "text",
    "attempted_epoch_ms" bigint NOT NULL,
    "expires_epoch_ms" bigint NOT NULL,
    CONSTRAINT "actor_avatar_cache_avatar_sha256_check" CHECK ((("avatar_sha256" IS NULL) OR ("avatar_sha256" ~ '^[a-f0-9]{64}$'::"text"))),
    CONSTRAINT "actor_avatar_cache_check" CHECK ((("expires_epoch_ms" > "attempted_epoch_ms") AND ("expires_epoch_ms" <= ("attempted_epoch_ms" + 86400000)))),
    CONSTRAINT "actor_avatar_cache_check1" CHECK (((("status" = 'READY'::"text") AND ("avatar_bytes" IS NOT NULL) AND (("octet_length"("avatar_bytes") >= 1) AND ("octet_length"("avatar_bytes") <= 32768)) AND ("avatar_sha256" IS NOT NULL) AND ("error_code" IS NULL)) OR (("status" = 'UNAVAILABLE'::"text") AND ("avatar_bytes" IS NULL) AND ("avatar_sha256" IS NULL) AND ("error_code" IS NOT NULL)))),
    CONSTRAINT "actor_avatar_cache_error_code_check" CHECK ((("error_code" IS NULL) OR ("error_code" ~ '^ACTOR_AVATAR_[A-Z_]{1,80}$'::"text"))),
    CONSTRAINT "actor_avatar_cache_identity_hash_check" CHECK (("identity_hash" ~ '^[a-f0-9]{64}$'::"text")),
    CONSTRAINT "actor_avatar_cache_status_check" CHECK (("status" = ANY (ARRAY['READY'::"text", 'UNAVAILABLE'::"text"])))
);

CREATE TABLE "workbench"."source_group_name" (
    "ref" "text" NOT NULL,
    "display_name" "text" NOT NULL,
    "row_version" bigint NOT NULL,
    "updated_by" "uuid" NOT NULL,
    "updated_at" timestamp without time zone DEFAULT "platform"."local_now"() NOT NULL,
    CONSTRAINT "source_group_name_display_name_check" CHECK (((("char_length"("display_name") >= 1) AND ("char_length"("display_name") <= 128)) AND ("display_name" = "btrim"("display_name")))),
    CONSTRAINT "source_group_name_ref_check" CHECK (("ref" ~ '^[a-f0-9]{64}$'::"text")),
    CONSTRAINT "source_group_name_row_version_check" CHECK (("row_version" > 0))
);

CREATE TABLE "workbench"."source_group_name_change" (
    "id" "uuid" DEFAULT "uuidv7"() NOT NULL,
    "group_ref" "text" NOT NULL,
    "row_version" bigint NOT NULL,
    "old_name" "text",
    "new_name" "text" NOT NULL,
    "actor_principal_id" "uuid" NOT NULL,
    "client_command_id" "uuid" NOT NULL,
    "created_at" timestamp without time zone DEFAULT "platform"."local_now"() NOT NULL,
    CONSTRAINT "source_group_name_change_row_version_check" CHECK (("row_version" > 0))
);

CREATE TABLE "workbench"."source_group_name_receipt" (
    "actor_principal_id" "uuid" NOT NULL,
    "client_command_id" "uuid" NOT NULL,
    "command_hash" "text" NOT NULL,
    "result_snapshot" "jsonb" NOT NULL,
    "created_at" timestamp without time zone DEFAULT "platform"."local_now"() NOT NULL,
    CONSTRAINT "source_group_name_receipt_command_hash_check" CHECK (("command_hash" ~ '^[a-f0-9]{64}$'::"text")),
    CONSTRAINT "source_group_name_receipt_result_snapshot_check" CHECK (("jsonb_typeof"("result_snapshot") = 'object'::"text"))
);
