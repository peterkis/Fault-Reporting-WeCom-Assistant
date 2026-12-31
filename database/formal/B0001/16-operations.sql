-- B0001 / 16-operations

CREATE TABLE "operations"."audit_event" (
    "id" "uuid" DEFAULT "uuidv7"() NOT NULL,
    "event_key" "text" NOT NULL,
    "event_type" "text" NOT NULL,
    "actor_principal_id" "uuid",
    "trace_id" "text",
    "subject_hash" "text",
    "metadata" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "occurred_at" timestamp without time zone DEFAULT "platform"."local_now"() NOT NULL,
    CONSTRAINT "arch005_local_6ab23a98dbff909b" CHECK ((("occurred_at" IS NULL) OR ("occurred_at" = "date_trunc"('second'::"text", "occurred_at")))),
    CONSTRAINT "operations_audit_event_key_check" CHECK ((("char_length"("event_key") >= 1) AND ("char_length"("event_key") <= 256))),
    CONSTRAINT "operations_audit_event_key_format_check" CHECK (("event_key" ~ '^[a-z][a-z0-9:._-]{1,255}$'::"text")),
    CONSTRAINT "operations_audit_event_metadata_safe" CHECK ("operations"."audit_metadata_is_safe"("metadata")),
    CONSTRAINT "operations_audit_event_subject_hash_check" CHECK ((("subject_hash" IS NULL) OR ("subject_hash" ~ '^sha256:[a-f0-9]{24}$'::"text"))),
    CONSTRAINT "operations_audit_event_trace_check" CHECK ((("trace_id" IS NULL) OR ("trace_id" ~ '^[A-Za-z0-9_.:-]{1,128}$'::"text"))),
    CONSTRAINT "operations_audit_event_type_check" CHECK (("event_type" = ANY (ARRAY['security.log_redacted'::"text", 'security.secret_scan_failed'::"text", 'backup.completed'::"text", 'backup.restore_drill_completed'::"text", 'backup.restore_drill_failed'::"text", 'audit.accessed'::"text", 'readiness.core_failed'::"text", 'readiness.degraded'::"text"])))
);

CREATE TABLE "operations"."backup_checkpoint" (
    "id" "uuid" DEFAULT "uuidv7"() NOT NULL,
    "backup_id" "text" NOT NULL,
    "checksum_sha256" "text" NOT NULL,
    "size_bytes" bigint NOT NULL,
    "encryption_key_id" "text" NOT NULL,
    "retention_until" timestamp without time zone NOT NULL,
    "created_at" timestamp without time zone DEFAULT "platform"."local_now"() NOT NULL,
    "retention_until_epoch_ms" bigint NOT NULL,
    CONSTRAINT "arch005_epoch_a116239289232a51" CHECK (((("retention_until" IS NULL) AND ("retention_until_epoch_ms" IS NULL)) OR (("retention_until" IS NOT NULL) AND ("retention_until_epoch_ms" IS NOT NULL) AND ("retention_until_epoch_ms" >= 0) AND ("retention_until" = "platform"."local_from_epoch_ms"("retention_until_epoch_ms"))))),
    CONSTRAINT "arch005_local_34823fdc6550409c" CHECK ((("created_at" IS NULL) OR ("created_at" = "date_trunc"('second'::"text", "created_at")))),
    CONSTRAINT "arch005_local_bc5a060d5e8c31d3" CHECK ((("retention_until" IS NULL) OR ("retention_until" = "date_trunc"('second'::"text", "retention_until")))),
    CONSTRAINT "operations_backup_checkpoint_checksum_check" CHECK (("checksum_sha256" ~ '^[a-f0-9]{64}$'::"text")),
    CONSTRAINT "operations_backup_checkpoint_id_check" CHECK (("backup_id" ~ '^backup-[A-Za-z0-9-]{1,120}$'::"text")),
    CONSTRAINT "operations_backup_checkpoint_key_id_check" CHECK (("encryption_key_id" ~ '^[A-Za-z0-9_.:-]{1,128}$'::"text")),
    CONSTRAINT "operations_backup_checkpoint_retention_check" CHECK (("retention_until" > "created_at")),
    CONSTRAINT "operations_backup_checkpoint_size_check" CHECK (("size_bytes" > 0))
);

CREATE TABLE "operations"."restore_drill" (
    "id" "uuid" DEFAULT "uuidv7"() NOT NULL,
    "restore_id" "text" NOT NULL,
    "backup_checkpoint_id" "uuid" NOT NULL,
    "status" "text" NOT NULL,
    "verified_object_count" bigint NOT NULL,
    "failure_code" "text",
    "completed_at" timestamp without time zone DEFAULT "platform"."local_now"() NOT NULL,
    CONSTRAINT "arch005_local_2ef96c86d6952529" CHECK ((("completed_at" IS NULL) OR ("completed_at" = "date_trunc"('second'::"text", "completed_at")))),
    CONSTRAINT "operations_restore_drill_count_check" CHECK (("verified_object_count" >= 0)),
    CONSTRAINT "operations_restore_drill_failure_check" CHECK (((("status" = 'SUCCEEDED'::"text") AND ("verified_object_count" > 0) AND ("failure_code" IS NULL)) OR (("status" = 'FAILED'::"text") AND ("verified_object_count" = 0) AND ("failure_code" ~ '^[A-Z][A-Z0-9_]{1,127}$'::"text")))),
    CONSTRAINT "operations_restore_drill_id_check" CHECK (("restore_id" ~ '^restore-[A-Za-z0-9-]{1,120}$'::"text")),
    CONSTRAINT "operations_restore_drill_status_check" CHECK (("status" = ANY (ARRAY['SUCCEEDED'::"text", 'FAILED'::"text"])))
);

CREATE TABLE "platform"."time_contract" (
    "contract_version" "text" NOT NULL,
    "business_timezone" "text" NOT NULL,
    "local_date_pattern" "text" NOT NULL,
    "local_time_pattern" "text" NOT NULL,
    "local_datetime_pattern" "text" NOT NULL,
    "epoch_ms_pattern" "text" NOT NULL,
    "precision" "text" NOT NULL,
    "activated_at" timestamp without time zone NOT NULL,
    "activated_epoch_ms" bigint NOT NULL,
    "owned_schemas" "text"[] NOT NULL,
    CONSTRAINT "platform_time_contract_activation_check" CHECK (("activated_at" = "platform"."local_from_epoch_ms"("activated_epoch_ms"))),
    CONSTRAINT "platform_time_contract_epoch_check" CHECK (("activated_epoch_ms" >= 0)),
    CONSTRAINT "platform_time_contract_owned_schemas_check" CHECK (("owned_schemas" = ARRAY['channel'::"text", 'intake'::"text", 'pilot_ticket'::"text", 'notification'::"text", 'operations'::"text", 'conversation'::"text", 'communication'::"text", 'platform'::"text", 'integration'::"text"])),
    CONSTRAINT "platform_time_contract_precision_check" CHECK (("precision" = 'second'::"text")),
    CONSTRAINT "platform_time_contract_timezone_check" CHECK (("business_timezone" = 'Asia/Shanghai'::"text")),
    CONSTRAINT "platform_time_contract_version_check" CHECK (("contract_version" = 'ARCH-005/v1'::"text"))
);
