-- B0001 / 30-version-and-seed

-- One immutable row for each successfully committed release.
CREATE TABLE platform.release_version (
    ordinal integer PRIMARY KEY CHECK (ordinal >= 1),
    version text NOT NULL UNIQUE,
    script_sha256 text NOT NULL CHECK (script_sha256 ~ '^[a-f0-9]{64}$'),
    structure_sha256 text NOT NULL CHECK (structure_sha256 ~ '^[a-f0-9]{64}$'),
    applied_epoch_ms bigint NOT NULL CHECK (applied_epoch_ms >= 0),
    applied_at timestamp without time zone NOT NULL,
    installed_by name NOT NULL DEFAULT current_user,
    CHECK (applied_at = platform.local_from_epoch_ms(applied_epoch_ms)),
    CHECK ((ordinal = 1 AND version = 'B0001')
       OR (ordinal BETWEEN 2 AND 9999 AND version = 'V' || lpad(ordinal::text, 4, '0')))
);

INSERT INTO platform.time_contract
    (contract_version, business_timezone, local_date_pattern, local_time_pattern,
     local_datetime_pattern, epoch_ms_pattern, precision, activated_at, activated_epoch_ms, owned_schemas)
SELECT 'ARCH-005/v1', 'Asia/Shanghai', 'YYYY-MM-DD', 'HH:mm',
       'YYYY-MM-DD HH:mm:ss', '^(0|[1-9][0-9]*)$', 'second',
       platform.local_from_epoch_ms(epoch), epoch,
       ARRAY['channel','intake','pilot_ticket','notification','operations','conversation','communication','platform','integration']
FROM (SELECT platform.physical_epoch_ms() AS epoch) activation;

INSERT INTO pilot_ticket.resolver_team (team_id, display_name, is_active)
VALUES ('PILOT_IT', 'Pilot 信息保障组', true);

SET LOCAL check_function_bodies = true;
SELECT platform.assert_time_contract();
