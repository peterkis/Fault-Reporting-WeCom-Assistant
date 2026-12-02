BEGIN;

CREATE INDEX delivery_claim_priority_epoch_idx
    ON communication.delivery (priority, next_attempt_epoch_ms, created_at, id)
    WHERE status IN ('PENDING', 'LEASED');

CREATE INDEX delivery_sending_recovery_epoch_idx
    ON communication.delivery (lease_expires_epoch_ms, id)
    WHERE status = 'SENDING';

CREATE INDEX channel_leg_missing_binding_idx
    ON intake.channel_leg (id)
    WHERE conversation_session_id IS NULL OR conversation_thread_id IS NULL;

DO $media$
BEGIN
    IF EXISTS (SELECT 1 FROM platform.schema_migration WHERE migration_id = '066_yixiaoxiu_h5_media_previews') THEN
        CREATE INDEX web_media_pending_derivative_idx
            ON intake.web_media_upload (created_epoch_ms, media_ref)
            WHERE state IN ('READY', 'BOUND') AND
                (playback_status = 'PENDING' OR (kind IN ('IMAGE', 'VIDEO') AND thumbnail_status = 'PENDING'));
    ELSE
        CREATE INDEX web_media_pending_playback_claim_idx
            ON intake.web_media_upload (created_epoch_ms, media_ref)
            WHERE state IN ('READY', 'BOUND') AND playback_status = 'PENDING';
    END IF;
END $media$;

COMMIT;
