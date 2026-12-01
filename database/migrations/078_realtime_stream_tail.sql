BEGIN;

CREATE INDEX conversation_realtime_stream_tail_idx
    ON conversation.realtime_event (stream_name, occurred_at DESC, event_id DESC);

DO $contract$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM platform.schema_migration
        WHERE migration_id = '022_arch_005_asia_shanghai_time_contract'
    ) OR NOT EXISTS (
        SELECT 1 FROM pg_catalog.pg_index idx
        JOIN pg_catalog.pg_class rel ON rel.oid = idx.indexrelid
        JOIN pg_catalog.pg_am am ON am.oid = rel.relam
        WHERE idx.indexrelid = to_regclass('conversation.conversation_realtime_stream_tail_idx')
          AND idx.indrelid = to_regclass('conversation.realtime_event')
          AND rel.relkind = 'i' AND rel.relpersistence = 'p' AND am.amname = 'btree'
          AND idx.indisvalid AND idx.indisready AND idx.indislive AND NOT idx.indisunique
          AND idx.indpred IS NULL AND idx.indexprs IS NULL
          AND idx.indnatts = 3 AND idx.indnkeyatts = 3
          AND idx.indoption::text = '0 3 3'
          AND ARRAY(SELECT att.attname::text FROM unnest(idx.indkey) WITH ORDINALITY AS key(attnum, pos)
                    JOIN pg_catalog.pg_attribute att ON att.attrelid = idx.indrelid AND att.attnum = key.attnum
                    JOIN pg_catalog.pg_opclass op ON op.oid = idx.indclass[(key.pos-1)::int]
                    WHERE NOT att.attisdropped AND op.opcdefault AND op.opcmethod = rel.relam
                      AND op.opcnamespace = 'pg_catalog'::regnamespace AND op.opcintype = att.atttypid
                      AND idx.indcollation[(key.pos-1)::int] = att.attcollation
                    ORDER BY key.pos) = ARRAY['stream_name','occurred_at','event_id']
    ) THEN
        RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='REALTIME_STREAM_TAIL_SCHEMA_DRIFT';
    END IF;
END
$contract$;

COMMIT;
