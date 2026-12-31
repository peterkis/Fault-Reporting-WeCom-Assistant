-- B0001 / 14-directory

CREATE TABLE "bot_reporter"."pending" (
    "intake_id" "uuid" NOT NULL,
    "app_scope" "text" NOT NULL,
    "origin_digest" "text" NOT NULL,
    "target_digest" "text",
    "captured_sex" "text",
    "captured_epoch_ms" bigint,
    "deadline_ms" bigint NOT NULL,
    "attempts" integer DEFAULT 1 NOT NULL,
    "due_ms" bigint NOT NULL,
    "lease_token" "uuid",
    CONSTRAINT "bot_pending_attempts" CHECK ((("attempts" >= 1) AND ("attempts" <= 8))),
    CONSTRAINT "bot_pending_fields" CHECK (((("captured_sex" IS NULL) AND ("captured_epoch_ms" IS NULL)) OR (("target_digest" IS NOT NULL) AND ("captured_sex" IS NOT NULL) AND ("captured_sex" = ANY (ARRAY['MALE'::"text", 'FEMALE'::"text"])) AND ("captured_epoch_ms" IS NOT NULL) AND (("captured_epoch_ms" >= 0) AND ("captured_epoch_ms" <= "deadline_ms")))))
);

CREATE TABLE "directory"."current_snapshot" (
    "source_scope" "text" NOT NULL,
    "snapshot_version" "text" NOT NULL,
    "root_ref_hash" "text" NOT NULL,
    "department_count" integer NOT NULL,
    "member_count" integer NOT NULL,
    "membership_count" integer NOT NULL,
    "fetched_at" timestamp without time zone NOT NULL,
    "published_at" timestamp without time zone DEFAULT "platform"."local_now"() NOT NULL,
    CONSTRAINT "current_snapshot_department_count_check" CHECK (("department_count" >= 0)),
    CONSTRAINT "current_snapshot_member_count_check" CHECK (("member_count" >= 0)),
    CONSTRAINT "current_snapshot_membership_count_check" CHECK (("membership_count" >= 0)),
    CONSTRAINT "current_snapshot_root_ref_hash_check" CHECK (("root_ref_hash" ~ '^[a-f0-9]{64}$'::"text")),
    CONSTRAINT "current_snapshot_snapshot_version_check" CHECK (("snapshot_version" ~ '^[a-f0-9]{64}$'::"text"))
);

CREATE TABLE "directory"."department_current" (
    "source_scope" "text" NOT NULL,
    "provider_department_id" "text" NOT NULL,
    "parent_provider_department_id" "text",
    "name" "text" NOT NULL,
    "provider_gid" "text",
    "provider_gid_type" "text",
    "depth" integer NOT NULL,
    "snapshot_version" "text" NOT NULL,
    "updated_at" timestamp without time zone DEFAULT "platform"."local_now"() NOT NULL,
    CONSTRAINT "department_current_depth_check" CHECK (("depth" >= 0)),
    CONSTRAINT "department_current_provider_gid_type_check" CHECK ((("provider_gid_type" IS NULL) OR ("provider_gid_type" = ANY (ARRAY['string'::"text", 'number'::"text"])))),
    CONSTRAINT "department_current_snapshot_version_check" CHECK (("snapshot_version" ~ '^[a-f0-9]{64}$'::"text"))
);

CREATE TABLE "directory"."identity_binding" (
    "source_scope" "text" NOT NULL,
    "reporter_identity_hash" "text" NOT NULL,
    "source_namespace" "text" NOT NULL,
    "provider_user_id" "text" NOT NULL,
    "binding_status" "text" DEFAULT 'ACTIVE'::"text" NOT NULL,
    "resolution_method" "text" NOT NULL,
    "bound_snapshot_version" "text" NOT NULL,
    "created_at" timestamp without time zone DEFAULT "platform"."local_now"() NOT NULL,
    "last_verified_at" timestamp without time zone DEFAULT "platform"."local_now"() NOT NULL,
    CONSTRAINT "identity_binding_binding_status_check" CHECK (("binding_status" = ANY (ARRAY['ACTIVE'::"text", 'STALE'::"text", 'CONFLICT'::"text"]))),
    CONSTRAINT "identity_binding_bound_snapshot_version_check" CHECK (("bound_snapshot_version" ~ '^[a-f0-9]{64}$'::"text")),
    CONSTRAINT "identity_binding_reporter_identity_hash_check" CHECK (("reporter_identity_hash" ~ '^[a-f0-9]{64}$'::"text")),
    CONSTRAINT "identity_binding_resolution_method_check" CHECK (("resolution_method" ~ '^[A-Z][A-Z0-9_]{0,127}$'::"text"))
);

CREATE TABLE "directory"."member_current" (
    "source_scope" "text" NOT NULL,
    "provider_user_id" "text" NOT NULL,
    "employee_id" "text" NOT NULL,
    "nickname" "text",
    "phone" "text",
    "sex" "text",
    "avatar_url" "text",
    "provider_wecom_id" "text",
    "account_status" "text" DEFAULT 'UNKNOWN'::"text" NOT NULL,
    "snapshot_version" "text" NOT NULL,
    "fetched_at" timestamp without time zone NOT NULL,
    "updated_at" timestamp without time zone DEFAULT "platform"."local_now"() NOT NULL,
    CONSTRAINT "member_current_account_status_check" CHECK (("account_status" = ANY (ARRAY['ACTIVE'::"text", 'INACTIVE'::"text", 'UNKNOWN'::"text"]))),
    CONSTRAINT "member_current_avatar_url_check" CHECK ((("avatar_url" IS NULL) OR ("avatar_url" ~ '^https://'::"text"))),
    CONSTRAINT "member_current_snapshot_version_check" CHECK (("snapshot_version" ~ '^[a-f0-9]{64}$'::"text"))
);

CREATE TABLE "directory"."membership_current" (
    "source_scope" "text" NOT NULL,
    "provider_user_id" "text" NOT NULL,
    "provider_department_id" "text" NOT NULL,
    "snapshot_version" "text" NOT NULL,
    CONSTRAINT "membership_current_snapshot_version_check" CHECK (("snapshot_version" ~ '^[a-f0-9]{64}$'::"text"))
);

CREATE TABLE "directory"."sync_run" (
    "run_id" "uuid" DEFAULT "uuidv7"() NOT NULL,
    "source_scope" "text" NOT NULL,
    "root_ref_hash" "text" NOT NULL,
    "status" "text" NOT NULL,
    "snapshot_version" "text",
    "department_count" integer DEFAULT 0 NOT NULL,
    "member_count" integer DEFAULT 0 NOT NULL,
    "membership_count" integer DEFAULT 0 NOT NULL,
    "protocol_warnings" "jsonb" DEFAULT '[]'::"jsonb" NOT NULL,
    "error_code" "text",
    "started_at" timestamp without time zone DEFAULT "platform"."local_now"() NOT NULL,
    "completed_at" timestamp without time zone,
    CONSTRAINT "directory_sync_run_completion_check" CHECK (((("status" = 'RUNNING'::"text") AND ("completed_at" IS NULL)) OR (("status" = ANY (ARRAY['SUCCEEDED'::"text", 'FAILED'::"text"])) AND ("completed_at" IS NOT NULL)))),
    CONSTRAINT "sync_run_department_count_check" CHECK (("department_count" >= 0)),
    CONSTRAINT "sync_run_error_code_check" CHECK ((("error_code" IS NULL) OR ("error_code" ~ '^[A-Z][A-Z0-9_]{0,127}$'::"text"))),
    CONSTRAINT "sync_run_member_count_check" CHECK (("member_count" >= 0)),
    CONSTRAINT "sync_run_membership_count_check" CHECK (("membership_count" >= 0)),
    CONSTRAINT "sync_run_protocol_warnings_check" CHECK (("jsonb_typeof"("protocol_warnings") = 'array'::"text")),
    CONSTRAINT "sync_run_root_ref_hash_check" CHECK (("root_ref_hash" ~ '^[a-f0-9]{64}$'::"text")),
    CONSTRAINT "sync_run_snapshot_version_check" CHECK ((("snapshot_version" IS NULL) OR ("snapshot_version" ~ '^[a-f0-9]{64}$'::"text"))),
    CONSTRAINT "sync_run_status_check" CHECK (("status" = ANY (ARRAY['RUNNING'::"text", 'SUCCEEDED'::"text", 'FAILED'::"text"])))
);

CREATE TABLE "reporter_private"."contact" (
    "source_scope" "text" NOT NULL,
    "snapshot_version" "text" NOT NULL,
    "person" "text" NOT NULL,
    "phone_box" "text",
    CONSTRAINT "contact_phone_box_check" CHECK ((("phone_box" IS NULL) OR (("length"("phone_box") >= 48) AND ("length"("phone_box") <= 160)))),
    CONSTRAINT "contact_snapshot_version_check" CHECK (("snapshot_version" ~ '^[0-9a-f]{64}$'::"text")),
    CONSTRAINT "contact_source_scope_check" CHECK (("source_scope" ~ '^workbench-reporter:[0-9a-f]{64}$'::"text"))
);

CREATE TABLE "reporter_private"."gender" (
    "source_scope" "text" NOT NULL,
    "person" "text" NOT NULL,
    "employee" "text" NOT NULL,
    "dictionary" "text" NOT NULL,
    "state" "text" NOT NULL,
    "box" "text",
    "observed_ms" bigint,
    "retry_ms" bigint,
    "attempts" integer DEFAULT 0 NOT NULL,
    "requested_ms" bigint,
    "lease_ms" bigint,
    CONSTRAINT "gender_attempts_check" CHECK ((("attempts" >= 0) AND ("attempts" <= 10))),
    CONSTRAINT "gender_check" CHECK (((("state" = 'KNOWN'::"text") AND ("box" IS NOT NULL) AND (("length"("box") >= 40) AND ("length"("box") <= 160)) AND ("observed_ms" IS NOT NULL) AND ("retry_ms" IS NULL)) OR (("state" <> 'KNOWN'::"text") AND ("box" IS NULL)))),
    CONSTRAINT "gender_check1" CHECK ((("state" = ANY (ARRAY['ERROR'::"text", 'EMPTY'::"text"])) = ("retry_ms" IS NOT NULL))),
    CONSTRAINT "gender_source_scope_check" CHECK (("source_scope" ~ '^workbench-reporter:[0-9a-f]{64}$'::"text")),
    CONSTRAINT "gender_state_check" CHECK (("state" = ANY (ARRAY['PENDING'::"text", 'KNOWN'::"text", 'EMPTY'::"text", 'UNKNOWN_CODE'::"text", 'ERROR'::"text"])))
);

CREATE TABLE "reporter_private"."identity_candidate" (
    "source_scope" "text" NOT NULL,
    "person" "text" NOT NULL,
    "employee" "text" NOT NULL,
    "generation" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "owner_hash" "text" NOT NULL,
    "open_box" "text" NOT NULL,
    CONSTRAINT "identity_candidate_open_box_check" CHECK ((("length"("open_box") >= 40) AND ("length"("open_box") <= 400))),
    CONSTRAINT "identity_candidate_owner_hash_check" CHECK (("owner_hash" ~ '^[a-f0-9]{64}$'::"text"))
);

CREATE TABLE "reporter_private"."intake_hint" (
    "intake_id" "uuid" NOT NULL,
    "source_scope" "text" NOT NULL,
    "person" "text" NOT NULL,
    "employee" "text" NOT NULL,
    "expires_ms" bigint NOT NULL
);

CREATE TABLE "reporter_private"."manual_identity" (
    "intake_id" "uuid" NOT NULL,
    "generation" "uuid" NOT NULL,
    "person" "text" NOT NULL
);

CREATE TABLE "reporter_search"."prefix" (
    "source_scope" "text" NOT NULL,
    "term" "text" NOT NULL COLLATE "pg_catalog"."C",
    "person" "text" NOT NULL,
    CONSTRAINT "prefix_term_check" CHECK ((("char_length"("term") >= 1) AND ("char_length"("term") <= 2)))
);

CREATE TABLE "reporter_search"."publication" (
    "source_scope" "text" NOT NULL,
    "snapshot_version" "text" NOT NULL,
    "dictionary" "text" NOT NULL,
    "member_count" integer NOT NULL,
    CONSTRAINT "publication_member_count_check" CHECK ((("member_count" >= 1) AND ("member_count" <= 20000))),
    CONSTRAINT "publication_snapshot_version_check" CHECK (("snapshot_version" ~ '^[0-9a-f]{64}$'::"text")),
    CONSTRAINT "publication_source_scope_check" CHECK (("source_scope" ~ '^workbench-reporter:[0-9a-f]{64}$'::"text"))
);

CREATE TABLE "reporter_search"."reading" (
    "source_scope" "text" NOT NULL,
    "person" "text" NOT NULL,
    "alias" boolean NOT NULL,
    "normalized" "text" NOT NULL COLLATE "pg_catalog"."C",
    "spelling" "text" NOT NULL COLLATE "pg_catalog"."C",
    "initials" "text" NOT NULL COLLATE "pg_catalog"."C",
    "syllables" "text"[] NOT NULL,
    CONSTRAINT "reading_check" CHECK (("cardinality"("syllables") = "char_length"("normalized")))
);

CREATE TABLE "reporter_sync"."operation" (
    "run_id" "uuid" DEFAULT "uuidv7"() NOT NULL,
    "source_scope" "text" NOT NULL,
    "requested_at" timestamp without time zone NOT NULL,
    "trigger_kind" "text" NOT NULL,
    "operator_name" "text",
    "authority_id" "uuid",
    "withdrawn_at" timestamp without time zone,
    "added" integer,
    "changed" integer,
    "removed" integer,
    CONSTRAINT "operation_added_check" CHECK (("added" >= 0)),
    CONSTRAINT "operation_changed_check" CHECK (("changed" >= 0)),
    CONSTRAINT "operation_check" CHECK ((("trigger_kind" = 'MANUAL'::"text") = ("operator_name" IS NOT NULL))),
    CONSTRAINT "operation_check1" CHECK ((("trigger_kind" = 'MANUAL'::"text") OR (("authority_id" IS NULL) AND ("withdrawn_at" IS NULL)))),
    CONSTRAINT "operation_check2" CHECK ((("authority_id" IS NULL) OR ("withdrawn_at" IS NULL))),
    CONSTRAINT "operation_check3" CHECK (("num_nonnulls"("added", "changed", "removed") = ANY (ARRAY[0, 3]))),
    CONSTRAINT "operation_operator_name_check" CHECK ((("length"("operator_name") >= 1) AND ("length"("operator_name") <= 32))),
    CONSTRAINT "operation_removed_check" CHECK (("removed" >= 0)),
    CONSTRAINT "operation_source_scope_check" CHECK (("source_scope" ~ '^workbench-reporter:[a-f0-9]{64}$'::"text")),
    CONSTRAINT "operation_trigger_kind_check" CHECK (("trigger_kind" = ANY (ARRAY['MANUAL'::"text", 'SCHEDULED'::"text"])))
);

CREATE TABLE "reporter_sync"."request" (
    "run_id" "uuid" NOT NULL,
    "request_id" "uuid" DEFAULT "uuidv7"() NOT NULL,
    "principal_id" "uuid" NOT NULL,
    "command_id" "uuid" NOT NULL,
    "session_id" "uuid" NOT NULL,
    "expires_epoch_ms" bigint NOT NULL,
    "idle_ttl_ms" integer NOT NULL,
    "role_revision" "xid" NOT NULL,
    "requested_at" timestamp without time zone NOT NULL,
    CONSTRAINT "request_idle_ttl_ms_check" CHECK ((("idle_ttl_ms" >= 60000) AND ("idle_ttl_ms" <= 86400000)))
);

CREATE TABLE "workbench_reporter"."manual_report_contact" (
    "intake_id" "uuid" NOT NULL,
    "actor_principal_id" "uuid" NOT NULL,
    "owner_hash" "text" NOT NULL,
    "source_scope" "text" NOT NULL,
    "snapshot_version" "text" NOT NULL,
    "identity_mode" "text" NOT NULL,
    "application_member_id" "text" NOT NULL,
    "directory_version" "text" NOT NULL,
    "person_ref" "text" NOT NULL,
    "department_ref" "text" NOT NULL,
    "relationship_ref" "text" NOT NULL,
    "selection_ref" "text" NOT NULL,
    "directory_department" "text" NOT NULL,
    "report_department" "text",
    "contact" "text" NOT NULL,
    "contact_source" "text" NOT NULL,
    "contact_edited" boolean NOT NULL,
    "reporter_sex" "text",
    "captured_epoch_ms" bigint NOT NULL,
    CONSTRAINT "manual_report_contact_application_member_id_check" CHECK (((("octet_length"("application_member_id") >= 1) AND ("octet_length"("application_member_id") <= 64)) AND ("application_member_id" !~ '[[:cntrl:][:space:]|<>]'::"text") AND ("application_member_id" <> '@all'::"text"))),
    CONSTRAINT "manual_report_contact_captured_epoch_ms_check" CHECK ((("captured_epoch_ms" >= 0) AND ("captured_epoch_ms" <= '253402271999999'::bigint))),
    CONSTRAINT "manual_report_contact_check" CHECK (((NOT "contact_edited") OR ("contact_source" = 'MANUAL'::"text"))),
    CONSTRAINT "manual_report_contact_contact_check" CHECK (((("length"("contact") >= 1) AND ("length"("contact") <= 100)) AND ("contact" !~ '[[:cntrl:]]'::"text"))),
    CONSTRAINT "manual_report_contact_contact_source_check" CHECK (("contact_source" = ANY (ARRAY['DIRECTORY'::"text", 'MANUAL'::"text"]))),
    CONSTRAINT "manual_report_contact_department_ref_check" CHECK (("department_ref" ~ '^[A-Za-z0-9_-]{43}$'::"text")),
    CONSTRAINT "manual_report_contact_directory_department_check" CHECK (((("length"("directory_department") >= 1) AND ("length"("directory_department") <= 100)) AND ("directory_department" !~ '[[:cntrl:]]'::"text"))),
    CONSTRAINT "manual_report_contact_directory_version_check" CHECK (("directory_version" ~ '^[A-Za-z0-9_-]{43}$'::"text")),
    CONSTRAINT "manual_report_contact_identity_mode_check" CHECK (("identity_mode" = ANY (ARRAY['VERIFIED_DELEGATED_MAPPING'::"text", 'VERIFIED_APP_OPENID'::"text"]))),
    CONSTRAINT "manual_report_contact_owner_hash_check" CHECK (("owner_hash" ~ '^[a-f0-9]{64}$'::"text")),
    CONSTRAINT "manual_report_contact_person_ref_check" CHECK (("person_ref" ~ '^[A-Za-z0-9_-]{43}$'::"text")),
    CONSTRAINT "manual_report_contact_relationship_ref_check" CHECK (("relationship_ref" ~ '^[A-Za-z0-9_-]{43}$'::"text")),
    CONSTRAINT "manual_report_contact_report_department_check" CHECK (((("length"("report_department") >= 1) AND ("length"("report_department") <= 100)) AND ("report_department" !~ '[[:cntrl:]]'::"text"))),
    CONSTRAINT "manual_report_contact_reporter_sex_check" CHECK (("reporter_sex" = ANY (ARRAY['MALE'::"text", 'FEMALE'::"text"]))),
    CONSTRAINT "manual_report_contact_selection_ref_check" CHECK (("selection_ref" ~ '^[A-Za-z0-9_-]{43}$'::"text")),
    CONSTRAINT "manual_report_contact_snapshot_version_check" CHECK (("snapshot_version" ~ '^[a-f0-9]{64}$'::"text")),
    CONSTRAINT "manual_report_contact_source_scope_check" CHECK (("source_scope" ~ '^workbench-reporter:[a-f0-9]{64}$'::"text"))
);

CREATE TABLE "workbench_reporter"."manual_supplement" (
    "id" "uuid" DEFAULT "uuidv7"() NOT NULL,
    "ticket_id" "uuid" NOT NULL,
    "intake_id" "uuid" NOT NULL,
    "journey_id" "uuid" NOT NULL,
    "ticket_version" integer NOT NULL,
    "owner_hash" "text" NOT NULL,
    "source_corp_scope" "text" NOT NULL,
    "source_app_scope" "text" NOT NULL,
    "client_command_id" "uuid" NOT NULL,
    "command_hash" "text" NOT NULL,
    "input_revision" bigint NOT NULL,
    "content" "text" NOT NULL,
    "media_refs" "uuid"[] NOT NULL,
    "received_epoch_ms" bigint NOT NULL,
    "retention_until_epoch_ms" bigint NOT NULL,
    CONSTRAINT "manual_supplement_check" CHECK ((("cardinality"("media_refs") <= 8) AND (("length"("btrim"("content")) > 0) OR ("cardinality"("media_refs") > 0)))),
    CONSTRAINT "manual_supplement_check1" CHECK (("retention_until_epoch_ms" > "received_epoch_ms")),
    CONSTRAINT "manual_supplement_command_hash_check" CHECK (("command_hash" ~ '^[a-f0-9]{64}$'::"text")),
    CONSTRAINT "manual_supplement_content_check" CHECK (("char_length"("content") <= 2000)),
    CONSTRAINT "manual_supplement_input_revision_check" CHECK ((("input_revision" >= 2) AND ("input_revision" <= 50))),
    CONSTRAINT "manual_supplement_owner_hash_check" CHECK (("owner_hash" ~ '^[a-f0-9]{64}$'::"text")),
    CONSTRAINT "manual_supplement_ticket_version_check" CHECK (("ticket_version" >= 1))
);
