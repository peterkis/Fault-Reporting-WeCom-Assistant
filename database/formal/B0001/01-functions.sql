-- B0001 / 01-functions

CREATE FUNCTION "communication"."guard_ticket_round_notification_binding"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    AS $$
BEGIN
  IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'ROUND_NOTIFICATION_BINDING_IMMUTABLE'; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pilot_ticket.ticket_handling_cycle c
    JOIN communication.ticket_notification_binding b ON b.id=NEW.notification_binding_id AND b.ticket_id=c.ticket_id
    JOIN pilot_ticket.ticket_handling_cycle_event ce ON ce.ticket_id=c.ticket_id AND ce.cycle_id=c.id AND ce.ticket_event_id=b.ticket_event_id
    WHERE c.ticket_id=NEW.ticket_id AND c.id=NEW.cycle_id
      AND b.recipient_binding_hash=NEW.recipient_binding_hash AND b.destination_type=NEW.destination_type
      AND ((NEW.node='FIRST_RESPONSIBILITY' AND b.ticket_event_id=c.first_responsibility_event_id AND b.notification_type='TICKET_ACCEPTED')
        OR (NEW.node='FIRST_HANDLING' AND NEW.destination_type='PERSON' AND b.notification_type='TICKET_ACCEPTED'
          AND b.ticket_event_id=(SELECT he.event_id FROM pilot_ticket.ticket_handling_cycle_event hc
            JOIN pilot_ticket.ticket_event he ON he.ticket_id=hc.ticket_id AND he.event_id=hc.ticket_event_id
            WHERE hc.cycle_id=c.id AND hc.ticket_id=c.ticket_id AND he.operator_type='PILOT_USER'
              AND ((he.event_type='ticket.accepted' AND he.new_status='ACCEPTED')
                OR (he.event_type='ticket.started' AND he.new_status='IN_PROGRESS'))
            ORDER BY he.aggregate_version,he.event_id LIMIT 1))
        OR (NEW.node='STAFF_COMPLETED' AND b.ticket_event_id=c.staff_completion_event_id AND b.notification_type='TICKET_COMPLETED'
          AND EXISTS(SELECT 1 FROM pilot_ticket.staff_completion_notification_commitment p WHERE p.cycle_id=c.id AND p.ticket_event_id=b.ticket_event_id)))
  ) THEN RAISE EXCEPTION 'ROUND_NOTIFICATION_BINDING_INVALID'; END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION "intake"."guard_ticket_reporter_profile_source"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    AS $$
BEGIN
 IF ROW(NEW.ticket_id,NEW.source_intake_id,NEW.source_provider,NEW.source_channel,NEW.source_label,NEW.source_bot_id,NEW.reporter_identity_hash,NEW.created_epoch_ms)
    IS DISTINCT FROM ROW(OLD.ticket_id,OLD.source_intake_id,OLD.source_provider,OLD.source_channel,OLD.source_label,OLD.source_bot_id,OLD.reporter_identity_hash,OLD.created_epoch_ms)
 THEN RAISE EXCEPTION 'TICKET_REPORTER_PROFILE_SOURCE_IMMUTABLE'; END IF;
 RETURN NEW;
END;
$$;

CREATE FUNCTION "intake"."guard_web_media_identity"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    AS $$
BEGIN
 IF TG_OP='UPDATE' AND ROW(NEW.media_ref,NEW.scope_hash,NEW.source_corp_scope,NEW.source_app_scope,NEW.client_command_id,NEW.command_hash,NEW.kind,NEW.expected_byte_size,NEW.created_epoch_ms)
 IS DISTINCT FROM ROW(OLD.media_ref,OLD.scope_hash,OLD.source_corp_scope,OLD.source_app_scope,OLD.client_command_id,OLD.command_hash,OLD.kind,OLD.expected_byte_size,OLD.created_epoch_ms)
 THEN RAISE EXCEPTION 'WEB_MEDIA_IDENTITY_IMMUTABLE'; END IF;
 IF TG_OP='UPDATE' AND OLD.state='BOUND' AND (NEW.state<>'BOUND' OR ROW(NEW.intake_id,NEW.submission_id,NEW.request_ref) IS DISTINCT FROM ROW(OLD.intake_id,OLD.submission_id,OLD.request_ref)) THEN RAISE EXCEPTION 'WEB_MEDIA_BINDING_IMMUTABLE'; END IF;
 IF TG_OP='UPDATE' AND (ROW(OLD.manual_ticket_id,OLD.manual_ticket_version)
      IS DISTINCT FROM ROW(NEW.manual_ticket_id,NEW.manual_ticket_version)
    OR OLD.state='BOUND' AND NEW.manual_supplement_id IS DISTINCT FROM OLD.manual_supplement_id)
 THEN RAISE EXCEPTION 'MANUAL_MEDIA_TARGET_IMMUTABLE'; END IF;
 IF NEW.manual_supplement_id IS NOT NULL AND (TG_OP='INSERT' OR OLD.state<>'BOUND' OR NEW.expires_epoch_ms IS DISTINCT FROM OLD.expires_epoch_ms) AND (
   TG_OP='INSERT' OR OLD.state NOT IN ('READY','BOUND') OR OLD.expires_epoch_ms<=platform.physical_epoch_ms() OR
   NOT EXISTS(SELECT FROM workbench_reporter.manual_supplement s JOIN intake.service_intake i ON i.id=s.intake_id
    JOIN intake.contact_journey j ON j.id=s.journey_id AND j.origin_intake_id=i.id AND j.linked_ticket_id=s.ticket_id
    JOIN pilot_ticket.ticket t ON t.id=s.ticket_id AND t.source_intake_id=i.id
    WHERE s.id=NEW.manual_supplement_id AND NEW.media_ref=ANY(s.media_refs)
      AND i.source_provider='STAFF_MANUAL_REPORT' AND i.source_channel='MANUAL'
      AND j.reporter_identity_hash=NEW.scope_hash AND s.owner_hash=NEW.scope_hash
      AND s.source_corp_scope=NEW.source_corp_scope AND s.source_app_scope=NEW.source_app_scope
      AND NEW.expires_epoch_ms<=LEAST(s.retention_until_epoch_ms,i.retention_until_epoch_ms,j.retention_until_epoch_ms)))
 THEN RAISE EXCEPTION 'MANUAL_MEDIA_BINDING_INVALID'; END IF;
 IF NEW.manual_supplement_id IS NULL AND NEW.state='BOUND' AND (TG_OP='INSERT' OR OLD.state<>'BOUND' OR NEW.expires_epoch_ms IS DISTINCT FROM OLD.expires_epoch_ms) AND NOT EXISTS(SELECT 1 FROM intake.web_request_binding b JOIN intake.service_intake i ON i.id=b.intake_id
   JOIN intake.web_submission s ON s.id=NEW.submission_id AND s.intake_id=b.intake_id
   WHERE b.intake_id=NEW.intake_id AND b.request_ref=NEW.request_ref AND b.canonical_reporter_binding=NEW.scope_hash
   AND b.source_corp_scope=NEW.source_corp_scope AND b.source_app_scope=NEW.source_app_scope
   AND b.revoked_at IS NULL AND NEW.expires_epoch_ms<=LEAST(b.retention_until_epoch_ms,s.retention_until_epoch_ms,i.retention_until_epoch_ms))
 THEN RAISE EXCEPTION 'WEB_MEDIA_BINDING_INVALID'; END IF;
 RETURN NEW;
END $$;

CREATE FUNCTION "intake"."guard_web_notification_recipient"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    AS $$
BEGIN
  IF ROW(NEW.notify_recipient_id,NEW.notify_identity_namespace,NEW.notify_proof_ref,NEW.notify_verified_epoch_ms)
    IS DISTINCT FROM ROW(OLD.notify_recipient_id,OLD.notify_identity_namespace,OLD.notify_proof_ref,OLD.notify_verified_epoch_ms)
  THEN RAISE EXCEPTION 'WEB_NOTIFICATION_RECIPIENT_IMMUTABLE'; END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION "intake"."manual_verified_departments_valid"("value" "jsonb") RETURNS boolean
    LANGUAGE "sql" IMMUTABLE STRICT
    AS $$
  SELECT CASE WHEN jsonb_typeof(value)='array' THEN
    jsonb_array_length(value)<=20
    AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(value) AS item(v)
      WHERE jsonb_typeof(v)<>'string' OR char_length(v#>>'{}') NOT BETWEEN 1 AND 100 OR (v#>>'{}')~'[[:cntrl:]]')
    AND (SELECT count(DISTINCT v) FROM jsonb_array_elements(value) AS item(v))=jsonb_array_length(value)
  ELSE false END
$$;

CREATE FUNCTION "operations"."audit_metadata_is_safe"("payload" "jsonb") RETURNS boolean
    LANGUAGE "plpgsql" IMMUTABLE
    AS $_$
DECLARE
    metadata_key TEXT;
    metadata_type TEXT;
    metadata_value TEXT;
BEGIN
    IF jsonb_typeof(payload) <> 'object' THEN
        RETURN FALSE;
    END IF;

    FOR metadata_key IN SELECT jsonb_object_keys(payload)
    LOOP
        IF metadata_key NOT IN (
            'backup_id', 'checksum_sha256', 'size_bytes', 'encryption_key_id',
            'retention_until', 'restore_id', 'verified_object_count', 'query_limit',
            'result', 'failure_code', 'dependency', 'redaction_code'
        ) THEN
            RETURN FALSE;
        END IF;
        metadata_type := jsonb_typeof(payload -> metadata_key);
        metadata_value := payload ->> metadata_key;
        CASE metadata_key
            WHEN 'backup_id' THEN
                IF metadata_type <> 'string'
                    OR metadata_value !~ '^backup-[A-Za-z0-9-]{1,120}$' THEN
                    RETURN FALSE;
                END IF;
            WHEN 'checksum_sha256' THEN
                IF metadata_type <> 'string'
                    OR metadata_value !~ '^[a-f0-9]{64}$' THEN
                    RETURN FALSE;
                END IF;
            WHEN 'size_bytes' THEN
                IF metadata_type <> 'number'
                    OR metadata_value !~ '^[1-9][0-9]{0,15}$' THEN
                    RETURN FALSE;
                END IF;
            WHEN 'encryption_key_id' THEN
                IF metadata_type <> 'string'
                    OR metadata_value !~ '^[A-Za-z0-9_.:-]{1,128}$' THEN
                    RETURN FALSE;
                END IF;
            WHEN 'retention_until' THEN
                IF metadata_type <> 'string'
                    OR metadata_value !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z$' THEN
                    RETURN FALSE;
                END IF;
            WHEN 'restore_id' THEN
                IF metadata_type <> 'string'
                    OR metadata_value !~ '^restore-[A-Za-z0-9-]{1,120}$' THEN
                    RETURN FALSE;
                END IF;
            WHEN 'verified_object_count', 'query_limit' THEN
                IF metadata_type <> 'number'
                    OR metadata_value !~ '^(0|[1-9][0-9]{0,9})$' THEN
                    RETURN FALSE;
                END IF;
            WHEN 'result' THEN
                IF metadata_type <> 'string'
                    OR metadata_value NOT IN ('SUCCEEDED', 'FAILED', 'DEGRADED', 'READY') THEN
                    RETURN FALSE;
                END IF;
            WHEN 'failure_code' THEN
                IF metadata_type <> 'string'
                    OR metadata_value !~ '^[A-Z][A-Z0-9_]{1,127}$' THEN
                    RETURN FALSE;
                END IF;
            WHEN 'dependency' THEN
                IF metadata_type <> 'string'
                    OR metadata_value NOT IN ('postgres', 'intake', 'outbox', 'redis', 'ai', 'ocr', 'object_storage') THEN
                    RETURN FALSE;
                END IF;
            WHEN 'redaction_code' THEN
                IF metadata_type <> 'string'
                    OR metadata_value NOT IN ('SECRET_FIELD', 'PATIENT_SENSITIVE_FIELD', 'MEDIA_REFERENCE_FIELD') THEN
                    RETURN FALSE;
                END IF;
        END CASE;
    END LOOP;
    RETURN TRUE;
END
$_$;

CREATE FUNCTION "operations"."prevent_audit_event_mutation"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    AS $$
BEGIN
    RAISE EXCEPTION USING
        ERRCODE = '55000',
        MESSAGE = 'P1_011_AUDIT_IMMUTABLE';
END
$$;

CREATE FUNCTION "pilot_ticket"."ensure_intake_ticket_pair"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    AS $$
BEGIN
    IF NEW.pilot_ticket_id IS NOT NULL AND NOT EXISTS (
        SELECT 1
          FROM pilot_ticket.ticket AS ticket
         WHERE ticket.id = NEW.pilot_ticket_id
           AND ticket.source_intake_id = NEW.id
    ) THEN
        RAISE EXCEPTION USING
            ERRCODE = '23514',
            MESSAGE = 'P1_005_INTAKE_TICKET_PAIR_MISMATCH';
    END IF;
    RETURN NEW;
END
$$;

CREATE FUNCTION "pilot_ticket"."ensure_ticket_intake_pair"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    AS $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
          FROM intake.service_intake AS intake
         WHERE intake.id = NEW.source_intake_id
           AND intake.pilot_ticket_id = NEW.id
    ) OR EXISTS (
        SELECT 1
          FROM intake.service_intake AS intake
         WHERE intake.pilot_ticket_id = NEW.id
           AND intake.id <> NEW.source_intake_id
    ) THEN
        RAISE EXCEPTION USING
            ERRCODE = '23514',
            MESSAGE = 'P1_005_TICKET_INTAKE_PAIR_MISMATCH';
    END IF;
    RETURN NEW;
END
$$;

CREATE FUNCTION "pilot_ticket"."guard_completion_commitment_immutable"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    AS $$
BEGIN RAISE EXCEPTION 'STAFF_COMPLETION_COMMITMENT_IMMUTABLE'; END $$;

CREATE FUNCTION "pilot_ticket"."guard_cycle_reopen_immutable"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    AS $$
BEGIN RAISE EXCEPTION 'CYCLE_REOPEN_IMMUTABLE'; END $$;

CREATE FUNCTION "pilot_ticket"."guard_staff_completion_event"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    AS $$
BEGIN
  IF OLD.staff_completion_event_id IS NOT NULL AND NEW.staff_completion_event_id IS DISTINCT FROM OLD.staff_completion_event_id THEN
    RAISE EXCEPTION 'STAFF_COMPLETION_IMMUTABLE';
  END IF;
  IF NEW.staff_completion_event_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM pilot_ticket.ticket_event e WHERE e.ticket_id=NEW.ticket_id AND e.event_id=NEW.staff_completion_event_id
      AND e.event_type='ticket.completed' AND e.old_status='IN_PROGRESS' AND e.new_status='COMPLETED'
      AND e.operator_type='PILOT_USER' AND e.operator_id IS NOT NULL AND e.reason_code='STAFF_COMPLETED'
      AND char_length(btrim(e.internal_note)) BETWEEN 1 AND 2000 AND char_length(btrim(e.external_note)) BETWEEN 1 AND 500
  ) THEN RAISE EXCEPTION 'STAFF_COMPLETION_EVENT_INVALID'; END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION "platform"."assert_time_contract"() RETURNS "void"
    LANGUAGE "plpgsql" STABLE
    SET "search_path" TO 'pg_catalog', 'platform'
    AS $$
DECLARE
    forbidden_count integer;
    contract_count integer;
BEGIN
    SELECT count(*) INTO contract_count
      FROM platform.time_contract
     WHERE contract_version = 'ARCH-005/v1'
       AND business_timezone = 'Asia/Shanghai'
       AND precision = 'second';
    IF contract_count <> 1 THEN
        RAISE EXCEPTION USING
            ERRCODE = '55000',
            MESSAGE = 'ARCH_005_TIME_CONTRACT_MISSING';
    END IF;

    SELECT count(*) INTO forbidden_count
      FROM platform.forbidden_owned_schema_time_types();
    IF forbidden_count <> 0 THEN
        RAISE EXCEPTION USING
            ERRCODE = '55000',
            MESSAGE = 'ARCH_005_FORBIDDEN_TIME_TYPE_COUNT_NONZERO',
            DETAIL = format('count=%s', forbidden_count);
    END IF;
END
$$;

CREATE FUNCTION "platform"."forbidden_owned_schema_time_types"() RETURNS TABLE("schema_name" "text", "table_name" "text", "column_name" "text", "data_type" "text", "udt_name" "text")
    LANGUAGE "sql" STABLE
    SET "search_path" TO 'pg_catalog', 'platform', 'information_schema'
    AS $$
    SELECT
        columns.table_schema::text,
        columns.table_name::text,
        columns.column_name::text,
        columns.data_type::text,
        columns.udt_name::text
      FROM information_schema.columns
     WHERE columns.table_schema = ANY (
               ARRAY[
                   'channel', 'intake', 'pilot_ticket', 'notification', 'operations',
                   'conversation', 'communication', 'platform', 'integration'
               ]::text[]
           )
       AND (
           columns.data_type IN ('timestamp with time zone', 'time with time zone')
           OR columns.udt_name IN ('timestamptz', 'timetz', 'tstzrange', 'tstzmultirange')
       )
     ORDER BY columns.table_schema, columns.table_name, columns.ordinal_position
$$;

CREATE FUNCTION "platform"."local_from_epoch_ms"("p_epoch_ms" bigint) RETURNS timestamp without time zone
    LANGUAGE "plpgsql" IMMUTABLE STRICT
    SET "search_path" TO 'pg_catalog', 'platform'
    AS $$
BEGIN
    IF p_epoch_ms < 0 THEN
        RAISE EXCEPTION USING
            ERRCODE = '22023',
            MESSAGE = 'ARCH_005_EPOCH_MS_INVALID';
    END IF;
    RETURN date_trunc(
        'second',
        to_timestamp(p_epoch_ms::double precision / 1000.0) AT TIME ZONE 'Asia/Shanghai'
    )::timestamp without time zone;
EXCEPTION
    WHEN datetime_field_overflow THEN
        RAISE EXCEPTION USING
            ERRCODE = '22008',
            MESSAGE = 'ARCH_005_EPOCH_MS_OUT_OF_RANGE';
END
$$;

CREATE FUNCTION "platform"."local_now"() RETURNS timestamp without time zone
    LANGUAGE "sql" STABLE
    AS $$
    SELECT pg_catalog.date_trunc('second', pg_catalog.timezone('Asia/Shanghai', pg_catalog.transaction_timestamp()))::timestamp without time zone
$$;

CREATE FUNCTION "platform"."physical_epoch_ms"() RETURNS bigint
    LANGUAGE "sql"
    SET "search_path" TO 'pg_catalog', 'platform'
    AS $$
    SELECT floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint
$$;

CREATE FUNCTION "platform"."sync_local_epoch_pair"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO 'pg_catalog', 'platform'
    AS $$
DECLARE
    local_column text := TG_ARGV[0];
    epoch_column text := TG_ARGV[1];
    local_text text;
    epoch_text text;
    old_local_text text;
    old_epoch_text text;
    derived_epoch bigint;
    derived_local timestamp without time zone;
BEGIN
    local_text := to_jsonb(NEW) ->> local_column;
    epoch_text := to_jsonb(NEW) ->> epoch_column;
    IF TG_OP = 'UPDATE' THEN
        old_local_text := to_jsonb(OLD) ->> local_column;
        old_epoch_text := to_jsonb(OLD) ->> epoch_column;
    END IF;

    IF local_text IS NULL AND epoch_text IS NULL THEN
        RETURN NEW;
    END IF;

    IF epoch_text IS NULL
       OR (TG_OP = 'UPDATE' AND local_text IS DISTINCT FROM old_local_text
           AND epoch_text IS NOT DISTINCT FROM old_epoch_text) THEN
        derived_epoch := floor(extract(
            epoch FROM (local_text::timestamp without time zone AT TIME ZONE 'Asia/Shanghai')
        ) * 1000)::bigint;
        NEW := jsonb_populate_record(NEW, jsonb_build_object(epoch_column, derived_epoch));
        RETURN NEW;
    END IF;

    derived_local := platform.local_from_epoch_ms(epoch_text::bigint);
    IF local_text IS NULL
       OR (TG_OP = 'UPDATE' AND epoch_text IS DISTINCT FROM old_epoch_text
           AND local_text IS NOT DISTINCT FROM old_local_text) THEN
        NEW := jsonb_populate_record(NEW, jsonb_build_object(local_column, derived_local));
        RETURN NEW;
    END IF;

    IF local_text::timestamp without time zone <> derived_local THEN
        RAISE EXCEPTION USING
            ERRCODE = '23514',
            MESSAGE = 'ARCH_005_LOCAL_EPOCH_PAIR_MISMATCH',
            DETAIL = format('%s.%s.%s/%s', TG_TABLE_SCHEMA, TG_TABLE_NAME, local_column, epoch_column);
    END IF;
    RETURN NEW;
END
$$;


SET default_tablespace = '';

SET default_table_access_method = "heap";
